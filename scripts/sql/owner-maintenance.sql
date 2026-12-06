-- Owner-only maintenance access. Existing queue rows and public admission are preserved.
BEGIN;
SET LOCAL lock_timeout = '2s';
CREATE OR REPLACE FUNCTION wrapped_review_claim_owner(p_budget text,p_job text,p_worker text,p_client text,p_owner_id bigint) RETURNS jsonb
LANGUAGE plpgsql AS $$
DECLARE j wrapped_review_jobs%ROWTYPE; first_job text; ahead integer; total integer; generation_paused boolean; maintenance_active boolean; season_closed boolean;
BEGIN
 IF p_owner_id IS DISTINCT FROM 7933825 THEN RAISE EXCEPTION 'Owner authorization required'; END IF;
 -- Lock one coordinator row. All admission decisions occur after this lock,
 -- so concurrent server instances cannot admit multiple jobs to this slot.
 INSERT INTO wrapped_review_queue_locks(budget_key) VALUES(p_budget) ON CONFLICT DO NOTHING;
 PERFORM 1 FROM wrapped_review_queue_locks WHERE budget_key=p_budget FOR UPDATE;
 -- Site settings are optional on older installations.
 IF to_regclass('wrapped_site_settings') IS NOT NULL THEN
  SELECT settings.generation_paused,settings.maintenance,COALESCE((to_jsonb(settings)->>'season_closed')::boolean,false)
   INTO generation_paused,maintenance_active,season_closed
   FROM wrapped_site_settings settings WHERE settings.id=1;
  IF season_closed THEN RETURN jsonb_build_object('status','closed'); END IF;
  -- The API permits this entry point only for the authenticated site owner.
 END IF;
 DELETE FROM wrapped_review_jobs WHERE budget_key=p_budget AND
  ((state='complete' AND expires_at<=clock_timestamp()) OR
   (state<>'complete' AND departed_until<=clock_timestamp() AND (work_until IS NULL OR work_until<=clock_timestamp())) OR
   (state<>'complete' AND departed_until IS NULL AND last_seen_at<=clock_timestamp()-interval '30 minutes' AND (work_until IS NULL OR work_until<=clock_timestamp())));
 DELETE FROM wrapped_review_cache WHERE cache_key IN
  (SELECT cache_key FROM wrapped_review_cache WHERE expires_at<=clock_timestamp() LIMIT 100);
 -- Park silent browsers without losing their ordering key or saved batch results.
 UPDATE wrapped_review_jobs SET state='queued',worker_id=NULL,work_until=NULL,admitted_at=NULL,
  lease_until=NULL,departed_until=last_seen_at+interval '30 minutes'
 WHERE budget_key=p_budget AND state<>'complete' AND departed_until IS NULL
  AND last_seen_at<=clock_timestamp()-interval '2 minutes'
  AND (work_until IS NULL OR work_until<=clock_timestamp());
 UPDATE wrapped_review_jobs SET state='queued',worker_id=NULL,work_until=NULL,admitted_at=NULL,lease_until=NULL
  WHERE budget_key=p_budget AND state='active' AND lease_until<=clock_timestamp() AND (work_until IS NULL OR work_until<=clock_timestamp());
 IF generation_paused AND NOT EXISTS(
  SELECT 1 FROM wrapped_review_jobs WHERE budget_key=p_budget AND job_key=p_job
 ) THEN RETURN jsonb_build_object('status','paused'); END IF;
 INSERT INTO wrapped_review_jobs(budget_key,job_key) VALUES(p_budget,p_job)
  ON CONFLICT(budget_key,job_key) DO UPDATE SET last_seen_at=clock_timestamp(),resume_until=NULL,departed_until=NULL;
 UPDATE wrapped_review_jobs SET client_id=p_client WHERE budget_key=p_budget AND job_key=p_job AND (work_until IS NULL OR work_until<=clock_timestamp());
 -- A waiting browser can take over during backoff even if the active browser is asleep.
 UPDATE wrapped_review_jobs active_job SET state='queued',
  queued_at=CASE WHEN last_seen_at<=clock_timestamp()-interval '90 seconds' THEN queued_at ELSE clock_timestamp() END,
  departed_until=CASE WHEN last_seen_at<=clock_timestamp()-interval '90 seconds' THEN last_seen_at+interval '30 minutes' END,
  admitted_at=NULL,
  lease_until=NULL,work_until=NULL,worker_id=NULL
 WHERE active_job.budget_key=p_budget AND active_job.state='active' AND active_job.departed_until IS NULL
  AND (active_job.work_until IS NULL OR active_job.work_until<=clock_timestamp())
  AND COALESCE(active_job.last_progress_at,active_job.admitted_at)<clock_timestamp()-interval '90 seconds'
  AND EXISTS (SELECT 1 FROM wrapped_review_jobs waiting WHERE waiting.budget_key=p_budget
              AND waiting.state='queued' AND waiting.departed_until IS NULL);
 -- Maintenance visitors cannot advance existing jobs. Park only idle work,
 -- retaining each checkpoint and queue position until the site reopens.
 IF maintenance_active THEN
  UPDATE wrapped_review_jobs SET state='queued',admitted_at=NULL,lease_until=NULL,work_until=NULL,worker_id=NULL
   WHERE budget_key=p_budget AND job_key<>p_job AND state='active'
    AND (work_until IS NULL OR work_until<=clock_timestamp());
 END IF;
 SELECT * INTO j FROM wrapped_review_jobs WHERE budget_key=p_budget AND job_key=p_job;
 IF j.state='complete' THEN RETURN jsonb_build_object('status','complete','result',j.result,'generationPaused',COALESCE(generation_paused,false)); END IF;
 IF j.state='active' AND j.work_until>clock_timestamp() THEN RETURN jsonb_build_object('status','processing','position',0); END IF;
 IF j.state='queued' AND NOT EXISTS(SELECT 1 FROM wrapped_review_jobs WHERE budget_key=p_budget AND state='active') THEN
  SELECT job_key INTO first_job FROM wrapped_review_jobs WHERE budget_key=p_budget AND state='queued' AND departed_until IS NULL AND (NOT COALESCE(maintenance_active,false) OR job_key=p_job) ORDER BY queued_at,job_key LIMIT 1;
  IF first_job=p_job THEN
   UPDATE wrapped_review_jobs SET state='active',admitted_at=clock_timestamp(),last_progress_at=clock_timestamp(),resume_until=NULL WHERE budget_key=p_budget AND job_key=p_job;
   j.state:='active';
  END IF;
 END IF;
 IF j.state='active' THEN
  UPDATE wrapped_review_jobs SET lease_until=clock_timestamp()+interval '2 minutes',work_until=clock_timestamp()+interval '60 seconds',worker_id=p_worker,client_id=p_client
   WHERE budget_key=p_budget AND job_key=p_job;
  RETURN jsonb_build_object('status','active','progress',j.progress_marks);
 END IF;
 SELECT * INTO j FROM wrapped_review_jobs WHERE budget_key=p_budget AND job_key=p_job;
 SELECT count(*) FILTER (
   WHERE job_key<>p_job AND (state='active' OR (queued_at,job_key)<=(j.queued_at,j.job_key))
  )::int, count(*)::int INTO ahead,total
 FROM wrapped_review_jobs
 WHERE budget_key=p_budget AND (state='active' OR (state='queued' AND departed_until IS NULL));
 RETURN jsonb_build_object('status','queued','position',ahead+1,'total',total);
END;
$$;
COMMIT;

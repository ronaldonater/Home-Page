import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {handler} from '../netlify/functions/wrapped/api-handler.mjs';
import {siteSettings} from '../netlify/functions/wrapped/site-settings.mjs';
import {reviewQueue,createReviewQueue} from '../netlify/functions/wrapped/review-queue.mjs';
import {seal} from '../netlify/functions/wrapped/security.mjs';
const owner=7933825;
test('maintenance admits only signed-in owner for generation and refresh',async()=>{
 const env={...process.env},original={status:siteSettings.status,claim:reviewQueue.claim,refresh:reviewQueue.refresh};
 let settings={maintenance:true,seasonClosed:false,generationPaused:false},calls=0,refreshes=0;
 process.env.WRAPPED_SESSION_SECRET='maintenance-tests-secret-at-least-32-characters';process.env.WRAPPED_DATABASE_URL='test-db';process.env.WRAPPED_OSU_REDIRECT_URI='https://example.com/api/osu-wrapped/auth/callback';
 siteSettings.status=async()=>settings;
 reviewQueue.claim=async(id,mode,client,options)=>{assert.equal(id,owner);assert.equal(options.maintenanceOwner,true);calls++;return {status:'queued',position:1,total:1,retryAfter:10};};
 reviewQueue.refresh=async id=>{assert.equal(id,owner);refreshes++;};
 const run=(id,path='/wrapped',extra={})=>handler({path:'/api'+path,httpMethod:path.endsWith('refresh')?'POST':'GET',headers:{origin:'https://example.com',...(id?{cookie:'wrapped_session='+seal({kind:'session',token:'test',userId:id,playmode:'osu',exp:Date.now()+60000})}:{})},queryStringParameters:{mode:'osu',maintenanceOwner:'true',userId:String(owner)},...extra});
 try{
  assert.equal((await run(owner)).statusCode,202);assert.equal(calls,1);
  assert.equal((await run(123)).statusCode,423);assert.equal((await run(123,'/wrapped/refresh')).statusCode,423);assert.equal(calls,1);
  assert.equal((await run(null)).statusCode,401);
  assert.equal((await run(owner,'/wrapped/refresh')).statusCode,200);assert.equal(refreshes,1);
  settings={...settings,seasonClosed:true};assert.equal((await run(owner)).statusCode,423);
  settings={...settings,seasonClosed:false,generationPaused:true};assert.equal((await run(owner,'/wrapped/refresh')).statusCode,409);
 }finally{Object.assign(siteSettings,{status:original.status});Object.assign(reviewQueue,{claim:original.claim,refresh:original.refresh});for(const key of Object.keys(process.env))if(!(key in env))delete process.env[key];Object.assign(process.env,env);}
});
test('queue cannot select owner-only SQL for a different user',async()=>{
 let queries=0;const q=createReviewQueue({config:()=>({databaseUrl:'test',secret:'test-secret-at-least-32-characters'}),query:async()=>{queries++;return []}});
 assert.equal((await q.claim(123,'osu',null,{maintenanceOwner:true})).status,'maintenance');assert.equal(queries,0);
});
test('SQL permits owner during maintenance, preserves other checkpoints and blocks public admission',async t=>{
 let PGlite;try{({PGlite}=await import('@electric-sql/pglite'));}catch{t.skip('Optional local PostgreSQL engine unavailable');return;}
 const db=new PGlite();try{
  for(const file of ['review-queue.sql','site-settings.sql','owner-maintenance.sql'])await db.exec(readFileSync(new URL('../scripts/sql/'+file,import.meta.url),'utf8'));
  await db.exec("UPDATE wrapped_site_settings SET maintenance=true WHERE id=1; INSERT INTO wrapped_review_jobs(budget_key,job_key,state,result) VALUES('budget','visitor','active','saved-checkpoint'),('budget','waiting','queued','waiting-checkpoint');");
  const claim=async(id,job='owner')=>(await db.query('SELECT wrapped_review_claim_owner($1,$2,$3,$4,$5) AS job',['budget',job,'worker','client',id])).rows[0].job;
  assert.equal((await claim(owner)).status,'active');
  const rows=(await db.query("SELECT job_key,state,result FROM wrapped_review_jobs WHERE job_key IN ('visitor','waiting') ORDER BY job_key")).rows;
  assert.deepEqual(rows,[{job_key:'visitor',state:'queued',result:'saved-checkpoint'},{job_key:'waiting',state:'queued',result:'waiting-checkpoint'}]);
  const publicResult=(await db.query("SELECT wrapped_review_claim_v2('budget','public','worker','client') AS job")).rows[0].job;assert.equal(publicResult.status,'maintenance');
  await assert.rejects(claim(123),/Owner authorization required/);
  await db.exec('UPDATE wrapped_site_settings SET season_closed=true WHERE id=1');assert.equal((await claim(owner)).status,'closed');
 }finally{await db.close();}
});

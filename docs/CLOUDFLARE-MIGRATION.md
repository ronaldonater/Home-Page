# Cloudflare migration

The site supports Cloudflare Workers with Static Assets. Netlify remains supported
during the cutover. Cloudflare's Worker reuses the existing Fetch API handlers;
the browser now uses provider-neutral /api endpoints.

## Cloudflare setup screen

Repository: ronaldonater/Home-Page. Production branch: main.

| Setting | Value |
| --- | --- |
| Project name | home-page |
| Build command | npm run build:cloudflare |
| Deploy command | npx wrangler deploy |
| Preview command | npx wrangler preview |

Use Node 22.12 or later (the local project uses Node 24). Dependencies are installed
from package-lock.json. The configured Worker name is home-page; change
wrangler.jsonc too if you choose a different project name.

## Secrets and variables

After creating the Worker, go to Settings > Variables and Secrets. Add these as
runtime secrets, not frontend/build substitutions. Copy the existing values from
Netlify; never paste them in source code or chat.

| Name | Used for |
| --- | --- |
| YOUTUBE_API_KEY | Cover video view counts |
| STEAM_API_KEY | Steam playtime |
| OSU_CLIENT_ID | Social-page osu! playtime |
| OSU_CLIENT_SECRET | Social-page osu! playtime |
| WRAPPED_OSU_CLIENT_ID | Separate osu! Wrapped OAuth application |
| WRAPPED_OSU_CLIENT_SECRET | Separate osu! Wrapped OAuth application |
| WRAPPED_OSU_REDIRECT_URI | Wrapped OAuth callback |
| WRAPPED_SESSION_SECRET | Existing session and stored-review encryption key |
| WRAPPED_DATABASE_URL | Existing Neon/Postgres database |
| WRAPPED_CLUB_TRACKING_SECRET | Existing community tracking identity key |

Keep both existing WRAPPED secrets unchanged: rotating them can invalidate
sessions or encrypted stored reviews and tracking identities. The existing Neon
database stays in place; there is no schema migration or data deletion.

For production on the same custom domain, retain:
https://ronaldonater.com/api/osu-wrapped/auth/callback

For testing OAuth on workers.dev, register that exact callback on a separate osu!
OAuth application and set its credentials and matching redirect URI. Do not change
the active production app's callback while Netlify still serves the live domain.
Preview deployments should have their own test credentials/database, or leave
Wrapped secrets unset and test static pages/demo only. Do not run background
processing against production data from both platforms during testing.

An initial deployment without secrets is safe: public pages load, and integrations
return controlled configuration errors until secrets are entered. Then redeploy.

The rate-limiting binding in wrangler.jsonc is provisioned by Wrangler. No manual
KV/D1/R2 resources are required. Its namespace must not be shared by an unrelated
Worker. Existing Netlify rate-limit config is replaced with Cloudflare's per-IP,
per-location 120 requests/minute limiter on Wrapped routes. This is best-effort
edge protection, not an exact globally synchronized quota.

## Build and local preview

1. npm ci
2. Copy .dev.vars.example to .dev.vars and fill local/test values if needed.
3. npm run dev:cloudflare

Keep this terminal running while editing. Wrangler watches the source HTML, CSS, JavaScript, images, and routing/build inputs, rebuilds the generated assets, and reloads open local preview pages automatically. Generated `.cloudflare` output is excluded from the source watch list to prevent rebuild loops. Restart only when changing environment variables or npm dependencies.
4. Open http://localhost:8787

Local secrets stay ignored by Git. Do not use production OAuth callback values
for a local sign-in test.

npm run build:cloudflare copies only public files to .cloudflare/public, converts
static Netlify 200 rewrites into canonical HTML assets, and generates Cloudflare
_redirects and _headers. It does not publish backend code, repository metadata,
environment files, docs, tests, or package manifests. Images are copied unchanged.
The build checks asset counts and the 25 MiB per-file limit.

npm run check:cloudflare bundles with Wrangler without uploading/deploying.
npm run test:cloudflare runs migration-specific tests.
node --test tests/*.test.mjs runs the existing regression suite.

Canonical /api/youtube-views, /api/steam-playtime, and /api/osu-playtime are supported
on both providers. Legacy /.netlify/functions URLs remain available on Cloudflare.
The /api/osu-wrapped/* routes keep their existing paths and cookie behavior.
Static files are served directly by Cloudflare; the Worker runs first only for
API routes. Public metrics use the Cloudflare Cache API with the existing TTLs;
authenticated Wrapped responses remain private/no-store.

## Deployment and domain cutover

Push the migration commit, use the settings above, and deploy to workers.dev.
Review the build log and add the runtime secrets. Test:
- /, /dev, /social, /kpop, /osu-ahr, /osu-wrapped/
- Old .html links redirect to clean URLs without loops.
- Photos, fonts, downloads, Spotify embeds and YouTube embeds.
- /api/youtube-views, /api/steam-playtime, /api/osu-playtime.
- Wrapped demo, OAuth login/logout, queue/review, admin controls and stored results.
- Wrapped security headers and API noindex headers.
- Unknown pages/APIs return 404 rather than the landing page.

The largest Wrapped workloads also need a live test against your selected
Cloudflare plan's CPU/subrequest limits. Dry-run and mocked regression tests
cannot prove account-specific runtime quotas or production OAuth/database access.

Once tests pass, add ronaldonater.com as a Cloudflare zone if needed. Preserve
all existing DNS records, particularly email/MX/TXT records. Change nameservers
at your registrar only after reviewing the imported records, then attach
ronaldonater.com (and www if used) under the Worker's Domains & Routes.
Adding a zone is a DNS change, not a domain-registration transfer.

Keep the existing canonical OAuth callback when the domain stays the same.
Leave Netlify and its domain setup available until HTTPS, DNS, all pages and
backend flows work on Cloudflare. Rollback: restore the previous DNS/domain
routing to Netlify. Remove Netlify only after the cutover is confirmed.

Official references:
- https://developers.cloudflare.com/workers/static-assets/migration-guides/netlify-to-workers/
- https://developers.cloudflare.com/workers/static-assets/binding/
- https://developers.cloudflare.com/workers/runtime-apis/nodejs/process/
- https://developers.cloudflare.com/workers/runtime-apis/bindings/rate-limit/


## Owner access during maintenance

The verified owner account (osu! ID 7933825) can generate and refresh reviews during maintenance. Apply `scripts/sql/owner-maintenance.sql` in Neon after the existing queue/site-settings SQL. This adds a separate owner admission function and preserves public admission, queue positions, and saved checkpoints. Season-closed and generation-pause controls keep their existing behavior.

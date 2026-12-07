import youtubeViews from '../netlify/functions/youtube-views.mjs';
import steamPlaytime from '../netlify/functions/steam-playtime.mjs';
import osuPlaytime from '../netlify/functions/osu-playtime.mjs';
import wrappedApi from '../netlify/functions/wrapped-api.mjs';

const metrics = new Map([
    ['/api/youtube-views', youtubeViews], ['/api/steam-playtime', steamPlaytime],
    ['/api/osu-playtime', osuPlaytime],
    ['/.netlify/functions/youtube-views', youtubeViews],
    ['/.netlify/functions/steam-playtime', steamPlaytime],
    ['/.netlify/functions/osu-playtime', osuPlaytime]
]);
const isWrapped = path => path === '/api/osu-wrapped' || path.startsWith('/api/osu-wrapped/')
    || path === '/.netlify/functions/wrapped-api' || path.startsWith('/.netlify/functions/wrapped-api/');
function apiHeaders(response) {
    const copy = new Response(response.body, response);
    copy.headers.set('X-Robots-Tag', 'noindex, nofollow');
    copy.headers.set('X-Content-Type-Options', 'nosniff');
    copy.headers.delete('Netlify-CDN-Cache-Control');
    return copy;
}
function error(status, message) {
    return Response.json({ error: message }, { status, headers: { 'Cache-Control': 'no-store' } });
}
async function servePublic(request, handler, ctx, { ignoreQuery = false } = {}) {
    // The caller allowlists public GET routes. Rankings retain the game-mode query in the cache key.
    const cache = globalThis.caches?.default;
    const keyUrl = new URL(request.url);
    if (ignoreQuery) keyUrl.search = '';
    const key = new Request(keyUrl, { method: 'GET' });
    if (request.method === 'GET' && cache) {
        try {
            const hit = await cache.match(key);
            if (hit) {
                const response = new Response(hit.body, hit);
                response.headers.set('Cache-Control', 'no-cache');
                return response;
            }
        } catch { /* Cache failures must not break the integration. */ }
    }
    const result = await handler(request);
    const policy = result.headers.get('Netlify-CDN-Cache-Control') || '';
    const ttl = /(?:^|[,\s])max-age=(\d+)/.exec(policy)?.[1];
    if (request.method === 'GET' && cache && ctx?.waitUntil && ttl
        && policy.includes('public') && !result.headers.has('Set-Cookie')
        && (result.status === 200 || (ignoreQuery && result.status === 502))) {
        const edgeCopy = apiHeaders(result.clone());
        edgeCopy.headers.set('Cache-Control', `public, max-age=${ttl}`);
        ctx.waitUntil(cache.put(key, edgeCopy).catch(() => {}));
    }
    return result;
}
export function createWorker({ wrapped = wrappedApi, metricHandlers = metrics } = {}) {
    return {
        async fetch(request, env, ctx) {
            const path = new URL(request.url).pathname;
            const metric = metricHandlers.get(path);
            try {
                if (metric) return apiHeaders(await servePublic(request, metric, ctx, { ignoreQuery: true }));
                if (isWrapped(path)) {
                    if (!env.WRAPPED_RATE_LIMITER) return apiHeaders(error(503, 'Request protection is not configured.'));
                    const ip = request.headers.get('CF-Connecting-IP') || 'local';
                    const { success } = await env.WRAPPED_RATE_LIMITER.limit({ key: `wrapped:${ip}` });
                    if (!success) {
                        const response = error(429, 'Too many requests. Please try again in a minute.');
                        response.headers.set('Retry-After', '60');
                        return apiHeaders(response);
                    }
                    if (path === '/api/osu-wrapped/global') return apiHeaders(await servePublic(request, wrapped, ctx));
                    return apiHeaders(await wrapped(request));
                }
                if (path.startsWith('/api/') || path.startsWith('/.netlify/functions/')) {
                    return apiHeaders(error(404, 'Endpoint not found.'));
                }
                return env.ASSETS.fetch(request);
            } catch {
                // Never return exception messages: upstream URLs may contain credentials.
                return apiHeaders(error(503, 'Service temporarily unavailable.'));
            }
        }
    };
}
export default createWorker();


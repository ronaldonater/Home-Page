import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, readFile, access, rm, readdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { resolve } from 'node:path';
import { createWorker } from '../cloudflare/worker.mjs';
import { buildCloudflare } from '../scripts/build-cloudflare.mjs';

const request = (path, init) => new Request('https://example.com' + path, init);
const env = { ASSETS: { fetch: async req => new Response(new URL(req.url).pathname) },
    WRAPPED_RATE_LIMITER: { limit: async () => ({ success: true }) } };

test('provider-neutral and legacy metric routes return public results without provider headers', async () => {
    const worker = createWorker({ metricHandlers: new Map([
        ['/api/youtube-views', async () => Response.json({ views: { id: '123' } },
            { headers: { 'Netlify-CDN-Cache-Control': 'public, max-age=3600' } })]
    ]) });
    const result = await worker.fetch(request('/api/youtube-views'), env, {});
    assert.equal(result.status, 200);
    assert.deepEqual(await result.json(), { views: { id: '123' } });
    assert.equal(result.headers.get('X-Robots-Tag'), 'noindex, nofollow');
    assert.equal(result.headers.get('Netlify-CDN-Cache-Control'), null);
});
test('public metrics are cached at the edge; errors without a public policy are not cached', async () => {
    const previous = globalThis.caches;
    const cache = new Map(); const pending = [];
    globalThis.caches = { default: { match: async key => cache.get(key.url)?.clone(),
        put: async (key, value) => { cache.set(key.url, value); } } };
    let calls = 0;
    const worker = createWorker({ metricHandlers: new Map([['/api/test', async () => {
        calls++; return Response.json({ calls }, { headers: { 'Netlify-CDN-Cache-Control': 'public, durable, max-age=600' } });
    }]]) });
    try {
        const ctx = { waitUntil: promise => pending.push(promise) };
        await worker.fetch(request('/api/test?first'), env, ctx); await Promise.all(pending);
        const second = await worker.fetch(request('/api/test?second'), env, ctx);
        assert.equal(calls, 1); assert.deepEqual(await second.json(), { calls: 1 });
        assert.equal(second.headers.get('Cache-Control'), 'no-cache');
        assert.equal(second.headers.get('Netlify-CDN-Cache-Control'), null);
    } finally { if (previous === undefined) delete globalThis.caches; else globalThis.caches = previous; }
});
test('Wrapped preserves redirects and multiple cookies and supports its legacy route', async () => {
    let path;
    const worker = createWorker({ wrapped: async req => {
        path = new URL(req.url).pathname;
        const headers = new Headers({ Location: '/osu-wrapped/', 'Cache-Control': 'no-store' });
        headers.append('Set-Cookie', 'wrapped_state=; Path=/; HttpOnly; Secure');
        headers.append('Set-Cookie', 'wrapped_session=test; Path=/; HttpOnly; Secure');
        return new Response(null, { status: 302, headers });
    } });
    for (const url of ['/api/osu-wrapped/auth/callback', '/.netlify/functions/wrapped-api/auth/callback']) {
        const result = await worker.fetch(request(url), env, {});
        assert.equal(path, url); assert.equal(result.status, 302);
        assert.equal(result.headers.get('Location'), '/osu-wrapped/');
        assert.equal(result.headers.getSetCookie().length, 2);
        assert.equal(result.headers.get('Cache-Control'), 'no-store');
    }
});
test('Wrapped rate limiting fails safely and prevents execution', async () => {
    let called = false;
    const worker = createWorker({ wrapped: async () => { called = true; return new Response('wrong'); } });
    const limited = await worker.fetch(request('/api/osu-wrapped/wrapped'), {
        ...env, WRAPPED_RATE_LIMITER: { limit: async ({key}) => {
            assert.equal(key, 'wrapped:local'); throw new Error('Rate limiter unavailable');
        } }
    }, {});
    // A direct request with no CF IP uses a local key in development.
    assert.equal(limited.status, 503); assert.equal(called, false);
    const denied = await worker.fetch(request('/api/osu-wrapped/wrapped', { headers: {'CF-Connecting-IP':'203.0.113.1'} }), {
        ...env, WRAPPED_RATE_LIMITER: { limit: async () => ({ success: false }) }
    }, {});
    assert.equal(denied.status, 429); assert.equal(denied.headers.get('Retry-After'), '60');
    assert.equal((await worker.fetch(request('/api/osu-wrapped/wrapped'), {ASSETS:env.ASSETS}, {})).status, 503);
});
test('unknown APIs never become HTML, and exception details are not exposed', async () => {
    const worker = createWorker({ wrapped: async () => { throw Error('secret-token'); } });
    assert.equal((await worker.fetch(request('/api/missing'), env, {})).status, 404);
    const result = await worker.fetch(request('/api/osu-wrapped/wrapped'), env, {});
    assert.equal(result.status, 503); assert(! (await result.text()).includes('secret-token'));
    assert.equal(await (await worker.fetch(request('/kpop'), env, {})).text(), '/kpop');
});
test('static build publishes only public assets and converts Netlify rewrites and headers', async () => {
    const root = await mkdtemp(resolve(tmpdir(), 'cloudflare-migration-'));
    try {
        await mkdir(resolve(root, 'pages'), { recursive: true });
        await mkdir(resolve(root, 'osu-wrapped'), { recursive: true });
        await mkdir(resolve(root, 'netlify/functions'), { recursive: true });
        for (const [name, value] of Object.entries({
            'index.html':'home', 'pages/dev.html':'developer', 'osu-wrapped/index.html':'wrapped',
            '.env':'SECRET=not-public', 'netlify/functions/private.mjs':'private backend',
            'osu-wrapped/package.json':JSON.stringify({version:'1.2.25',scripts:{private:'excluded'},dependencies:{private:'excluded'}}),
            '_redirects':'/dev.html /dev 301!\n/dev /pages/dev.html 200\n/osu-wrapped /osu-wrapped/ 301\n/api/test /.netlify/functions/test 200\n',
            'netlify.toml':'[[headers]]\nfor = "/osu-wrapped/*"\n[headers.values]\nX-Frame-Options = "DENY"\n'
        })) await writeFile(resolve(root, name), value);
        const { output } = await buildCloudflare({ root });
        assert.equal(await readFile(resolve(output,'dev.html'),'utf8'), 'developer');
        assert.equal(await readFile(resolve(output,'osu-wrapped/index.html'),'utf8'), 'wrapped');
        await assert.rejects(access(resolve(output,'.env')));
        await assert.rejects(access(resolve(output,'netlify')));
        assert.deepEqual(JSON.parse(await readFile(resolve(output,'osu-wrapped/package.json'),'utf8')), {version:'1.2.25'});
        const redirects = await readFile(resolve(output,'_redirects'),'utf8');
        assert(redirects.includes('/dev.html /dev 301'));
        assert(redirects.includes('/pages/dev.html /dev 301')); assert(!redirects.includes('200'));
        assert((await readFile(resolve(output,'_headers'),'utf8')).includes('X-Frame-Options: DENY'));
        await writeFile(resolve(root,'pages/dev.html'), 'updated developer');
        await writeFile(resolve(output,'obsolete.txt'), 'old generated file');
        await buildCloudflare({root,clean:false});
        assert.equal(await readFile(resolve(output,'dev.html'),'utf8'), 'updated developer');
        await assert.rejects(access(resolve(output,'obsolete.txt')));
        await assert.rejects(buildCloudflare({root,output:resolve(root,'pages')}), /Unsafe/);
    } finally { await rm(root,{recursive:true,force:true}); }
});


import { cp, mkdir, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises';
import { resolve, relative, isAbsolute, dirname, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parse } from 'smol-toml';

export const projectRoot = fileURLToPath(new URL('../', import.meta.url));
const publicRoots = ['index.html', 'assets', 'pages', 'osu-wrapped', 'images', 'robots.txt', 'sitemap.xml'];
const disallowed = name => name.startsWith('.') || ['node_modules', 'package.json', 'package-lock.json'].includes(name);
function inside(root, path) {
    const rel = relative(root, path);
    return rel !== '' && !rel.startsWith('..' + sep) && rel !== '..' && !isAbsolute(rel);
}
export function deploymentRules(text) {
    return text.split(/\r?\n/).map(line => line.trim()).filter(line => line && !line.startsWith('#'))
        .map(line => {
            const [from, to, rawStatus = '301', ...extra] = line.split(/\s+/);
            if (!from || !to || extra.length || !/^\d{3}!?$/.test(rawStatus)) throw new Error('Invalid redirect rule.');
            return { from, to, status: Number(rawStatus.replace('!', '')) };
        });
}
export async function buildCloudflare({ root = projectRoot, output = resolve(root, '.cloudflare/public'), clean = true } = {}) {
    root = resolve(root); output = resolve(output);
    // Only this dedicated generated directory may ever be cleared.
    if (output !== resolve(root, '.cloudflare/public')) throw new Error('Unsafe build output path.');
    await mkdir(dirname(output), { recursive: true });
    if (clean) await rm(output, { recursive: true, force: true });
    await mkdir(output, { recursive: true });
    const publishedFiles = new Set(['_headers', '_redirects', 'osu-wrapped/package.json'].map(name => resolve(output, name)));
    for (const name of publicRoots) {
        const from = resolve(root, name);
        try { await stat(from); } catch { continue; }
        await cp(from, resolve(output, name), { recursive: true, dereference: false,
            filter: async path => {
                const name = path.split(/[\\/]/).at(-1);
                if (disallowed(name)) return false;
                const details = await import('node:fs/promises').then(fs => fs.lstat(path));
                if (details.isSymbolicLink()) throw new Error('Symlinks are not allowed in public assets.');
                if (details.isFile()) publishedFiles.add(resolve(output, relative(root, path)));
                return true;
            }
        });
    }
    // Wrapped imports this JSON module at runtime to display its version.
    // Publish only that public field, keeping dependency/build metadata excluded.
    const wrappedPackage = JSON.parse(await readFile(resolve(root, 'osu-wrapped/package.json'), 'utf8'));
    if (typeof wrappedPackage.version !== 'string' || !wrappedPackage.version.trim()) {
        throw new Error('Wrapped public version is missing.');
    }
    await writeFile(resolve(output, 'osu-wrapped/package.json'), JSON.stringify({ version: wrappedPackage.version }) + '\n');
    const rules = deploymentRules(await readFile(resolve(root, '_redirects'), 'utf8'));
    const redirects = [];
    for (const rule of rules) {
        if (rule.from.startsWith('/api/') || rule.from.startsWith('/.netlify/')) continue;
        if (rule.status === 200) {
            if (rule.from.includes('*') || rule.to.includes('*') || !rule.to.endsWith('.html')) {
                throw new Error('Unsupported static rewrite: ' + rule.from);
            }
            const source = resolve(output, '.' + rule.to);
            const destination = resolve(output, '.' + rule.from + (rule.from.endsWith('/') ? 'index.html' : '.html'));
            if (!inside(output, source) || !inside(output, destination)) throw new Error('Invalid rewrite path.');
            await mkdir(dirname(destination), { recursive: true });
            await cp(source, destination);
            publishedFiles.add(destination);
            // Keep direct /pages URLs canonical too.
            if (!redirects.some(item => item.from === rule.to)) redirects.push({ from: rule.to, to: rule.from, status: 301 });
        } else if ([301, 302, 303, 307, 308].includes(rule.status)) redirects.push(rule);
        else throw new Error('Unsupported redirect status.');
    }
    await writeFile(resolve(output, '_redirects'), redirects.map(r => `${r.from} ${r.to} ${r.status}`).join('\n') + '\n');
    const config = parse(await readFile(resolve(root, 'netlify.toml'), 'utf8'));
    const headers = (config.headers || []).filter(rule => !rule.for.startsWith('/api/') && !rule.for.startsWith('/.netlify/'));
    await writeFile(resolve(output, '_headers'), headers.map(rule =>
        rule.for + '\n' + Object.entries(rule.values).map(([name, value]) => `  ${name}: ${value}`).join('\n')).join('\n\n') + '\n');
    let count = 0;
    async function inspect(dir) {
        for (const entry of await readdir(dir, { withFileTypes: true })) {
            const path = resolve(dir, entry.name);
            if (entry.isDirectory()) await inspect(path);
            else {
                // Keep watched directories intact on Windows while removing obsolete output files.
                if (!clean && !publishedFiles.has(path)) { await rm(path, { force: true }); continue; }
                count++;
                if ((await stat(path)).size > 25 * 1024 * 1024) throw new Error('Asset exceeds Cloudflare 25 MiB limit: ' + relative(output, path));
            }
        }
    }
    await inspect(output);
    if (count > 20000) throw new Error('Asset count exceeds the Cloudflare Free plan limit.');
    return { output, count };
}
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
    const result = await buildCloudflare({ clean: process.env.WRANGLER_COMMAND !== 'dev' });
    console.log(`Prepared ${result.count} public assets in .cloudflare/public.`);
}


/**
 * Looking for newer plugin versions, against made-up answers only: what is sent,
 * which project is accepted, how versions are ordered and what happens when a
 * site misbehaves.
 *
 * @author Braydon (Rainnny)
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { compareVersions, parseVersion } from '../src/core/plugins/versions.ts';
import { checkUpdates } from '../src/plugins/updates.ts';

const PAPER = { platform: 'paper' as const, minecraft: '1.21.8' };

const project = (slug: string, downloads = 500_000, loaders = ['paper', 'spigot']) => ({ id: `id-${slug}`, slug, title: slug, project_type: 'mod', loaders, categories: loaders, downloads });
const version = (number: string, changes: Record<string, unknown> = {}) => ({ id: `v-${number.replace(/[^\w.-]/g, '')}`, version_number: number, version_type: 'release', date_published: '2026-05-01T00:00:00Z', loaders: ['paper'], game_versions: ['1.21.8'], ...changes });

interface World {
    projects?: Array<ReturnType<typeof project>>;
    versions?: Record<string, unknown[]>;
    hangar?: unknown[];
    hangarVersions?: unknown[];
}

/** A fetch that answers from made-up data and keeps what was asked. */
function fake(world: World) {
    const asked: Array<{ url: URL; init: RequestInit }> = [];
    const request = (async (input: string, init: RequestInit) => {
        const url = new URL(input);
        asked.push({ url, init });
        const answer = (body: unknown) => new Response(JSON.stringify(body));
        const projects = world.projects ?? [];
        if (url.host === 'hangar.papermc.io') {
            return answer({ result: url.pathname.endsWith('/versions') ? world.hangarVersions ?? [] : world.hangar ?? [] });
        }
        if (url.pathname === '/v2/projects') {
            const ids = JSON.parse(url.searchParams.get('ids')!) as string[];
            return answer(projects.filter(({ slug }) => ids.includes(slug)));
        }
        if (url.pathname === '/v2/search') {
            return answer({ hits: projects.filter(({ title }) => title.toLowerCase() === url.searchParams.get('query')!.toLowerCase()) });
        }
        return answer(world.versions?.[url.pathname.split('/')[3]!] ?? []);
    }) as typeof fetch;
    return { asked, request };
}

const check = async (world: World, name: string, current = '1.0.0', target: Parameters<typeof checkUpdates>[1] = PAPER) =>
    (await checkUpdates({ [name]: { name, version: current } }, target, { fetch: fake(world).request }))[0]!;

test('versions are ordered across common formats', () => {
    const order = (a: string, b: string) => compareVersions(parseVersion(a, ['1.21.8'])!, parseVersion(b, ['1.21.8'])!);
    assert.equal(order('1.10.0', '1.9.4'), 1);
    assert.equal(order('v5.5.17-bukkit', '5.5.17'), 0);
    assert.equal(order('fabric-0.11.0+mc1.21.1', '0.11.0'), 0);
    assert.equal(order('0.6.13+1.21.8', '0.6.9'), 1);
    assert.equal(order('7.3.15+7175-abc1234', '7.3.15'), 0);
    assert.equal(order('2.21.0-SNAPSHOT', '2.21.0'), -1);
    assert.equal(order('2.21.0-dev+110-8a4b1b4', '2.20.1'), 1);
    assert.equal(order('2.0-rc1', '2.0-beta2'), 1);
    assert.equal(order('26.3-558', '26.3-557'), 1);
    assert.equal(order('1.2.0-lite', '1.2.0'), null);
    assert.equal(order('2026.1', '3.4'), null);
    assert.equal(parseVersion('latest'), null);
});

test('only names leave the machine, under the tool name, and redirects are refused', async () => {
    const { asked, request } = fake({ projects: [project('shop', 50)], versions: { 'id-shop': [version('2.0.0')] } });
    await checkUpdates({ Shop: { name: 'Shop', version: '9.8.7', author: 'someone', description: 'secret' }, java: { name: 'java', builtin: true } }, PAPER, { fetch: request });
    for (const { url, init } of asked) {
        assert.ok(['api.modrinth.com', 'hangar.papermc.io'].includes(url.host));
        assert.doesNotMatch(decodeURIComponent(url.href), /9\.8\.7|1\.21\.8|someone|secret|java|paper(?!mc)/i);
        assert.equal(init.redirect, 'error');
        assert.deepEqual(init.headers, { 'user-agent': 'tickdoctor', accept: 'application/json' });
    }
});

test('a newer version of a project that published the one in use is a sure match', async () => {
    const world = { projects: [project('chunky')], versions: { 'id-chunky': [version('1.0.0'), version('1.2.0'), version('2.0.0', { game_versions: ['26.4'] }), version('1.3.0-beta', { version_type: 'beta' }), version('1.4.0', { loaders: ['fabric'] })] } };
    const result = await check(world, 'Chunky');
    assert.equal(result.status, 'newer');
    assert.equal(result.certainty, 'sure');
    assert.equal(result.newest!.version, '1.2.0');
    assert.equal(result.newest!.url, 'https://modrinth.com/project/chunky/version/v-1.2.0');
    assert.doesNotMatch(result.text, /fast|performance|lag/i);
});

test('betas are offered to a server that runs one', async () => {
    const world = { projects: [project('chunky')], versions: { 'id-chunky': [version('1.0.0'), version('1.3.0-beta', { version_type: 'beta' })] } };
    assert.equal((await check(world, 'Chunky', '1.2.0-beta')).newest!.version, '1.3.0-beta');
});

test('a small project of a name is unsure, several of one name give no version, and nothing is not up to date', async () => {
    const small = await check({ projects: [project('clearlag', 2000)], versions: { 'id-clearlag': [version('2.0.0')] } }, 'ClearLag');
    assert.equal(small.certainty, 'unsure');
    assert.match(small.text, /Unsure/);

    const several = await check({ projects: [project('clearlag', 31_000), { ...project('clear-lag', 1800), title: 'ClearLag' }] }, 'ClearLag');
    assert.equal(several.status, 'several projects');
    assert.equal(several.newest, null);
    assert.equal(several.projects.length, 2);

    const missing = await check({ projects: [project('clearlag-extra')] }, 'Clear Lag Deluxe');
    assert.equal(missing.status, 'not found');
    assert.match(missing.text, /not found on Modrinth or Hangar/);
    assert.doesNotMatch(missing.text, /up to date/);
});

test('a resource pack or a mod of the same name is not the plugin', async () => {
    const world = { projects: [{ ...project('essentials'), project_type: 'resourcepack' }, project('lithium', 500_000, ['fabric'])] };
    assert.equal((await check(world, 'essentials')).status, 'not found');
    assert.equal((await check(world, 'lithium')).status, 'not found');
});

test('Hangar is read too, and its links are built from checked names', async () => {
    const world: World = {
        hangar: [{ name: 'Essentials', namespace: { owner: 'EssentialsX', slug: 'Essentials' }, stats: { downloads: 100_000 }, supportedPlatforms: { PAPER: [] } }],
        hangarVersions: [{ name: '2.0.0 \u001b[31m', createdAt: '2026-06-01T00:00:00Z', channel: { name: 'Release' }, downloads: { PAPER: {} }, platformDependencies: { PAPER: ['1.21.8'] } }],
    };
    const result = await check(world, 'Essentials');
    assert.equal(result.newest!.site, 'Hangar');
    assert.equal(result.newest!.version, '2.0.0 ');
    assert.ok(result.newest!.url.startsWith('https://hangar.papermc.io/EssentialsX/Essentials/versions/'));
    assert.doesNotMatch(result.text, /\u001b/);
});

test('versions that cannot be ordered are both shown', async () => {
    const result = await check({ projects: [project('chunky')], versions: { 'id-chunky': [version('1.0.0-lite')] } }, 'Chunky', 'custom');
    assert.equal(result.status, 'cannot compare');
    assert.match(result.text, /custom .*1\.0\.0-lite.*cannot be ordered/);
});

test('without a platform nothing is sent, and without a Minecraft version nothing is offered', async () => {
    const { asked, request } = fake({});
    const [unknown] = await checkUpdates({ a: { name: 'Chunky' } }, { platform: null, minecraft: null }, { fetch: request });
    assert.equal(unknown!.status, 'not checked');
    assert.equal(asked.length, 0);

    const result = await check({ projects: [project('chunky')], versions: { 'id-chunky': [version('2.0.0')] } }, 'Chunky', '1.0.0', { platform: 'paper', minecraft: null });
    assert.equal(result.newest, null);
    assert.match(result.text, /does not say the Minecraft version/);
});

test('the number of plugins is capped and odd names stay on the machine', async () => {
    const { asked, request } = fake({});
    const sources = Object.fromEntries(Array.from({ length: 105 }, (_, i) => [`p${i}`, { name: `Plugin${i}` }]));
    const results = await checkUpdates({ ...sources, odd: { name: 'https://example.com/x' } }, PAPER, { fetch: request, hangarSpacingMs: 0 });
    assert.equal(results.filter(({ status }) => status === 'not checked').length, 6);
    assert.ok(!asked.some(({ url }) => url.href.includes('Plugin104') || url.href.includes('example.com')));
});

test('a site that fails, answers too much or asks to wait is reported, not thrown', async () => {
    for (const answer of [
        () => new Response('no', { status: 500 }),
        () => new Response('x'.repeat(9 * 1024 * 1024)),
        () => new Response('', { status: 429, headers: { 'retry-after': '3600' } }),
        () => new Response('not json'),
        () => {
            throw new TypeError('redirect');
        },
    ]) {
        const [result] = await checkUpdates({ a: { name: 'Chunky' } }, PAPER, { fetch: (async () => answer()) as typeof fetch });
        assert.equal(result!.status, 'not checked');
        assert.match(result!.text, /not checked, /);
    }
});

test('a project with nothing for this server is not reported as missing', async () => {
    const result = await check({ projects: [project('chunky')], versions: { 'id-chunky': [] } }, 'Chunky');
    assert.equal(result.status, 'no suitable version');
    assert.deepEqual(result.projects, ['https://modrinth.com/project/chunky']);
    assert.match(result.text, /has no version for Minecraft 1\.21\.8/);
});

test('an answer says so when one of the sites failed', async () => {
    const { request } = fake({ projects: [project('chunky')], versions: { 'id-chunky': [version('1.0.0')] } });
    const failing = (async (input: string, init: RequestInit) => (new URL(input).host === 'hangar.papermc.io' ? new Response('', { status: 500 }) : request(input, init))) as typeof fetch;
    const [result] = await checkUpdates({ Chunky: { name: 'Chunky', version: '1.0.0' } }, PAPER, { fetch: failing, hangarSpacingMs: 0 });
    assert.equal(result!.status, 'none newer');
    assert.match(result!.text, /Not every site was checked: hangar\.papermc\.io/);
});

/**
 * The web page judges a report like the command line does, with the code it really
 * ships, and talks to nobody but spark's server.
 *
 * @author Braydon (Rainnny)
 */
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { createContext, runInContext } from 'node:vm';
import { gzipSync } from 'node:zlib';
import { buildPage, buildWorker } from '../build/web.ts';
import type { Comparison, MethodChange, ProblemChange, ReportResult, ServerChange } from '../src/core/result/types.ts';
import { SAVED_FILE_NOTICE } from '../src/report/saved.ts';
import { codeIn, readAddress, writeAddress } from '../web/address.ts';
import { clock } from '../web/view/format.ts';
import { linePath } from '../web/view/line.ts';
import { outcome } from '../web/view/outcome.ts';
import { inLocalTime } from '../web/view/report/local.ts';
import type { Answer, Request } from '../web/worker/messages.ts';
import { IDLE, madeUpHealth, madeUpReport, SHOP, ZOMBIE, type MadeUp } from './support/madeup.ts';
import { encode } from './support/raw.ts';
import { made } from './support/results.ts';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const HEAP = join(ROOT, 'test', 'support', 'fixture.sparkheap');
const NETTY = ['java.lang.Thread#run', 'io.netty.channel.nio.NioEventLoop#run', 'com.shop.ProxyListener#onPing'];

let folder = '';
let worker = '';
before(async () => {
    [folder, worker] = await Promise.all([mkdtemp(join(tmpdir(), 'tickdoctor-web-')), buildWorker().then(({ text }) => text)]);
});
after(() => rm(folder, { recursive: true, force: true }));

const profile = (options: MadeUp): Uint8Array => encode('spark.SamplerData', madeUpReport({ players: 30, minutes: 4, ...options }));

/** As browsers had it until late in 2023, which the page still supports. */
class OldUrl extends URL {
    static override canParse = undefined as never;
}

/** The worker of the page, without `eval` and with the given network. */
function startWorker(fetchReport: typeof fetch): (request: Request) => Promise<Answer[]> {
    let receive: (event: { data: Request }) => void = () => assert.fail('the worker listens to nothing');
    let hear: (answer: Answer) => void = () => undefined;
    const self = {
        addEventListener: (_: string, listener: typeof receive) => {
            receive = listener;
        },
        postMessage: (answer: Answer) => hear(answer),
    };
    const context = createContext({ self, fetch: fetchReport, Blob, Response, DecompressionStream, TextDecoder, TextEncoder, URL: OldUrl, AbortSignal, performance, setTimeout, clearTimeout }, { codeGeneration: { strings: false, wasm: false } });
    runInContext(worker, context);
    return (request) => new Promise((resolve) => {
        const answers: Answer[] = [];
        hear = (answer) => {
            answers.push(answer);
            if (answer.kind !== 'stage') {
                resolve(answers);
            }
        };
        receive({ data: request });
    });
}

const noNetwork = async (): Promise<Response> => assert.fail('a file must not cause a request');
const plain = (value: unknown): unknown => JSON.parse(JSON.stringify(value));

async function commandLine(path: string): Promise<ReportResult> {
    const environment: NodeJS.ProcessEnv = { ...process.env, TICKDOCTOR_HOME: join(folder, 'no-such-home') };
    delete environment['TICKDOCTOR_CONFIG'];
    const { stdout } = await promisify(execFile)(process.execPath, [join(ROOT, 'src', 'cli', 'cli.ts'), path, '--json'], { env: environment, maxBuffer: 64 * 1024 * 1024 });
    return JSON.parse(stdout) as ReportResult;
}

test('every kind of report gets the same result as on the command line', async (t) => {
    const reports: Record<string, Uint8Array> = {
        profile: profile({ stacks: [[SHOP, [9000, 9000, 30_000, 9000]], [ZOMBIE, 40_000], [IDLE, 60_000]], tps: 14, medianMs: 70, p95Ms: 90, files: { 'server.properties': { 'simulation-distance': 12 } } }),
        spikes: profile({ stacks: [[SHOP, 30_000]], ticksOver: { ms: 100, included: 20 }, maxMs: 900 }),
        locks: profile({ mode: 'LOCK', stacks: [[SHOP, 30_000]] }),
        allocation: profile({ mode: 'ALLOCATION', interval: 524_287, stacks: [[SHOP, 900_000_000], [ZOMBIE, 500_000_000]] }),
        proxy: profile({ type: 'PROXY', platform: 'Velocity', threads: { 'Netty epoll Worker #1': [[NETTY, 30_000]] } }),
        health: encode('spark.HealthData', madeUpHealth({})),
        heap: await readFile(HEAP),
    };
    await Promise.all(Object.entries(reports).map(([name, bytes]) => t.test(name, async () => {
        const path = join(folder, name);
        await writeFile(path, bytes);
        const [answers, expected] = await Promise.all([startWorker(noNetwork)({ kind: 'open', source: { file: new File([bytes as Uint8Array<ArrayBuffer>], name) } }), commandLine(path)]);
        const last = answers.at(-1)!;
        assert.equal(last.kind, 'opened', JSON.stringify(last));
        assert.deepEqual(plain((last as Extract<Answer, { kind: 'opened' }>).result), expected);
    })));
});

test('a code is downloaded from spark, packed or not, and its call paths can be asked for', async () => {
    const bytes = profile({ stacks: [[SHOP, 90_000]] });
    const asked: string[] = [];
    const ask = startWorker(async (url, options) => {
        asked.push(`${String(url)} ${options?.redirect}`);
        return new Response(gzipSync(bytes), { headers: { 'content-type': 'application/x-spark-sampler' } });
    });
    const answers = await ask({ kind: 'open', source: { code: 'abcdef1234' } });
    const { result, task } = answers.at(-1) as Extract<Answer, { kind: 'opened' }>;
    assert.deepEqual(asked, ['https://spark-usercontent.lucko.me/abcdef1234 error']);
    assert.deepEqual([...new Set(answers.map((answer) => (answer.kind === 'stage' ? answer.stage : 'end')))], ['load', 'unpack', 'read', 'judge', 'end']);
    const [first] = result.findings!.main!.problems;
    assert.ok(task.includes(first!.brief));
    const [paths] = await ask({ kind: 'paths', problem: first!.id });
    assert.ok(paths?.kind === 'paths' && paths.paths!.below.length > 0);
});

test('a comparison says which report failed, and a failure says why', async () => {
    const good = { file: new File([profile({ stacks: [[SHOP, 90_000]] }) as Uint8Array<ArrayBuffer>], 'good') };
    const failure = async (request: Request, status = 404): Promise<Extract<Answer, { kind: 'failed' }>['failure']> => {
        const last = (await startWorker(async () => new Response('gone', { status }))(request)).at(-1)!;
        assert.equal(last.kind, 'failed');
        return plain((last as Extract<Answer, { kind: 'failed' }>).failure) as Extract<Answer, { kind: 'failed' }>['failure'];
    };
    const missing = await failure({ kind: 'compare', before: [good], after: [good, { code: 'abcdef1234' }] });
    assert.deepEqual([missing.kind, missing.position], ['gone', { side: 'after', number: 2, of: 2 }]);
    const file = (content: string) => ({ kind: 'open', source: { file: new File([content], 'x') } } as const);
    assert.equal((await failure({ kind: 'open', source: { code: 'abcdef1234' } }, 500)).kind, 'server');
    assert.equal((await failure(file('hello, this is no report'))).kind, 'damaged');
    assert.equal((await failure(file('{"format":"other"}'))).kind, 'saved');
    assert.equal((await failure(file('JAVA PROFILE 1.0.2\0'))).kind, 'heap-dump');
});

test('the built page may only reach spark\'s server, runs no text as code and names nothing of this computer', async () => {
    const files = await buildPage();
    const policy = /http-equiv="Content-Security-Policy" content="([^"]+)"/.exec(files['index.html'])![1]!;
    assert.match(policy, /connect-src 'self' https:\/\/spark-usercontent\.lucko\.me(;|$)/);
    assert.deepEqual(policy.match(/https?:[^\s;]+/g), ['https://spark-usercontent.lucko.me']);
    assert.match(policy, /default-src 'none'/);
    assert.doesNotMatch(policy, /unsafe|\*|data:/);
    assert.doesNotMatch(files['index.html'], /<script(?![^>]*src="(page|theme)\.js\?v=)|<(?:script|link|img|iframe)[^>]*(?:src|href)="(?:https?:)?\/\//);
    assert.doesNotMatch(files['style.css'], /@import|url\(/);
    for (const name of ['page.js', 'theme.js'] as const) {
        assert.doesNotMatch(files[name], /\beval\(|\bnew Function\b|\bFunction\(|\bFunction\.apply|importScripts|sendBeacon|XMLHttpRequest\(|innerHTML/, name);
    }
    for (const [name, content] of Object.entries(files)) {
        const text = Buffer.from(content).toString();
        for (const local of [ROOT, ROOT.replaceAll('\\', '/'), ROOT.replaceAll('\\', '\\\\')]) {
            assert.ok(!text.includes(local.slice(0, -1)), name);
        }
        assert.doesNotMatch(text, /[A-Z]:[\\/]+Users|file:\/\/\/|\/home\/\w/, name);
    }
});

test('a link to the page shows a picture that exists and has the promised size', async () => {
    const { 'index.html': html, 'preview.png': picture } = await buildPage();
    const tag = (name: string): string => new RegExp(`<meta (?:property|name)="${name}" content="([^"]+)"`).exec(html)?.[1] ?? assert.fail(name);
    assert.equal(tag('og:image'), `${tag('og:url')}preview.png`);
    assert.match(tag('og:url'), /^https:\/\/.+\/$/);
    // the size of a PNG follows its signature and the name of its first part
    const size = new DataView(picture.buffer, picture.byteOffset + 16, 8);
    assert.deepEqual([size.getUint32(0), size.getUint32(4)], [Number(tag('og:image:width')), Number(tag('og:image:height'))]);
});

test('the example shows every part of the page', async () => {
    const { 'example.sparkprofile': example } = await buildPage();
    const asked: string[] = [];
    const ask = startWorker(async (url) => {
        asked.push(String(url));
        return new Response(example as Uint8Array<ArrayBuffer>);
    });
    const opened = (await ask({ kind: 'open', source: { example: 'https://example.com/example.sparkprofile' } })).at(-1)!;
    assert.equal(opened.kind, 'opened', JSON.stringify(opened));
    const { result: { findings }, savedFile } = opened as Extract<Answer, { kind: 'opened' }>;
    const { verdict, main, minutes, nextStep } = findings!;
    assert.deepEqual(asked, ['https://example.com/example.sparkprofile']);
    assert.equal(savedFile, false);
    assert.equal(verdict.level, 'overloaded');
    assert.ok(nextStep, 'what to do now');
    assert.ok(main!.problems.some(({ spread }) => spread) && main!.problems.some(({ spread }) => !spread), 'both groups of causes');
    assert.ok(main!.problems.some(({ starts }) => (starts?.entries.length ?? 0) >= 3), 'a plugin and what starts it');
    assert.ok(main!.problems.some(({ suspects }) => suspects), 'who may rewrite items');
    assert.ok(main!.problems.some(({ places }) => places?.places.length), 'a crowded place');
    assert.ok(minutes.some(({ unusual }) => unusual.some(({ suspect }) => suspect)), 'a minute with a suspect');
});

test('any plugin and method of an open report can be looked up, and nothing in a saved one', async () => {
    const ask = startWorker(noNetwork);
    await ask({ kind: 'open', source: { file: new File([profile({ stacks: [[SHOP, 90_000], [ZOMBIE, 90_000]] }) as Uint8Array<ArrayBuffer>], 'x') } });
    const [known] = await ask({ kind: 'names' });
    assert.ok(known?.kind === 'names' && known.names.length > 1);
    const plugin = known.names.find(({ kind }) => kind === 'plugin')!;
    const [found] = await ask({ kind: 'find', name: plugin.name });
    assert.ok(found?.kind === 'found' && found.lookup?.name === plugin.name && found.lookup.groups.length > 0);
    const [missing] = await ask({ kind: 'find', name: 'no such thing' });
    assert.ok(missing?.kind === 'found' && missing.lookup === null);
    await ask({ kind: 'open', source: { file: new File([JSON.stringify(made({ problems: [['tick/plugin:Shop', 40, 4]] }))], 'x') } });
    const [none] = await ask({ kind: 'names' });
    assert.ok(none?.kind === 'names' && none.names.length === 0);
});

test('an address holds codes only, and is read back as it was written', () => {
    for (const text of ['abcdef1234', ' https://spark.lucko.me/abcdef1234 ', 'spark.lucko.me/abcdef1234', 'https://spark.lucko.me/abcdef1234?x=1#y']) {
        assert.equal(codeIn(text), 'abcdef1234');
    }
    for (const text of ['', 'hello', 'https://example.com/abcdef1234', 'javascript:alert(1)', '../abcdef1234', 'example.com/abcdef1234']) {
        assert.throws(() => codeIn(text), text);
    }
    const comparison = { kind: 'compare', before: ['abcdef1234', 'bcdefg2345'], after: ['cdefgh3456'] } as const;
    const address = writeAddress({ kind: 'compare', before: [...comparison.before], after: [...comparison.after] });
    assert.equal(address, 'compare/abcdef1234,bcdefg2345/cdefgh3456');
    assert.deepEqual(readAddress(`#${address}`), comparison);
    assert.deepEqual(readAddress('#abcdef1234'), { kind: 'report', code: 'abcdef1234' });
    assert.deepEqual(readAddress(''), { kind: 'start' });
    assert.deepEqual(readAddress(`#${writeAddress({ kind: 'example' })}`), { kind: 'example' });
    assert.deepEqual(readAddress(`#${address.replace(',', '%2C')}`), comparison, 'some programs change the commas of a link');
    assert.throws(() => readAddress('#<img src=x>'));
    assert.throws(() => readAddress('#%2'));
});

test('a saved result is marked as one, and a report is not', async () => {
    const open = async (content: string | Uint8Array): Promise<Extract<Answer, { kind: 'opened' }>> => {
        const last = (await startWorker(noNetwork)({ kind: 'open', source: { file: new File([content as Uint8Array<ArrayBuffer>], 'x') } })).at(-1)!;
        assert.equal(last.kind, 'opened', JSON.stringify(last));
        return last as Extract<Answer, { kind: 'opened' }>;
    };
    const saved = await open(JSON.stringify(made({ problems: [['tick/plugin:Shop', 40, 4]] })));
    assert.equal(saved.savedFile, true);
    assert.equal(saved.task.split('\n')[1], SAVED_FILE_NOTICE);
    const report = await open(profile({ stacks: [[SHOP, 90_000]] }));
    assert.equal(report.savedFile, false);
    assert.ok(!report.task.includes(SAVED_FILE_NOTICE));
});

test('the headline of a comparison claims no more than is proven', () => {
    const say = (server: ServerChange['status'], ...statuses: Array<ProblemChange['status']>): [string, string, string] => {
        const change = { status: server, text: 'About the server.', tps: { before: null, after: null } } as ServerChange;
        const problems = statuses.map((status, i) => ({
            id: `tick/${i}`, title: `Cost ${i}`, status, unit: 'ms per tick', cost: { before: 3, after: 1 }, methods: [] as MethodChange[], reason: null,
        }) as unknown as ProblemChange);
        const { severity, word, text } = outcome({ server: change, problems, changes: [], load: null } as unknown as Comparison, change);
        return [severity, word, text];
    };
    assert.deepEqual(say('better', 'fixed').slice(0, 2), ['good', 'It got better']);
    assert.deepEqual(say('worse').slice(0, 2), ['bad', 'It got worse']);
    assert.deepEqual(say('better', 'new').slice(0, 2), ['warning', 'Better and worse']);
    assert.deepEqual(say('cannot-tell', 'cannot-tell'), ['unknown', 'No change is proven', 'About the server.']);
    const [severity, word, text] = say('cannot-tell', 'better', 'cannot-tell');
    assert.deepEqual([severity, word], ['good', 'A cost went down']);
    assert.match(text, /^Cost 0 costs less \(.*\)\. For the server as a whole no change is proven\.$/);
    assert.deepEqual(say('unchanged', 'new', 'worse').slice(0, 2), ['bad', 'Some costs went up']);
    assert.deepEqual(say('cannot-tell', 'fixed', 'new').slice(0, 2), ['warning', 'Costs went down and up']);
});

test('times in a result become the visitor\'s own, but not in what is copied', () => {
    const shown = inLocalTime({ text: 'From 23:50 UTC to 00:10 UTC.', brief: 'At 23:50 UTC.' }, '2026-03-14T23:45:30.000Z');
    assert.deepEqual(shown, { text: `From ${clock('2026-03-14T23:50:00Z')} to ${clock('2026-03-15T00:10:00Z')}.`, brief: 'At 23:50 UTC.' });
});

test('a chart leaves gaps where a minute is unknown and still shows a minute between two gaps', () => {
    const draw = (...values: Array<number | null>) => linePath(values, (i) => i, (value) => value);
    assert.deepEqual(draw(1, 2, null, 3, null, 4, 5), { line: 'M0.0 1.0L1.0 2.0M5.0 4.0L6.0 5.0', dots: 'M3.0 3.0h0' });
    assert.deepEqual(draw(7, null), { line: '', dots: 'M0.0 7.0h0' });
});

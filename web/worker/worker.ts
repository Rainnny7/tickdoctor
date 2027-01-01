/**
 * Loads, unpacks and judges reports beside the page, which stays usable meanwhile.
 *
 * @author Braydon (Rainnny)
 */
import { compareResults } from '../../src/core/compare/index.ts';
import type { ReportResult } from '../../src/core/result/types.ts';
import { wholeTask } from '../../src/report/diagnosis.ts';
import { download, MAX_BYTES, readAll, tooLarge } from '../../src/report/download.ts';
import { ReportError } from '../../src/report/errors.ts';
import { judgeReport, type OpenReport } from '../../src/report/judge.ts';
import { openFile } from '../../src/report/open.ts';
import { parseTarget } from '../../src/report/target.ts';
import { unpack } from '../../src/report/unpack.ts';
import type { Answer, Position, Request, Source, Stage } from './messages.ts';

/** Messages about bytes are for the eye, so a few per second are plenty. */
const BYTES_EVERY_MS = 100;
/** How a Java heap dump starts. */
const HEAP_DUMP = 'JAVA PROFILE';

const say = (answer: Answer): void => self.postMessage(answer);

/** Tells the page which step has begun, and how many bytes it is at. */
function reporter(position: Position | null): (stage: Stage) => (bytes: number) => void {
    return (stage) => {
        say({ kind: 'stage', stage, bytes: 0, position });
        let last = 0;
        return (bytes) => {
            const now = performance.now();
            if (now - last >= BYTES_EVERY_MS) {
                last = now;
                say({ kind: 'stage', stage, bytes, position });
            }
        };
    };
}

async function bytesOf(file: File, onBytes: (size: number) => void): Promise<Uint8Array<ArrayBuffer>> {
    if (await file.slice(0, HEAP_DUMP.length).text() === HEAP_DUMP) {
        throw new ReportError('heap-dump', 'this is a whole Java heap dump, which only the command line reads');
    }
    if (file.size > MAX_BYTES) {
        throw tooLarge();
    }
    return readAll(file.stream(), onBytes);
}

async function open(source: Source, position: Position | null, details: boolean): Promise<OpenReport> {
    const begin = reporter(position);
    const options = { details, onRead: () => void begin('judge') };
    if ('file' in source) {
        const packed = await bytesOf(source.file, begin('load'));
        const bytes = await unpack(packed, begin('unpack'));
        begin('read');
        return openFile(bytes, options);
    }
    if ('example' in source) {
        const { bytes: packed } = await download(source.example, { onBytes: begin('load') });
        const bytes = await unpack(packed);
        begin('read');
        return openFile(bytes, options);
    }
    const target = parseTarget(source.code, { sparkOnly: true });
    if (target.kind !== 'url') {
        throw new ReportError('link', 'this is not the code of a spark report');
    }
    const { type, bytes: packed } = await download(target.url, { onBytes: begin('load') });
    const bytes = await unpack(packed, begin('unpack'));
    begin('read');
    return judgeReport(bytes, type, options);
}

let opened: OpenReport | null = null;
/** The report being read, for the message when it fails. */
let current: Position | null = null;

async function answer(request: Request): Promise<Answer> {
    current = null;
    if (request.kind === 'paths') {
        return { kind: 'paths', problem: request.problem, paths: await opened?.pathsOf(request.problem) ?? null };
    }
    if (request.kind === 'find') {
        return { kind: 'found', name: request.name, lookup: await opened?.find(request.name) ?? null };
    }
    if (request.kind === 'names') {
        return { kind: 'names', names: await opened?.names() ?? [] };
    }
    if (request.kind === 'open') {
        opened = await open(request.source, null, true);
        return { kind: 'opened', result: opened.result, task: wholeTask(opened), savedFile: opened.savedFile };
    }
    const results: Record<Position['side'], ReportResult[]> = { before: [], after: [] };
    let savedFile = false;
    // one after the other, since a large report takes a lot of memory while it is judged
    for (const side of ['before', 'after'] as const) {
        for (const [i, source] of request[side].entries()) {
            current = { side, number: i + 1, of: request[side].length };
            const report = await open(source, current, false);
            savedFile ||= report.savedFile;
            results[side].push(report.result);
        }
    }
    current = null;
    return { kind: 'compared', comparison: compareResults(results.before, results.after), savedFile };
}

let queue = Promise.resolve();
self.addEventListener('message', ({ data }: MessageEvent<Request>) => {
    queue = queue.then(async () => {
        try {
            say(await answer(data));
        } catch (error) {
            const message = error instanceof Error ? error.message : String(error);
            say({ kind: 'failed', failure: { kind: error instanceof ReportError ? error.kind : 'unexpected', message, position: current } });
        }
    });
});

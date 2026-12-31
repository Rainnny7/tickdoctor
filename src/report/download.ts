/**
 * Downloads a report. Runs in a browser too.
 *
 * Whatever is behind a link is untrusted, so it is never followed to another
 * address, and a download cannot fill the memory.
 *
 * @author Braydon (Rainnny)
 */
import type { SparkType } from '../core/format/types.ts';
import { ReportError } from './errors.ts';
import { CONTENT_TYPES } from './target.ts';

/** Several times the size of the largest reports seen, unpacked. */
export const MAX_BYTES = 512 * 1024 * 1024;
const TIMEOUT_MS = 120_000;

/** For a download, a file or an unpacked report over the limit. */
export const tooLarge = (): ReportError => new ReportError('too-large', `the report is larger than ${MAX_BYTES / 1024 / 1024} MB, which no real report is`);

/** Reads a stream to its end, or throws once it holds more than any report. */
export async function readAll(stream: ReadableStream<Uint8Array>, onBytes?: (size: number) => void): Promise<Uint8Array<ArrayBuffer>> {
    const chunks: Uint8Array[] = [];
    let size = 0;
    const reader = stream.getReader();
    for (let next = await reader.read(); !next.done; next = await reader.read()) {
        size += next.value.length;
        if (size > MAX_BYTES) {
            await reader.cancel().catch(() => undefined);
            throw tooLarge();
        }
        chunks.push(next.value);
        onBytes?.(size);
    }
    const all = new Uint8Array(size);
    let at = 0;
    for (const chunk of chunks) {
        all.set(chunk, at);
        at += chunk.length;
    }
    return all;
}

export interface DownloadOptions {
    headers?: Record<string, string>;
    timeoutMs?: number;
    /** Called with the size so far. */
    onBytes?: (size: number) => void;
}

/** Downloads what is behind a link, with the kind of report the server says it is. */
export async function download(url: string, { headers = {}, timeoutMs = TIMEOUT_MS, onBytes }: DownloadOptions = {}): Promise<{ type: SparkType | null; bytes: Uint8Array<ArrayBuffer> }> {
    const signal = AbortSignal.timeout(timeoutMs);
    const unreachable = (error: unknown): ReportError =>
        new ReportError('network', `could not download the report from ${new URL(url).host}${signal.aborted ? ': it took too long' : ''}`, { cause: error });
    let response: Response;
    try {
        response = await fetch(url, { headers, redirect: 'error', credentials: 'omit', referrerPolicy: 'no-referrer', signal });
    } catch (error) {
        throw unreachable(error);
    }
    if (!response.ok) {
        throw response.status === 404
            ? new ReportError('gone', 'there is no report under this link. The code may be mistyped, or the report was deleted, which spark does after a while')
            : new ReportError('server', `the server answered ${response.status} instead of a report`);
    }
    const contentType = (response.headers.get('content-type') ?? '').split(';')[0]!.trim();
    try {
        return { type: CONTENT_TYPES[contentType] ?? null, bytes: response.body ? await readAll(response.body, onBytes) : new Uint8Array() };
    } catch (error) {
        throw error instanceof ReportError ? error : unreachable(error);
    }
}

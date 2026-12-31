/**
 * Gets the bytes of a report, from spark's server or from a file.
 *
 * Whatever is behind a link is untrusted, so it is never followed to another
 * address, and neither a download nor its unpacked form can fill the memory.
 *
 * @author Braydon (Rainnny)
 */
import { readFile, stat } from 'node:fs/promises';
import { brotliDecompressSync, gunzipSync, inflateSync } from 'node:zlib';
import type { SparkType } from '../core/format/types.ts';

const BYTEBIN = 'https://spark-usercontent.lucko.me';
const SPARK_HOSTS = ['spark.lucko.me', new URL(BYTEBIN).hostname];
const CODE = /^[a-zA-Z0-9]{6,20}$/;
/** Several times the size of the largest reports seen, unpacked. */
const MAX_BYTES = 512 * 1024 * 1024;
const TIMEOUT_MS = 120_000;

const CONTENT_TYPES: Record<string, SparkType> = {
    'application/x-spark-sampler': 'sampler',
    'application/x-spark-heap': 'heap',
    'application/x-spark-health': 'health',
};

export interface Loaded {
    type: SparkType | null;
    buffer: Buffer;
    code: string;
}

export type Target = { kind: 'url'; url: string; code: string } | { kind: 'file'; path: string; code: string };

const tooLarge = () => new Error(`the report is larger than ${MAX_BYTES / 1024 / 1024} MB, which no real report is`);

/**
 * Unpacks a report. The headers do not say reliably whether fetch() already did
 * that, so the first bytes decide.
 */
function decompress(bytes: Buffer): Buffer {
    const [first, second] = bytes;
    const unpack = first === 0x1f && second === 0x8b ? gunzipSync : first === 0x78 ? inflateSync : first === 0x1b && second === 0x2f ? brotliDecompressSync : null;
    if (!unpack) {
        return bytes;
    }
    try {
        return unpack(bytes, { maxOutputLength: MAX_BYTES });
    } catch (error) {
        throw (error as NodeJS.ErrnoException).code === 'ERR_BUFFER_TOO_LARGE' ? tooLarge() : new Error('could not unpack this report: the data is damaged or not a spark report');
    }
}

/**
 * Works out what the user named. With `sparkOnly`, for callers that pass on what
 * others wrote, links lead to spark's server alone.
 */
export function parseTarget(target: string, { sparkOnly = false } = {}): Target {
    if (CODE.test(target)) {
        return { kind: 'url', url: `${BYTEBIN}/${target}`, code: target };
    }
    if (/^[a-z][a-z\d+.-]+:\/\//i.test(target)) {
        const url = URL.parse(target);
        const code = url?.pathname.replace(/^\/+|\/+$/g, '') ?? '';
        if (url && /^https?:$/.test(url.protocol)) {
            if (SPARK_HOSTS.includes(url.host) && CODE.test(code)) {
                return { kind: 'url', url: `${BYTEBIN}/${code}`, code };
            }
            if (!sparkOnly && !SPARK_HOSTS.includes(url.host)) {
                return { kind: 'url', url: target, code };
            }
        }
        throw new Error('this is not a link to a spark report. They look like https://spark.lucko.me/YOUR_CODE');
    }
    if (sparkOnly && /^[\\/]{2}/.test(target)) {
        throw new Error('only files on this computer can be read, not network paths');
    }
    return { kind: 'file', path: target, code: target };
}

async function download(url: string): Promise<{ type: SparkType | null; bytes: Buffer }> {
    const signal = AbortSignal.timeout(TIMEOUT_MS);
    let response: Response;
    try {
        response = await fetch(url, { headers: { 'User-Agent': 'spark-reader' }, redirect: 'error', signal });
    } catch (error) {
        throw new Error(`could not download the report from ${new URL(url).host}${signal.aborted ? ': it took too long' : ''}`, { cause: error });
    }
    if (!response.ok) {
        throw new Error(response.status === 404
            ? 'there is no report under this link. The code may be mistyped, or the report was deleted, which spark does after a while'
            : `the server answered ${response.status} instead of a report`);
    }
    const chunks: Uint8Array[] = [];
    let size = 0;
    for await (const chunk of response.body ?? []) {
        size += chunk.length;
        if (size > MAX_BYTES) {
            throw tooLarge();
        }
        chunks.push(chunk);
    }
    const contentType = (response.headers.get('content-type') ?? '').split(';')[0]!.trim();
    return { type: CONTENT_TYPES[contentType] ?? null, bytes: Buffer.concat(chunks) };
}

/** Loads a report from a code, a link or a file. */
export async function load(target: Target): Promise<Loaded> {
    if (target.kind === 'url') {
        const { type, bytes } = await download(target.url);
        return { type, buffer: decompress(bytes), code: target.code };
    }
    const info = await stat(target.path).catch(() => null);
    if (!info?.isFile()) {
        throw new Error('there is no such file, and it is not the code of a spark report either');
    }
    if (info.size > MAX_BYTES) {
        throw tooLarge();
    }
    return { type: null, buffer: decompress(await readFile(target.path)), code: target.code };
}

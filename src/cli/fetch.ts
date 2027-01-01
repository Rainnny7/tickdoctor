/**
 * Gets the bytes of a report, from spark's server or from a file.
 *
 * Whatever is behind a link is untrusted, so neither a download nor its unpacked
 * form can fill the memory.
 *
 * @author Braydon (Rainnny)
 */
import { readFile, stat } from 'node:fs/promises';
import { brotliDecompressSync, gunzipSync, inflateSync } from 'node:zlib';
import type { SparkType } from '../core/format/types.ts';
import { download, MAX_BYTES, tooLarge } from '../report/download.ts';
import { ReportError } from '../report/errors.ts';
import { isHprof } from '../hprof/hprof.ts';
import type { Target } from '../report/target.ts';
import { cannotUnpack, packingOf } from '../report/unpack.ts';

export interface Loaded {
    type: SparkType | null;
    buffer: Uint8Array;
    code: string;
}

const UNPACK = { gzip: gunzipSync, deflate: inflateSync, brotli: brotliDecompressSync };

function decompress(bytes: Uint8Array): Uint8Array {
    const packing = packingOf(bytes);
    if (!packing) {
        return bytes;
    }
    try {
        return UNPACK[packing](bytes, { maxOutputLength: MAX_BYTES });
    } catch (error) {
        throw (error as NodeJS.ErrnoException).code === 'ERR_BUFFER_TOO_LARGE' ? tooLarge() : cannotUnpack(error);
    }
}

const heapDump = (what: string): ReportError =>
    new ReportError('heap-dump', `this is a ${what}, which only the command line reads, and which compare and the MCP server cannot use. Run: tickdoctor <path of the dump>`);

/** Loads a report from a code, a link or a file. */
export async function load(target: Target): Promise<Loaded> {
    if (target.kind === 'url') {
        const { type, bytes } = await download(target.url, { headers: { 'User-Agent': 'tickdoctor' } });
        return { type, buffer: decompress(bytes), code: target.code };
    }
    const info = await stat(target.path).catch(() => null);
    if (info?.isDirectory()) {
        throw new Error('this is a folder and not a report. Name a report file in it. To search source code there, use: tickdoctor scan <folder>');
    }
    if (!info?.isFile()) {
        throw new Error('there is no such file, and it is not the code of a spark report either');
    }
    // before the size: a dump is often far larger than any report
    if (await isHprof(target.path)) {
        throw heapDump('Java heap dump');
    }
    if (info.size > MAX_BYTES) {
        throw tooLarge();
    }
    const buffer = decompress(await readFile(target.path));
    if (Buffer.from(buffer.subarray(0, 13)).toString('latin1') === 'JAVA PROFILE ') {
        throw heapDump('packed Java heap dump: unpack it first. It');
    }
    return { type: null, buffer, code: target.code };
}

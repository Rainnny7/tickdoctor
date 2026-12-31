/**
 * How reports are packed, and unpacking them with what a browser has.
 *
 * @author Braydon (Rainnny)
 */
import { readAll } from './download.ts';
import { ReportError } from './errors.ts';

export type Packing = 'gzip' | 'deflate' | 'brotli';

/** How a report is packed. The headers do not say reliably whether fetch() already unpacked it, so the first bytes decide. */
export function packingOf([first, second]: Uint8Array): Packing | null {
    return first === 0x1f && second === 0x8b ? 'gzip' : first === 0x78 ? 'deflate' : first === 0x1b && second === 0x2f ? 'brotli' : null;
}

/** For data that cannot be unpacked. */
export const cannotUnpack = (cause: unknown): ReportError =>
    new ReportError('damaged', 'could not unpack this report: the data is damaged or not a spark report', { cause });

/** Unpacks a report in a browser. */
export async function unpack(bytes: Uint8Array<ArrayBuffer>, onBytes?: (size: number) => void): Promise<Uint8Array<ArrayBuffer>> {
    const packing = packingOf(bytes);
    if (!packing) {
        return bytes;
    }
    let stream: DecompressionStream;
    try {
        // few browsers know brotli, and those that do not throw here
        stream = new DecompressionStream(packing as ConstructorParameters<typeof DecompressionStream>[0]);
    } catch (error) {
        throw new ReportError('packing', `this report is packed with ${packing}, which this browser cannot unpack`, { cause: error });
    }
    try {
        return await readAll(new Blob([bytes]).stream().pipeThrough(stream), onBytes);
    } catch (error) {
        throw error instanceof ReportError ? error : cannotUnpack(error);
    }
}

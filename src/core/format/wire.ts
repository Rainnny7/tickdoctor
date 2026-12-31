/**
 * Reading protobuf's wire format by hand, for the parts of a report that are too
 * large to turn into objects first.
 *
 * Every read is checked against the end of the data, so damaged input stops with
 * an error and is never read as half a report.
 *
 * @author Braydon (Rainnny)
 */

/** Wire types spark uses. 3 and 4 are groups, which it never writes. */
export const VARINT = 0;
export const FIXED64 = 1;
export const DELIMITED = 2;
const FIXED32 = 5;

/** A position in a report's bytes, and the steps to move it. */
export class WireReader {
    position = 0;
    readonly bytes: Uint8Array;
    private readonly view: DataView;

    constructor(bytes: Uint8Array) {
        this.bytes = bytes;
        this.view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    }

    /** The low 32 bits of a varint. Longer ones only occur in fields that are skipped. */
    varint(): number {
        const { bytes } = this;
        let byte = this.next();
        if (byte < 128) {
            return byte;
        }
        let value = byte & 127;
        for (let shift = 7; shift < 70; shift += 7) {
            if (this.position >= bytes.length) {
                break;
            }
            byte = bytes[this.position++]!;
            if (shift < 32) {
                value |= (byte & 127) << shift;
            }
            if (byte < 128) {
                return value >>> 0;
            }
        }
        throw new Error('a number does not end');
    }

    /** Reads the length of a field and returns where the field ends. */
    fieldEnd(limit: number): number {
        const length = this.varint();
        return this.checked(this.position + length, limit);
    }

    double(): number {
        const value = this.view.getFloat64(this.position, true);
        this.position += 8;
        return value;
    }

    /** Moves past the value of a field. */
    skip(wireType: number, limit: number): void {
        switch (wireType) {
            case VARINT:
                this.varint();
                this.checked(this.position, limit);
                break;
            case FIXED64:
                this.position = this.checked(this.position + 8, limit);
                break;
            case DELIMITED:
                this.position = this.fieldEnd(limit);
                break;
            case FIXED32:
                this.position = this.checked(this.position + 4, limit);
                break;
            default:
                throw new Error('a field has no valid type');
        }
    }

    private next(): number {
        if (this.position >= this.bytes.length) {
            throw new Error('the data ends inside a field');
        }
        return this.bytes[this.position++]!;
    }

    private checked(end: number, limit: number): number {
        if (end > limit) {
            throw new Error('a field runs past its message');
        }
        return end;
    }
}

/**
 * Calls `visit` for every field of the message between two positions. Return
 * true from it to stop early. The reader stands at the value while it runs.
 */
export function eachField(
    reader: WireReader,
    start: number,
    end: number,
    visit: (id: number, wireType: number, fieldStart: number, valueEnd: number) => boolean | void,
): void {
    reader.position = start;
    while (reader.position < end) {
        const fieldStart = reader.position;
        const tag = reader.varint();
        const wireType = tag & 7;
        if (tag >>> 3 === 0) {
            throw new Error('a field has no number');
        }
        const valueStart = reader.position;
        reader.skip(wireType, end);
        const next = reader.position;
        reader.position = valueStart;
        if (visit(tag >>> 3, wireType, fieldStart, next)) {
            return;
        }
        reader.position = next;
    }
}

import { open, stat } from 'node:fs/promises';
import type { HeapData, HeapEntry } from '../core/format/types.ts';

/**
 * Streaming HPROF (JAVA PROFILE 1.0.x) reader that produces the same flat class
 * histogram spark's heap summary gives, {type, instances, size} per class, so
 * a real binary heap dump can feed the existing heap analysis.
 *
 * It deliberately does NOT build the object graph. A full hprof is far too large
 * to hold in memory (the file that motivated this was 3.6 GB), and the heap
 * report only needs a shallow histogram anyway. We stream the file once and keep
 * bounded state: a symbol table, a class-id→name map, the field types of each
 * class and per-class running counts. Everything object-sized is skipped, not stored.
 *
 * A dump does not say how much memory an object takes: its CLASS_DUMP sizes count
 * no header and 8 bytes for each reference. So sizes are worked out from the field
 * types with HotSpot's layout, and are estimates. The layout in use is read from the
 * static fields of `Unsafe`, which hold the reference size and where the elements
 * of an array start. A dump without them is taken to use compressed pointers (a 12
 * byte header and 4 byte references), as a heap under about 32 GB does by default.
 *
 * Format reference: the classic HAT/HPROF binary layout. Records are
 *   u1 tag, u4 time, u4 length, <length bytes body>
 * and the heap-dump body is a stream of sub-records (CLASS/INSTANCE/ARRAY dumps
 * and GC roots). HotSpot's dumpHeap(), what `/spark heapdump`, jcmd
 * GC.heap_dump and -XX:+HeapDumpOnOutOfMemoryError all emit, uses only the
 * standard tag set handled below.
 */

// HPROF basic type codes → element size in bytes (object uses the id size).
const OBJECT = 2;
const INT = 10;
const LONG = 11;
const TYPE_SIZE: Record<number, number> = {
    4: 1, // boolean
    5: 2, // char
    6: 4, // float
    7: 8, // double
    8: 1, // byte
    9: 2, // short
    10: 4, // int
    11: 8, // long
};
const PRIM_NAME: Record<number, string> = {
    4: 'boolean',
    5: 'char',
    6: 'float',
    7: 'double',
    8: 'byte',
    9: 'short',
    10: 'int',
    11: 'long',
};

/** How the objects of the dumped heap are laid out in memory, in bytes. */
export interface HeapLayout {
    header: number;
    reference: number;
    /** False when the dump did not say, and the usual layout was taken. */
    known: boolean;
}

/** The histogram of a dump, with the layout its sizes were worked out for. */
export type HprofHistogram = HeapData & { layout: HeapLayout };

/** Objects start at a multiple of 8. */
const aligned = (bytes: number): number => Math.ceil(bytes / 8) * 8;

/**
 * Where the first element of an array starts. Compressed class pointers leave room for
 * the length within 16 bytes. Without them 8 byte elements start at 24, others at 20.
 */
function arrayBase(layout: HeapLayout, elementSize: number): number {
    if (layout.header < 16) {
        return layout.header + 4;
    }
    return elementSize === 8 ? 24 : 20;
}

const DAMAGED = 'this heap dump is damaged, or not a Java heap dump';
const CUT_OFF = 'this heap dump is cut off: it ends in the middle of the data. Copy it again, or make a new one';

/** Cheap magic-byte check so callers can route a local file without reading it all. */
export async function isHprof(path: string): Promise<boolean> {
    // not a local file (a bytebin code, URL or folder): the normal path handles it
    if (!(await stat(path).catch(() => null))?.isFile()) {
        return false;
    }
    const fh = await open(path, 'r');
    try {
        const buf = Buffer.alloc(13);
        const { bytesRead } = await fh.read(buf, 0, 13, 0);
        return bytesRead === 13 && buf.toString('latin1') === 'JAVA PROFILE ';
    } finally {
        await fh.close();
    }
}

/**
 * A forward-only byte cursor over the file. Reads land in a reusable window that
 * is compacted and refilled on demand; `skip` past the window seeks instead of
 * buffering, so skipping gigabytes of object bytes costs nothing.
 */
class Cursor {
    private buf = Buffer.allocUnsafe(1 << 23); // 8 MiB window
    private start = 0; // file offset of buf[0]
    private len = 0; // valid bytes in buf
    p = 0; // read offset within buf
    private readonly fh: Awaited<ReturnType<typeof open>>;
    readonly size: number;

    constructor(fh: Awaited<ReturnType<typeof open>>, size: number) {
        this.fh = fh;
        this.size = size;
    }

    /** Absolute file offset of the next unread byte. */
    get abs(): number {
        return this.start + this.p;
    }

    get eof(): boolean {
        return this.abs >= this.size;
    }

    /** Guarantee at least `n` contiguous bytes are available at `p`. */
    async need(n: number): Promise<void> {
        if (this.len - this.p >= n) return;
        if (this.p > 0) {
            this.buf.copyWithin(0, this.p, this.len);
            this.len -= this.p;
            this.start += this.p;
            this.p = 0;
        }
        if (n > this.buf.length) {
            const grown = Buffer.allocUnsafe(Math.max(n, this.buf.length * 2));
            this.buf.copy(grown, 0, 0, this.len);
            this.buf = grown;
        }
        while (this.len < n) {
            const { bytesRead } = await this.fh.read(this.buf, this.len, this.buf.length - this.len, this.start + this.len);
            if (bytesRead === 0) {
                throw new Error(CUT_OFF);
            }
            this.len += bytesRead;
        }
    }

    /** Advance by `n` bytes, seeking past the window rather than buffering large skips. */
    skip(n: number): void {
        const target = this.abs + n;
        if (target <= this.start + this.len) {
            this.p = target - this.start;
        } else {
            this.start = target;
            this.len = 0;
            this.p = 0;
        }
    }

    u1(): number {
        return this.buf[this.p++]!;
    }
    u2(): number {
        const v = this.buf.readUInt16BE(this.p);
        this.p += 2;
        return v;
    }
    u4(): number {
        const v = this.buf.readUInt32BE(this.p);
        this.p += 4;
        return v;
    }
    /** A 64-bit id as a bigint (used only as a map key, never arithmetic). */
    id(): bigint {
        const v = this.buf.readBigUInt64BE(this.p);
        this.p += 8;
        return v;
    }
    utf8(n: number): string {
        const v = this.buf.toString('utf8', this.p, this.p + n);
        this.p += n;
        return v;
    }
}

// Top-level record tags we care about; everything else is skipped by length.
const TAG_STRING = 0x01;
const TAG_LOAD_CLASS = 0x02;
const TAG_HEAP_DUMP = 0x0c;
const TAG_HEAP_DUMP_SEGMENT = 0x1c;

// Heap-dump sub-record tags.
const SUB_CLASS_DUMP = 0x20;
const SUB_INSTANCE_DUMP = 0x21;
const SUB_OBJECT_ARRAY = 0x22;
const SUB_PRIMITIVE_ARRAY = 0x23;

/**
 * JVM binary name → source name. Plain names swap `/` for `.`; array descriptors
 * (`[Lcom/foo/Bar;`, `[[I`) become `com.foo.Bar[]` / `int[][]`.
 */
function friendlyName(raw: string): string {
    if (!raw.startsWith('[')) return raw.replace(/\//g, '.');
    let dims = 0;
    while (raw[dims] === '[') dims++;
    const base = raw.slice(dims);
    let name: string;
    if (base.startsWith('L') && base.endsWith(';')) {
        name = base.slice(1, -1).replace(/\//g, '.');
    } else {
        name = { B: 'byte', C: 'char', D: 'double', F: 'float', I: 'int', J: 'long', S: 'short', Z: 'boolean', V: 'void' }[base] ?? base;
    }
    return name + '[]'.repeat(dims);
}

export type Progress = (message: string) => void;

/**
 * Stream a binary heap dump into the flat histogram the heap report consumes.
 * Bounded memory: state is per-class, never per-object.
 */
export async function histogramFromHprof(path: string, onProgress?: Progress): Promise<HprofHistogram> {
    const fh = await open(path, 'r');
    try {
        const { size } = await fh.stat();
        const c = new Cursor(fh, size);

        // Header: "JAVA PROFILE 1.0.x\0", u4 id size, u8 timestamp (ms).
        // the version text with its NUL, the id size and the time
        await c.need(31);
        while (c.u1() !== 0) {
            /* consume the version string up to its NUL */
        }
        const idSize = c.u4();
        if (idSize !== 8 && idSize !== 4) {
            throw new Error(DAMAGED);
        }
        const tsHigh = c.u4();
        const tsLow = c.u4();
        const generatedTime = tsHigh * 2 ** 32 + tsLow;
        const readId = idSize === 8 ? () => c.id() : () => BigInt(c.u4());

        // Symbol table and class metadata. Sized by distinct classes/symbols, not
        // by live objects, so these stay small even for a multi-GB dump.
        const strings = new Map<bigint, string>();
        const classNameId = new Map<bigint, bigint>(); // class object id → name string id
        const classes = new Map<bigint, { parent: bigint; fields: number[] }>();
        const instCount = new Map<bigint, number>(); // class object id → live instance count
        // array sizes are rounded one by one, so both possible reference sizes are added up
        const objArr = new Map<bigint, { count: number; narrow: number; wide: number }>();
        const primArr = new Map<number, { count: number; compressed: number; full: number }>();
        const unsafeStatics = new Map<bigint, Map<bigint, number>>(); // class object id → name string id → value

        const bump = (m: Map<bigint, number>, k: bigint) => m.set(k, (m.get(k) ?? 0) + 1);
        const isUnsafe = (classObjId: bigint): boolean => /^(?:jdk\/internal|sun)\/misc\/Unsafe$/.test(strings.get(classNameId.get(classObjId)!) ?? '');
        /** The value of a static field, read as a number when it is an int or a long. */
        const staticValue = (type: number): number | null => {
            if (type === INT) {
                return c.u4();
            }
            if (type === LONG) {
                return c.u4() * 2 ** 32 + c.u4();
            }
            c.skip(type === OBJECT ? idSize : (TYPE_SIZE[type] ?? 0));
            return null;
        };

        let lastReport = 0;
        while (!c.eof) {
            await c.need(9);
            const tag = c.u1();
            c.u4(); // time delta, unused
            const len = c.u4();
            const bodyEnd = c.abs + len;

            if (tag === TAG_STRING) {
                await c.need(idSize);
                const strId = readId();
                const n = len - idSize;
                await c.need(n);
                strings.set(strId, c.utf8(n));
            } else if (tag === TAG_LOAD_CLASS) {
                await c.need(idSize * 2 + 8);
                c.u4(); // class serial
                const classObjId = readId();
                c.u4(); // stack trace serial
                classNameId.set(classObjId, readId());
            } else if (tag === TAG_HEAP_DUMP || tag === TAG_HEAP_DUMP_SEGMENT) {
                while (c.abs < bodyEnd) {
                    await c.need(1);
                    const sub = c.u1();
                    if (sub === SUB_INSTANCE_DUMP) {
                        await c.need(idSize * 2 + 8);
                        c.skip(idSize + 4); // object id, stack trace serial
                        const classObjId = readId();
                        const nbytes = c.u4();
                        c.skip(nbytes);
                        bump(instCount, classObjId);
                    } else if (sub === SUB_OBJECT_ARRAY) {
                        await c.need(idSize * 2 + 8);
                        c.skip(idSize + 4); // array id, stack trace serial
                        const num = c.u4();
                        const arrClassId = readId();
                        c.skip(num * idSize);
                        const totals = objArr.get(arrClassId) ?? { count: 0, narrow: 0, wide: 0 };
                        totals.count++;
                        totals.narrow += aligned(16 + num * 4);
                        totals.wide += aligned(24 + num * 8);
                        objArr.set(arrClassId, totals);
                    } else if (sub === SUB_PRIMITIVE_ARRAY) {
                        await c.need(idSize + 9);
                        c.skip(idSize + 4); // array id, stack trace serial
                        const num = c.u4();
                        const type = c.u1();
                        const elementSize = TYPE_SIZE[type] ?? 1;
                        c.skip(num * elementSize);
                        const totals = primArr.get(type) ?? { count: 0, compressed: 0, full: 0 };
                        totals.count++;
                        totals.compressed += aligned(16 + num * elementSize);
                        totals.full += aligned((elementSize === 8 ? 24 : 20) + num * elementSize);
                        primArr.set(type, totals);
                    } else if (sub === SUB_CLASS_DUMP) {
                        await c.need(idSize * 7 + 8);
                        const classObjId = readId();
                        c.skip(4); // stack trace serial
                        const parent = readId();
                        c.skip(idSize * 5 + 4); // loader, signers, domain, 2 reserved, instance size
                        // Constant pool, then static fields, then instance fields,
                        // each a counted list whose values we only need to skip.
                        await c.need(2);
                        const cpCount = c.u2();
                        for (let i = 0; i < cpCount; i++) {
                            await c.need(3);
                            c.skip(2); // constant pool index
                            const t = c.u1();
                            c.skip(t === OBJECT ? idSize : (TYPE_SIZE[t] ?? 0));
                        }
                        await c.need(2);
                        const statics = c.u2();
                        const values = isUnsafe(classObjId) ? new Map<bigint, number>() : null;
                        for (let i = 0; i < statics; i++) {
                            await c.need(idSize * 2 + 1);
                            const name = readId();
                            const value = staticValue(c.u1());
                            if (values && value !== null) {
                                values.set(name, value);
                            }
                        }
                        if (values) {
                            unsafeStatics.set(classObjId, values);
                        }
                        await c.need(2);
                        const fields = c.u2();
                        const types: number[] = [];
                        for (let i = 0; i < fields; i++) {
                            await c.need(idSize + 1);
                            c.skip(idSize); // field name string id
                            types.push(c.u1());
                        }
                        classes.set(classObjId, { parent, fields: types });
                    } else {
                        // A GC root. All standard HotSpot roots are a leading id plus
                        // a fixed number of extra ids and plain bytes; skip exactly
                        // that so the sub-record stream stays aligned.
                        const shape = ROOT_SHAPE[sub];
                        if (shape === undefined) {
                            throw new Error(DAMAGED);
                        }
                        c.skip((1 + shape.ids) * idSize + shape.bytes);
                    }
                }
            }

            // the file ended before the record did
            if (bodyEnd > size) {
                throw new Error(CUT_OFF);
            }
            // Resync to the record boundary, covering skipped tags and any slack.
            if (c.abs !== bodyEnd) c.skip(bodyEnd - c.abs);

            if (onProgress && c.abs - lastReport > 256 * 1024 * 1024) {
                lastReport = c.abs;
                onProgress(`  · ${(c.abs / 1e9).toFixed(2)}/${(size / 1e9).toFixed(2)} GB\n`);
            }
        }

        // what the Unsafe of the dumped JVM says about its own layout
        const said = new Map<string, number>();
        for (const values of unsafeStatics.values()) {
            for (const [name, value] of values) {
                said.set(strings.get(name) ?? '', value);
            }
        }
        const reference = said.get('ARRAY_OBJECT_INDEX_SCALE');
        const byteBase = said.get('ARRAY_BYTE_BASE_OFFSET');
        const layout: HeapLayout = idSize === 4
            ? { header: 8, reference: 4, known: true }
            : (reference === 4 || reference === 8) && byteBase !== undefined
                // 12 is where compact object headers put the first element
                ? { header: byteBase === 12 ? 8 : byteBase === 16 ? 12 : 16, reference, known: true }
                : { header: 12, reference: 4, known: false };

        const sizes = new Map<bigint, number>();
        /** The bytes of the fields of a class and of all classes above it. */
        const fieldBytes = (classObjId: bigint): number => {
            let bytes = sizes.get(classObjId);
            if (bytes === undefined) {
                const info = classes.get(classObjId);
                // set first, so that a damaged dump cannot make a circle of superclasses
                sizes.set(classObjId, 0);
                bytes = info ? info.fields.reduce((sum, type) => sum + (type === OBJECT ? layout.reference : (TYPE_SIZE[type] ?? 0)), fieldBytes(info.parent)) : 0;
                sizes.set(classObjId, bytes);
            }
            return bytes;
        };

        const nameOf = (classObjId: bigint): string => {
            const nameId = classNameId.get(classObjId);
            const raw = nameId !== undefined ? strings.get(nameId) : undefined;
            return raw ? friendlyName(raw) : `unknown/0x${classObjId.toString(16)}`;
        };

        const entries: HeapEntry[] = [];
        for (const [classObjId, count] of instCount) {
            entries.push({ instances: count, size: count * aligned(layout.header + fieldBytes(classObjId)), type: nameOf(classObjId) });
        }
        // the sums were made for arrays that start at 16 and at 20 or 24; for the rare other layouts the difference is added
        for (const [arrClassId, { count, narrow, wide }] of objArr) {
            const shift = arrayBase(layout, layout.reference) - (layout.reference === 4 ? 16 : 24);
            entries.push({ instances: count, size: (layout.reference === 4 ? narrow : wide) + count * shift, type: nameOf(arrClassId) });
        }
        for (const [type, { count, compressed, full }] of primArr) {
            const elementSize = TYPE_SIZE[type] ?? 1;
            const shift = layout.header < 16 ? arrayBase(layout, elementSize) - 16 : 0;
            entries.push({ instances: count, size: (layout.header < 16 ? compressed : full) + count * shift, type: `${PRIM_NAME[type] ?? 'prim'}[]` });
        }

        entries.sort((a, b) => (b.size ?? 0) - (a.size ?? 0));
        entries.forEach((e, i) => {
            e.order = i + 1;
        });

        return { metadata: { generated_time: generatedTime }, entries, layout };
    } finally {
        await fh.close();
    }
}

// Standard HotSpot GC-root sub-records, as (extra ids, extra bytes) after the
// leading object id. Total skip is (1 + ids) * idSize + bytes.
const ROOT_SHAPE: Record<number, { ids: number; bytes: number }> = {
    0xff: { ids: 0, bytes: 0 }, // ROOT UNKNOWN
    0x01: { ids: 1, bytes: 0 }, // ROOT JNI GLOBAL: + jni global ref id
    0x02: { ids: 0, bytes: 8 }, // ROOT JNI LOCAL: + u4 thread serial, u4 frame number
    0x03: { ids: 0, bytes: 8 }, // ROOT JAVA FRAME: + u4 thread serial, u4 frame number
    0x04: { ids: 0, bytes: 4 }, // ROOT NATIVE STACK: + u4 thread serial
    0x05: { ids: 0, bytes: 0 }, // ROOT STICKY CLASS
    0x06: { ids: 0, bytes: 4 }, // ROOT THREAD BLOCK: + u4 thread serial
    0x07: { ids: 0, bytes: 0 }, // ROOT MONITOR USED
    0x08: { ids: 0, bytes: 8 }, // ROOT THREAD OBJECT: + u4 thread serial, u4 stack trace serial
};

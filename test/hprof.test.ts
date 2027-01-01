/**
 * Reading heap dumps: the sizes worked out for a small made-up dump, and a dump that
 * is cut off.
 *
 * @author Braydon (Rainnny)
 */
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { after, before } from 'node:test';
import { histogramFromHprof } from '../src/hprof/hprof.ts';

const OBJECT = 2;
const BYTE = 8;
const INT = 10;
const LONG = 11;

const u1 = (value: number): Buffer => Buffer.from([value]);
const u2 = (value: number): Buffer => Buffer.from([value >> 8, value & 255]);
const u4 = (value: number): Buffer => {
    const buffer = Buffer.alloc(4);
    buffer.writeUInt32BE(value);
    return buffer;
};
const id = (value: number): Buffer => Buffer.concat([u4(0), u4(value)]);
const record = (tag: number, ...parts: Buffer[]): Buffer => {
    const body = Buffer.concat(parts);
    return Buffer.concat([u1(tag), u4(0), u4(body.length), body]);
};

interface MadeClass {
    id: number;
    name: string;
    parent?: number;
    statics?: Array<[string, number]>;
    fields?: number[];
}

/** A dump of a JVM with the given reference size, with the Unsafe that says so. */
function dump(reference: number): Buffer {
    const names: string[] = [];
    const nameId = (name: string): number => 1000 + (names.includes(name) ? names.indexOf(name) : names.push(name) - 1);
    const classes: MadeClass[] = [
        { id: 1, name: 'jdk/internal/misc/Unsafe', statics: [['ARRAY_OBJECT_INDEX_SCALE', reference], ['ARRAY_BYTE_BASE_OFFSET', 16]] },
        { id: 2, name: 'com/example/Empty' },
        { id: 3, name: 'com/example/Base', fields: [LONG, BYTE] },
        { id: 4, name: 'com/example/Child', parent: 3, fields: [INT, OBJECT, OBJECT] },
        { id: 5, name: '[Ljava/lang/Object;' },
    ];
    const loads = classes.map((one) => record(0x02, u4(one.id), id(one.id), u4(0), id(nameId(one.name))));
    const dumps = classes.map((one) => Buffer.concat([
        u1(0x20), id(one.id), u4(0), id(one.parent ?? 0), id(0), id(0), id(0), id(0), id(0), u4(0), u2(0),
        u2(one.statics?.length ?? 0), ...(one.statics ?? []).flatMap(([name, value]) => [id(nameId(name)), u1(INT), u4(value)]),
        u2(one.fields?.length ?? 0), ...(one.fields ?? []).flatMap((type) => [id(nameId('field')), u1(type)]),
    ]));
    const instance = (object: number, type: number): Buffer => Buffer.concat([u1(0x21), id(object), u4(0), id(type), u4(0)]);
    const body = record(0x1c, ...dumps, instance(10, 2), instance(11, 2), instance(12, 3), instance(13, 4),
        Buffer.concat([u1(0x22), id(20), u4(0), u4(3), id(5), id(0), id(0), id(0)]),
        Buffer.concat([u1(0x23), id(21), u4(0), u4(5), u1(BYTE), Buffer.alloc(5)]));
    const strings = names.map((name, i) => record(0x01, id(1000 + i), Buffer.from(name)));
    return Buffer.concat([Buffer.from('JAVA PROFILE 1.0.2\0'), u4(8), u4(0), u4(0), ...strings, ...loads, body]);
}

let folder: string;
before(async () => {
    folder = await mkdtemp(join(tmpdir(), 'tickdoctor-hprof-'));
});
after(() => rm(folder, { recursive: true, force: true }));

async function sizes(content: Buffer): Promise<Record<string, number>> {
    const path = join(folder, 'dump.hprof');
    await writeFile(path, content);
    const { entries } = await histogramFromHprof(path);
    return Object.fromEntries(entries!.map(({ type, size }) => [type, size!]));
}

test('sizes come from the field types, the superclasses and the layout of the JVM', async () => {
    assert.deepEqual(await sizes(dump(4)), {
        // 12 byte header, rounded up to 8
        'com.example.Empty': 2 * 16,
        'com.example.Base': 24,
        // 9 bytes of Base, then an int and two references
        'com.example.Child': 40,
        'java.lang.Object[]': 32,
        'byte[]': 24,
    });
    const wide = await sizes(dump(8));
    assert.equal(wide['com.example.Child'], 48);
    assert.equal(wide['java.lang.Object[]'], 40);
});

test('a dump that is cut off is said to be so in plain words', async () => {
    const whole = dump(4);
    for (const length of [20, 60, whole.length - 3]) {
        await assert.rejects(sizes(whole.subarray(0, length)), /cut off/, String(length));
    }
});

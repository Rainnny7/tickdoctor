/**
 * Recognising and decoding report files.
 *
 * @author Braydon (Rainnny)
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { decode } from '../src/core/format/decode.ts';
import { SCHEMA } from '../src/core/format/schema.ts';
import { samplerFixture } from './support/profiles.ts';
import { encode, treesOf } from './support/raw.ts';
import { loadProtos } from './support/schema.ts';

const UNREADABLE = /damaged, truncated or not a spark report/;

test('decodes without a content-type hint', async () => {
    const buf = await samplerFixture();
    const decoded = decode(buf, null);
    assert.equal(decoded.type, 'sampler', 'sniffed sampler data with no content-type');
});

test('keeps LOCK mode and names enum values it does not know', () => {
    const thread = { name: 'Server thread', times: [1] };
    const lock = decode(encode('spark.SamplerData', { metadata: { sampler_mode: 'LOCK' }, threads: [thread] }), null);
    assert.equal(lock.type === 'sampler' && lock.data.metadata?.sampler_mode, 'LOCK');

    const newer = encode('spark.SamplerData', {
        metadata: { sampler_mode: 9, sampler_engine: 9, platform_metadata: { type: 9 } },
        threads: [thread],
    });
    const decoded = decode(newer, 'sampler');
    assert.equal(decoded.type, 'sampler');
    assert.equal(decoded.data.metadata?.sampler_mode, 'UNKNOWN');
    assert.equal((decoded.data.metadata as { sampler_engine?: string }).sampler_engine, 'UNKNOWN');
    assert.equal(decoded.data.metadata?.platform_metadata?.type, 'UNKNOWN');
});

test('tells the old numeric spark version from the new version string', () => {
    // field 7 was called spark_version and held a number; it still decodes, under its new name
    const buf = encode('spark.SamplerData', {
        metadata: { platform_metadata: { spark_data_version: 3 } },
        threads: [{ name: 'Server thread', times: [1] }],
    });
    const decoded = decode(buf, null);
    assert.equal(decoded.data.metadata?.platform_metadata?.spark_data_version, 3);
    assert.equal(decoded.data.metadata?.platform_metadata?.spark_version, '');
});

test('recognises a health report without a content type, with or without windows', () => {
    const metadata = { generated_time: 1_700_000_000_000, platform_metadata: { name: 'Paper' } };
    const withWindows = encode('spark.HealthData', {
        metadata,
        time_window_statistics: { 28_000_000: { ticks: 1200, tps: 20 } },
    });
    for (const [bytes, type] of [[withWindows, null], [encode('spark.HealthData', { metadata }), null], [withWindows, 'health']] as const) {
        const decoded = decode(bytes, type);
        assert.equal(decoded.type, 'health');
        assert.equal(decoded.data.metadata?.platform_metadata?.name, 'Paper');
    }
    const decoded = decode(withWindows, null);
    assert.ok(decoded.type === 'health');
    assert.equal(decoded.data.time_window_statistics?.[28_000_000]?.tps, 20);
});

test('damaged, truncated and random input all fail with the one message', async () => {
    const good = await samplerFixture();
    const inputs: Uint8Array[] = [Buffer.alloc(0), Buffer.from('<html>not found</html>'), Buffer.alloc(4096, 0xff), Buffer.alloc(4096)];
    // a cheap repeatable generator, so a failure here reproduces
    let seed = 7;
    for (let i = 0; i < 20; i++) {
        const noise = Buffer.alloc(512);
        for (let j = 0; j < noise.length; j++) {
            seed = (seed * 48271) % 2147483647;
            noise[j] = seed >> 8;
        }
        inputs.push(noise);
    }
    // the first field is the metadata, so every cut here lands inside a field
    inputs.push(good.subarray(0, 5), good.subarray(0, 40));
    for (const input of inputs) {
        assert.throws(() => decode(input, null), UNREADABLE);
        assert.throws(() => decode(input, 'sampler'), UNREADABLE);
    }
    assert.throws(() => decode(good.subarray(0, good.length - 3), null), UNREADABLE);
});

test('the checked-in schema is what the .proto files say', async () => {
    assert.deepEqual(SCHEMA, (await loadProtos()).toJSON(), 'run `npm run schema` after changing proto/');
});

test('threads are read from the wire as spark writes them', () => {
    const [tree] = treesOf([{
        name: 'Server thrëad',
        // extra values have no window, missing ones count as 0
        times: [10, 20, 99],
        children_refs: [2, 0],
        children: [
            { class_name: 'a.Leaf', method_name: 'run', line_number: 7, times: [1] },
            { class_name: 'a.Leaf', method_name: 'run', line_number: -1, times: [3, 4, 99] },
            { class_name: 'a.Top$$Lambda/0x1f', method_name: 'go', times: [9, 3], children_refs: [1, 70] },
            { class_name: 'a.Top$$Lambda/0x2f', method_name: 'go', times: [5, 5] },
        ],
    }], [1, 2]);
    assert.equal(tree!.name, 'Server thrëad');
    assert.deepEqual([...tree!.totalByWindow], [10, 20]);
    assert.deepEqual([...tree!.parent], [-1, 2, -1, -1]);
    assert.deepEqual([...tree!.order], [2, 1, 0], 'a node nothing refers to is not part of the tree');
    assert.deepEqual([...tree!.line], [7, -1, 0, 0]);
    assert.deepEqual([...tree!.self], [1, 0, 3, 4, 6, 0, 5, 5], 'spark\'s rounding never makes time negative');
    assert.deepEqual([...tree!.selfTotal], [1, 7, 6, 10]);
    assert.deepEqual(tree!.names, { classNames: ['a.Leaf', 'a.Top$$Lambda'], methodNames: ['run', 'go'] });
    assert.deepEqual([...tree!.frame], [0, 0, 1, 1]);
});

test('a thread without its own times gets those of its outermost frames', () => {
    const [tree] = treesOf([{ children_refs: [0, 1], children: [{ times: [3], children_refs: [2] }, { times: [4] }, { times: [2] }] }]);
    assert.deepEqual([...tree!.totalByWindow], [7]);
});

test('nodes that form no tree are damage, not an endless walk', () => {
    const rejected = (children: object[], children_refs: number[]) =>
        assert.throws(() => decode(encode('spark.SamplerData', { time_windows: [1], threads: [{ name: 'a', children, children_refs }] }), null), UNREADABLE);
    rejected([{ children_refs: [1] }, { children_refs: [0] }], []);
    rejected([{ children_refs: [0] }], [0]);
    rejected([{ children_refs: [1] }, {}], [0, 1]);
});

test('a few bytes cannot ask for gigabytes', () => {
    // 20,000 windows and 20,000 empty nodes would be 3 GB of times
    const greedy = encode('spark.SamplerData', {
        time_windows: new Array(20_000).fill(1),
        threads: [{ name: 'a', children: new Array(20_000).fill({}) }],
    });
    const before = process.memoryUsage().arrayBuffers;
    assert.throws(() => decode(greedy, null), UNREADABLE);
    assert.ok(process.memoryUsage().arrayBuffers - before < 50e6);
});

test('a report cut or changed anywhere still decodes or fails with the one message', async () => {
    const good = await samplerFixture();
    const attempt = (bytes: Uint8Array) => {
        try {
            decode(bytes, null);
        } catch (error) {
            assert.match((error as Error).message, UNREADABLE);
        }
    };
    for (let i = 0; i < good.length; i++) {
        attempt(good.subarray(0, i));
        for (const value of [0x00, 0x7f, 0xff]) {
            const changed = Uint8Array.from(good);
            changed[i] = value;
            attempt(changed);
        }
    }
});

test('a report with more minutes than anyone records is refused by name', () => {
    const minutes = (count: number): Uint8Array => encode('spark.SamplerData', {
        time_windows: Array.from({ length: count }, (_, i) => i + 1),
        threads: [{ name: 'a', times: [1] }],
    });
    assert.throws(() => decode(minutes(10_001), null), /holds 10001 minutes/);
    assert.equal(decode(minutes(10_000), null).type, 'sampler');
});

test('a profile from before spark kept times per minute is refused, not read as empty', () => {
    // ThreadNode { name = "a", time (field 2, a double) = 5 }
    const thread = [0x0a, 0x01, 0x61, 0x11, 0, 0, 0, 0, 0, 0, 0x14, 0x40];
    const old = Uint8Array.from([0x12, thread.length, ...thread]);
    assert.throws(() => decode(old, null), /too old to read/);
});

test('more threads, frames in one stack or entries than any real report holds are refused by name', () => {
    const profile = (threads: object[]): Uint8Array => encode('spark.SamplerData', { time_windows: [1], threads });
    assert.throws(() => decode(profile(new Array(20_001).fill({ name: 'a' })), null), /holds 20001 threads/);
    assert.equal(decode(profile(new Array(20_000).fill({ name: 'a' })), null).type, 'sampler');

    const chain = (depth: number) => profile([{
        name: 'a',
        children_refs: [0],
        children: Array.from({ length: depth }, (_, i) => ({ times: [1], children_refs: i + 1 < depth ? [i + 1] : [] })),
    }]);
    assert.throws(() => decode(chain(4097), null), /more than 4096 frames deep/);
    assert.equal(decode(chain(4096), null).type, 'sampler');

    // field 2 holding an empty heap entry, over and over
    const entries = new Uint8Array(2 * 500_001);
    for (let i = 0; i < entries.length; i += 2) {
        entries[i] = 0x12;
    }
    assert.throws(() => decode(entries, 'heap'), /more than 500000 entries/);
});

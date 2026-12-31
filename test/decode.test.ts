/**
 * Recognising and decoding report files.
 *
 * @author Braydon (Rainnny)
 */
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { dirname, isAbsolute, join } from 'node:path';
import test from 'node:test';
import protobuf from 'protobufjs';
import { decode } from '../src/core/format/decode.ts';
import { samplerFixture } from './support/profiles.ts';

const PROTO_DIR = join(dirname(fileURLToPath(import.meta.url)), '..', 'proto');

/** A made-up report of the named message type, as bytes. */
async function encode(message: string, payload: Record<string, unknown>): Promise<Buffer> {
    const root = new protobuf.Root();
    root.resolvePath = (_origin, target) => (isAbsolute(target) ? target : join(PROTO_DIR, target));
    await root.load(
        [join(PROTO_DIR, 'spark', 'spark_sampler.proto'), join(PROTO_DIR, 'spark', 'spark_heap.proto')],
        { keepCase: true },
    );
    const type = root.lookupType(message);
    return Buffer.from(type.encode(type.fromObject(payload)).finish());
}

const UNREADABLE = /damaged, truncated or not a spark report/;
const HEALTH = /health reports are not supported yet/;

test('decodes without a content-type hint', async () => {
    const buf = await samplerFixture();
    const decoded = await decode(buf, null);
    assert.equal(decoded.type, 'sampler', 'sniffed sampler data with no content-type');
});

test('keeps LOCK mode and names enum values it does not know', async () => {
    const thread = { name: 'Server thread', times: [1] };
    const lock = await decode(await encode('spark.SamplerData', { metadata: { sampler_mode: 'LOCK' }, threads: [thread] }), null);
    assert.equal(lock.type === 'sampler' && lock.data.metadata?.sampler_mode, 'LOCK');

    const newer = await encode('spark.SamplerData', {
        metadata: { sampler_mode: 9, sampler_engine: 9, platform_metadata: { type: 9 } },
        threads: [thread],
    });
    const decoded = await decode(newer, 'sampler');
    assert.equal(decoded.type, 'sampler');
    assert.equal(decoded.data.metadata?.sampler_mode, 'UNKNOWN');
    assert.equal((decoded.data.metadata as { sampler_engine?: string }).sampler_engine, 'UNKNOWN');
    assert.equal(decoded.data.metadata?.platform_metadata?.type, 'UNKNOWN');
});

test('tells the old numeric spark version from the new version string', async () => {
    // field 7 was called spark_version and held a number; it still decodes, under its new name
    const buf = await encode('spark.SamplerData', {
        metadata: { platform_metadata: { spark_data_version: 3 } },
        threads: [{ name: 'Server thread', times: [1] }],
    });
    const decoded = await decode(buf, null);
    assert.equal(decoded.data.metadata?.platform_metadata?.spark_data_version, 3);
    assert.equal(decoded.data.metadata?.platform_metadata?.spark_version, '');
});

test('names a health report without a content type, with or without windows', async () => {
    const metadata = { generated_time: 1_700_000_000_000, platform_metadata: { name: 'Paper' } };
    const withWindows = await encode('spark.HealthData', {
        metadata,
        time_window_statistics: { 28_000_000: { ticks: 1200, tps: 20 } },
    });
    await assert.rejects(decode(withWindows, null), HEALTH);
    await assert.rejects(decode(await encode('spark.HealthData', { metadata }), null), HEALTH);
    await assert.rejects(decode(withWindows, 'health'), HEALTH);
});

test('damaged, truncated and random input all fail with the one message', async () => {
    const good = await samplerFixture();
    const inputs: Buffer[] = [Buffer.alloc(0), Buffer.from('<html>not found</html>'), Buffer.alloc(4096, 0xff), Buffer.alloc(4096)];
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
        await assert.rejects(decode(input, null), UNREADABLE);
        await assert.rejects(decode(input, 'sampler'), UNREADABLE);
    }
    await assert.rejects(decode(good.subarray(0, good.length - 3), null), UNREADABLE);
});

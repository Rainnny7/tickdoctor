/**
 * Recognising and decoding report files.
 *
 * @author Braydon (Rainnny)
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { decode } from '../src/decode.ts';
import { sampler, samplerFixture } from './support/profiles.ts';

test('decodes without a content-type hint', async () => {
    const buf = await samplerFixture();
    const decoded = await decode(buf, null);
    assert.equal(decoded.type, 'sampler', 'sniffed sampler data with no content-type');
});

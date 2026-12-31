/**
 * Shared test inputs: the made-up reports from fixture.ts and a config that points
 * at the sample project, so the tests need nothing from the machine they run on.
 *
 * @author Braydon (Rainnny)
 */
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { decode } from '../../src/core/format/decode.ts';
import { buildModel } from '../../src/core/tree/tree.ts';
import type { Config, Model } from '../../src/core/format/types.ts';

const HERE = dirname(fileURLToPath(import.meta.url));

/** The made-up profile, as the bytes spark would upload. */
export function samplerFixture(): Promise<Buffer> {
    return readFile(join(HERE, 'fixture.sparkprofile'));
}

/** The made-up heap summary, as the bytes spark would upload. */
export function heapFixture(): Promise<Buffer> {
    return readFile(join(HERE, 'fixture.sparkheap'));
}

/** The made-up profile, decoded and rebuilt into a call tree. */
export async function sampler(): Promise<Model> {
    const decoded = await decode(await samplerFixture(), 'sampler');
    assert.equal(decoded.type, 'sampler');
    return buildModel(decoded.data);
}

/** Claims the sample project as the user's own code. */
export function projectConfig(): Config {
    return {
        rulePacks: 'auto',
        codebases: [
            {
                name: 'example',
                path: join(HERE, '..', 'project'),
                sourceRoots: ['.'],
                packages: ['com.example.'],
                extensions: ['.groovy'],
            },
        ],
    };
}

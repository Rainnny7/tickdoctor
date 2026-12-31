#!/usr/bin/env node
/**
 * Writes src/core/format/schema.ts from the .proto files, which stay the source
 * of truth. Run `npm run schema` after changing them; a test fails until then.
 *
 * @author Braydon (Rainnny)
 */
import { writeFile } from 'node:fs/promises';
import { dirname, isAbsolute, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import protobuf from 'protobufjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const PROTO_DIR = join(ROOT, 'proto');

/** Reads the .proto files, keeping their field names. */
export async function loadProtos(): Promise<protobuf.Root> {
    const root = new protobuf.Root();
    // resolves `import "spark/spark.proto"` against our folder. protobufjs runs
    // this for the entry files too, which already carry an absolute path
    root.resolvePath = (_origin, target) => (isAbsolute(target) ? target : join(PROTO_DIR, target));
    return root.load(['spark_sampler.proto', 'spark_heap.proto'].map((file) => join(PROTO_DIR, 'spark', file)), { keepCase: true });
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
    const schema = JSON.stringify((await loadProtos()).toJSON(), null, 4);
    await writeFile(join(ROOT, 'src', 'core', 'format', 'schema.ts'), `/**
 * spark's messages, generated from proto/ by \`npm run schema\`. Do not edit.
 *
 * @author Braydon (Rainnny)
 */
export const SCHEMA = ${schema};
`);
}

/**
 * Puts the files the program reads from its own folder into a bundle, in place of
 * src/files/shipped.ts.
 *
 * @author Braydon (Rainnny)
 */
import { readFileSync } from 'node:fs';
import { readdir } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import type { Plugin } from 'esbuild';
import { analysisState, HASH_LENGTH } from '../src/files/shipped.ts';

/** The root of the project. */
export const ROOT = fileURLToPath(new URL('..', import.meta.url));

const read = (path: string): string => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8').replaceAll('\r\n', '\n');

/** The version of the package. */
export const packageVersion = (): string => (JSON.parse(read('package.json')) as { version: string }).version;

/** The esbuild plugin. `extra` names files needed on top of the rules. */
export function shippedFiles(extra: string[] = []): Plugin {
    return {
        name: 'shipped-files',
        setup(build) {
            build.onLoad({ filter: /[\\/]src[\\/]files[\\/]shipped\.ts$/ }, async () => {
                const rules = (await readdir(new URL('../rules', import.meta.url))).filter((name) => name.endsWith('.yaml')).sort();
                const contents: Record<string, string> = Object.fromEntries([...rules.map((name) => `rules/${name}`), ...extra].map((path) => [path, read(path)]));
                if (contents['package.json']) {
                    contents['package.json'] = JSON.stringify({ version: packageVersion() });
                }
                return {
                    loader: 'js',
                    contents: `const FILES = ${JSON.stringify(contents)};
export const HASH_LENGTH = ${HASH_LENGTH};
export const readShipped = (path) => {
    if (!Object.hasOwn(FILES, path)) throw new Error('not in this build: ' + path);
    return FILES[path];
};
export const analysisState = async () => ${JSON.stringify(await analysisState())};
`,
                };
            });
        },
    };
}

#!/usr/bin/env node
/**
 * Writes dist/web/: the web page as static files, for any host and any folder of it.
 *
 * @author Braydon (Rainnny)
 */
import { createHash } from 'node:crypto';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { join, sep } from 'node:path';
import { build, type BuildOptions, type Plugin } from 'esbuild';
import protobuf from 'protobufjs/light.js';
import { SCHEMA } from '../src/core/format/schema.ts';
import { exampleFile } from '../test/support/example.ts';
import { bundledLicences, ownLicence } from './licences.ts';
import { packageVersion, ROOT, shippedFiles } from './shipped.ts';

const OUTPUT = join(ROOT, 'dist', 'web');
/** Browsers from mid-2023. The page says so to older ones. */
const TARGET = ['chrome111', 'firefox114', 'safari16.4'];

/** FNV-1a. It only has to tell the few hundred functions of one build apart, and the build checks that it does. */
function hashOf(text: string): number {
    let hash = 0x811c9dc5;
    for (let i = 0; i < text.length; i++) {
        hash = Math.imul(hash ^ text.charCodeAt(i), 0x01000193) >>> 0;
    }
    return hash;
}

type Codegen = (...parts: unknown[]) => unknown;

/** Every function protobufjs writes while it reads a report, as [text, names of what it uses]. */
function generatedFunctions(): Map<string, string[]> {
    const found = new Map<string, string[]>();
    const util = protobuf.util as unknown as { codegen: (params: string[], name?: string) => Codegen };
    const original = util.codegen;
    util.codegen = (params, name) => {
        const inner = original(params, name);
        const recorder: Codegen = (...parts) => {
            if (typeof parts[0] === 'string') {
                inner(...parts);
                return recorder;
            }
            found.set(String(inner), Object.keys(parts[0] ?? {}));
            return inner(...parts);
        };
        recorder.toString = () => String(inner);
        return recorder;
    };
    try {
        const visit = (parent: protobuf.NamespaceBase): void => {
            for (const nested of parent.nestedArray) {
                if (nested instanceof protobuf.Type) {
                    void nested.ctor;
                    nested.setup();
                }
                if (nested instanceof protobuf.Namespace) {
                    visit(nested);
                }
            }
        };
        visit(protobuf.Root.fromJSON(SCHEMA).resolveAll());
    } finally {
        util.codegen = original;
    }
    return found;
}

/**
 * Puts the functions protobufjs would write while it runs into the bundle, so that
 * the page can forbid `eval`. Those for writing reports are left out.
 */
function precompiled(): Plugin {
    return {
        name: 'precompiled-protobuf',
        setup(builder) {
            builder.onLoad({ filter: /[\\/]@protobufjs[\\/]codegen[\\/]index\.js$/ }, async ({ path }) => {
                const functions = [...generatedFunctions()].filter(([text]) => !/^function \w*\$(encode|verify|fromObject)\(/.test(text));
                if (new Set(functions.map(([text]) => hashOf(text))).size !== functions.length) {
                    throw new Error('two functions of protobufjs share a hash');
                }
                const original = await readFile(path, 'utf8');
                const start = original.indexOf('            source = "return " + source;');
                const end = original.indexOf('        // otherwise append to body');
                if (start < 0 || end < 0) {
                    throw new Error('@protobufjs/codegen changed, so build/web.ts has to follow');
                }
                return {
                    loader: 'js',
                    contents: `${original.slice(0, start)}
            var make = COMPILED[hashOf(source)];
            return make ? make(formatStringOrScope || {}) : function() { throw Error("not in this build: " + functionName); };
        }
${original.slice(end)}
${hashOf.toString()}
var COMPILED = {
${functions.map(([text, scope]) => `${hashOf(text)}: function(scope) { ${scope.map((name) => `var ${name} = scope[${JSON.stringify(name)}];`).join(' ')} return ${text}; }`).join(',\n')}
};
`,
                };
            });
        },
    };
}

/** Puts the bundled worker into the page. */
const workerCode = (code: string): Plugin => ({
    name: 'worker-code',
    setup(builder) {
        builder.onLoad({ filter: /[\\/]web[\\/]worker[\\/]code\.ts$/ }, () => ({ loader: 'js', contents: `export const WORKER_CODE = ${JSON.stringify(code)};` }));
    },
});

async function bundle(entry: string, plugins: Plugin[] = []): Promise<{ text: string; metafile: NonNullable<Awaited<ReturnType<typeof build>>['metafile']> }> {
    const options = {
        absWorkingDir: ROOT, entryPoints: [entry], outfile: `${entry}.js`,
        bundle: true, write: false, metafile: true, minify: true, charset: 'utf8', legalComments: 'none',
        platform: 'browser', target: TARGET, plugins,
        // `long` tries it and does without, but the policy of the page forbids it and Firefox says so in the console
        define: { WebAssembly: 'undefined' },
        format: 'iife',
    } satisfies BuildOptions;
    const { outputFiles, metafile } = await build(options);
    return { text: outputFiles[0]!.text, metafile };
}

/** The code that judges reports in the page. */
export const buildWorker = (): ReturnType<typeof bundle> => bundle('web/worker/worker.ts', [shippedFiles(['docs/result.schema.json']), precompiled()]);

/** All files of the page, by name. */
export type PageFiles = Record<'index.html' | 'style.css' | 'page.js' | 'theme.js' | 'favicon.svg' | 'licences.txt', string>
    & Record<'preview.png' | 'example.sparkprofile', Uint8Array>;

/** Builds the page. */
export async function buildPage(): Promise<PageFiles> {
    const source = async (name: string): Promise<string> => (await readFile(join(ROOT, 'web', name), 'utf8')).replaceAll('\r\n', '\n');
    const worker = await buildWorker();
    const [page, theme, style, html, favicon] = await Promise.all([
        bundle('web/main.ts', [workerCode(worker.text)]),
        bundle('web/theme.ts'),
        source('style.css'),
        source('index.html'),
        source('favicon.svg'),
    ]);
    const licences = await bundledLicences({ inputs: {}, outputs: { ...worker.metafile.outputs, ...page.metafile.outputs } });
    // a browser may keep an old file for a while, and a mix of two versions would not work
    const stamp = (text: string): string => createHash('sha256').update(text).digest('hex').slice(0, 10);
    const filled = html
        .replaceAll('{{version}}', packageVersion())
        .replace('page.js', `page.js?v=${stamp(page.text)}`)
        .replace('theme.js', `theme.js?v=${stamp(theme.text)}`)
        .replace('style.css', `style.css?v=${stamp(style)}`);
    return {
        'index.html': filled,
        'style.css': style,
        'page.js': page.text,
        'theme.js': theme.text,
        'favicon.svg': favicon,
        'preview.png': await readFile(join(ROOT, 'web', 'preview.png')),
        'example.sparkprofile': exampleFile(),
        'licences.txt': `TickDoctor ${packageVersion()} is GPL-3.0-or-later. Its source: https://github.com/Rainnny7/tickdoctor\n\n${await ownLicence()}\n\nPackages inside this page\n\n${licences}\n`,
    };
}

if (process.argv[1]?.endsWith(`build${sep}web.ts`)) {
    const files = await buildPage();
    await rm(OUTPUT, { recursive: true, force: true });
    await mkdir(OUTPUT, { recursive: true });
    for (const [name, content] of Object.entries(files)) {
        await writeFile(join(OUTPUT, name), content);
        process.stdout.write(`dist/web/${name} · ${Math.ceil(Buffer.byteLength(content) / 1024)} KB\n`);
    }
}

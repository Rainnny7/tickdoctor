/**
 * Reads YAML that may come from a stranger.
 *
 * Only the plain part of YAML is allowed: maps, lists, text, numbers and
 * booleans. Aliases and tags are refused because a few lines of them can expand
 * to gigabytes, and control characters because the text ends up in a terminal.
 * Size, depth and forbidden parts are checked on the raw text, because the
 * parser itself is recursive and slow on text made to hurt it.
 *
 * @author Braydon (Rainnny)
 */
import { CST, isMap, isScalar, isSeq, Lexer, LineCounter, parseDocument, Parser, type Node } from 'yaml';

/** A problem in a file of rules or settings. The message is safe to print. */
export class RuleFileError extends Error {
    override name = 'RuleFileError';
}

/** The plain values a file can hold. Maps are real maps, so no key can reach a prototype. */
export type Value = string | number | boolean | null | Value[] | Map<string, Value>;

/** The largest file that is read, in characters. */
export const MAX_FILE_LENGTH = 256 * 1024;
const MAX_LINES = 10_000;
const MAX_DEPTH = 16;
const MAX_VALUES = 60_000;
const MAX_LINE_LENGTH = 2_000;

/**
 * Characters that can move the cursor, recolour a terminal, or reorder or hide
 * text: C0 and C1 controls except tab and newlines, bidirectional controls, and
 * the characters that take no space.
 */
const UNSAFE = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f\u00ad\u061c\u200b-\u200f\u2028-\u202e\u2060-\u206f\ufeff\ufff9-\ufffb]/;

type Fail = (message: string, line?: number) => never;

/** Text from a file made fit for an error message: one short line without control characters. */
export function printable(text: string, limit = 60): string {
    const start = text.slice(0, limit * 2).replace(new RegExp(UNSAFE.source, 'g'), '?').replace(/\s+/g, ' ').trim();
    return start.length > limit || text.length > limit * 2 ? `${start.slice(0, limit)}...` : start;
}

/** Whether text could disturb a terminal or hide what it says. */
export function isUnsafe(text: string): boolean {
    return UNSAFE.test(text);
}

/** Reads a file as plain values. `file` is only used to name it in errors. */
export function readYaml(text: string, file: string): Value {
    const fail: Fail = (message, line) => {
        throw new RuleFileError(`${printable(file, 200)}${line ? `, line ${line}` : ''}: ${message}`);
    };

    if (text.length > MAX_FILE_LENGTH) {
        fail(`the file is too large (limit ${MAX_FILE_LENGTH / 1024} KB)`);
    }
    const content = text.startsWith('\ufeff') ? text.slice(1) : text;

    const lines = new LineCounter();
    try {
        checkText(content, fail);
        // key uniqueness is checked below: the parser compares every pair of keys
        const document = parseDocument(content, { lineCounter: lines, uniqueKeys: false, prettyErrors: false, schema: 'core', merge: false, logLevel: 'silent' });
        const [problem] = document.errors;
        if (problem) {
            fail(`not valid YAML: ${printable(problem.message, 120)}`, lines.linePos(problem.pos[0]).line);
        }
        let values = 0;
        const convert = (node: Node | null, depth: number): Value => {
            const line = node?.range ? lines.linePos(node.range[0]).line : undefined;
            if (++values > MAX_VALUES) {
                fail('the file holds too many values', line);
            }
            if (depth > MAX_DEPTH) {
                fail(`nested deeper than ${MAX_DEPTH} levels`, line);
            }
            if (node === null) {
                return null;
            }
            if (isScalar(node)) {
                return scalar(node.value, line);
            }
            if (isSeq(node)) {
                return node.items.map((item) => convert(item as Node | null, depth + 1));
            }
            if (isMap(node)) {
                const map = new Map<string, Value>();
                for (const { key, value } of node.items) {
                    const name = isScalar(key) ? String(key.value) : fail('the name of a field must be text', line);
                    if (isUnsafe(name)) {
                        fail('the name of a field holds a control character', line);
                    }
                    if (map.has(name)) {
                        fail(`"${printable(name)}" is there twice`, isScalar(key) && key.range ? lines.linePos(key.range[0]).line : line);
                    }
                    map.set(name, convert(value as Node | null, depth + 1));
                }
                return map;
            }
            return fail('unexpected content', line);
        };
        const scalar = (value: unknown, line: number | undefined): Value => {
            if (typeof value === 'string') {
                if (isUnsafe(value)) {
                    fail('text holds a control character, which could change what a terminal shows', line);
                }
                return value;
            }
            if (value === null || typeof value === 'number' || typeof value === 'boolean') {
                return value;
            }
            return fail('only text, numbers and true or false are allowed', line);
        };
        return convert(document.contents as Node | null, 0);
    } catch (error) {
        if (error instanceof RangeError) {
            return fail('nested too deeply');
        }
        throw error;
    }
}

/** Refuses text the parser would spend long on, and the parts of YAML that are not allowed. */
function checkText(content: string, fail: Fail): void {
    const lines = content.split('\n');
    if (lines.length > MAX_LINES) {
        fail(`the file has more than ${MAX_LINES} lines`);
    }
    lines.forEach((line, i) => {
        if (line.length > MAX_LINE_LENGTH) {
            fail(`the line is longer than ${MAX_LINE_LENGTH} characters`, i + 1);
        }
        if (isUnsafe(line)) {
            fail('the file holds a control character, which could change what a terminal shows', i + 1);
        }
        // nesting without brackets: `- - - -`, `? ? ? ?` or ever deeper indentation
        const start = /^(?:[ \t]|[-?:](?=[ \t]))*/.exec(line)![0];
        if (start.length > MAX_DEPTH * 8 || start.replace(/[ \t]/g, '').length > MAX_DEPTH) {
            fail(`nested deeper than ${MAX_DEPTH} levels`, i + 1);
        }
    });

    let line = 1;
    let depth = 0;
    let documents = 0;
    for (const token of new Lexer().lex(content)) {
        switch (CST.tokenType(token)) {
            case 'flow-map-start':
            case 'flow-seq-start':
                if (++depth > MAX_DEPTH) {
                    fail(`nested deeper than ${MAX_DEPTH} levels`, line);
                }
                break;
            case 'flow-map-end':
            case 'flow-seq-end':
                depth--;
                break;
            case 'anchor':
            case 'alias':
                fail('anchors (&) and aliases (*) are not allowed. Put text that starts with one in quotes', line);
                break;
            case 'tag':
                fail('tags (!) are not allowed. Put text that starts with one in quotes', line);
                break;
            case 'doc-mode':
                if (++documents > 1) {
                    fail('must be a single document', line);
                }
                break;
        }
        for (let at = token.indexOf('\n'); at >= 0; at = token.indexOf('\n', at + 1)) {
            line++;
        }
    }

    // stops at the first mistake, where the full parser would collect every one
    const counter = new LineCounter();
    for (const token of new Parser(counter.addNewLine).parse(content)) {
        if (token.type === 'error') {
            fail(`not valid YAML: ${printable(token.message, 120)}`, counter.linePos(token.offset).line);
        }
    }
}

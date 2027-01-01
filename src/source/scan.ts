import type { Config } from '../core/format/types.ts';
import { cleanText } from '../core/result/clean.ts';
import type { CodeRange, CodeToken, Rule } from '../core/rules/index.ts';
import { PACKS, resolveRules } from '../rules/builtin.ts';
import { eachOf, repoRelative, sourceFiles, textOf } from './files.ts';
import { languageOf, readSource } from './read/read.ts';
import { linesOfCode, statementsOf } from './read/statements.ts';
import { contains, type SourceFile } from './read/structure.ts';
import { NAME, TEXT, Tokens } from './read/tokens.ts';

/**
 * Static source scan.
 *
 * The profiler answers "what actually ran hot". This answers a different
 * question by reading the codebase directly: "where do the catalogued
 * anti-patterns appear at all", with no profile required. It looks for each
 * rule's `scan` patterns in every configured source file.
 *
 * A pattern is looked for on each line, and in each statement when it goes over
 * several lines. Comments are no part of the code, and what a string says is only
 * seen by patterns that ask for a string.
 *
 * These are `○`-confidence by nature: a match is a place the pattern occurs, not
 * proof it is hot. A `.each {}` in cold startup code is fine. So the scan is a
 * worklist to cross-reference against a profile, not a verdict on its own.
 *
 * @author Braydon (Rainnny)
 */

export interface ScanMatch {
    repoPath: string;
    line: number;
    text: string;
    /** The class and method it is in, such as `Menu.open`. Null outside methods, and in Groovy. */
    method: string | null;
}

export interface ScanRuleResult {
    rule: Rule;
    /** Capped for display. */
    matches: ScanMatch[];
    /** True number of matches before the display cap. */
    totalMatches: number;
    fileCount: number;
}

export interface ScanReport {
    filesScanned: number;
    codebases: string[];
    packs: readonly string[];
    ruleCount: number;
    /** Matches silenced by an inline `tickdoctor:ignore` comment. */
    suppressed: number;
    results: ScanRuleResult[];
}

/**
 * A comment that silences patterns which are meant to be there, such as a wrapper that
 * exists to hold them. `tickdoctor:ignore` silences all rules, and with ids directly after
 * it only those: `// tickdoctor:ignore atomic-contention, regex-recompile`. It covers the
 * comment's own lines, the next line, and the statement that starts there.
 */
const IGNORE_DIRECTIVE = /tickdoctor:ignore\b/i;
/** One more word after the directive, on the same line. */
const NEXT_WORD = /[ \t,]*([a-z0-9-]+)/iy;
/** Longer lines are generated or minified code, which nobody reads advice about. */
const MAX_LINE = 2_000;
const FILES_AT_ONCE = 256;
/** The tokens of a longer statement are a table of data. Its lines are still looked at. */
const MAX_STATEMENT = 2_000;

interface Ignore {
    from: number;
    to: number;
    /** The statement below the comment, or -1. */
    statement: number;
    /** Null for all rules. */
    rules: Set<string> | null;
}

/** A place in a file where a rule matches, by token number. */
interface Hit {
    rule: Rule;
    at: number;
    end: number;
}

/** A groovy/kotlin-tagged rule only makes sense on that language's files. */
function appliesTo(rule: Rule, file: string): boolean {
    if (rule.tags.includes('groovy') && !file.endsWith('.groovy')) {
        return false;
    }
    return !rule.tags.includes('kotlin') || file.endsWith('.kt') || file.endsWith('.kts');
}

/** The ids directly after a directive. The first word that is no id of a rule starts the reason. */
function ignoredIds(comment: string, from: number, known: Set<string>): string[] {
    const ids: string[] = [];
    NEXT_WORD.lastIndex = from;
    for (let word = NEXT_WORD.exec(comment); word && known.has(word[1]!); word = NEXT_WORD.exec(comment)) {
        ids.push(word[1]!);
    }
    return ids;
}

function ignoresOf(tokens: Tokens, statementOf: Int32Array, known: Set<string>): Ignore[] {
    return tokens.comments.flatMap(({ start, end, line, endLine }): Ignore[] => {
        const comment = tokens.text.slice(start, end);
        const directive = IGNORE_DIRECTIVE.exec(comment);
        if (!directive) {
            return [];
        }
        const rules = ignoredIds(comment, directive.index + directive[0].length, known);
        const next = tokens.start.subarray(0, tokens.count).findIndex((position) => position >= end);
        const startsBelow = next >= 0 && tokens.line[next]! <= endLine + 1 && (next === 0 || statementOf[next] !== statementOf[next - 1]);
        const isAlone = next <= 0 || tokens.line[next - 1]! < line;
        return [{ from: line, to: endLine + 1, statement: startsBelow && isAlone ? statementOf[next]! : -1, rules: rules.length > 0 ? new Set(rules) : null }];
    });
}

/** All places in a file where rules match, in order, at most one for each rule and line. */
function hitsIn(tokens: Tokens, rules: Rule[], statements: ReturnType<typeof statementsOf>): Hit[] {
    const lines = linesOfCode(tokens);
    const codeToken = (at: number): CodeToken => ({
        kind: tokens.kind[at] === NAME ? 'name' : tokens.kind[at] === TEXT ? 'text' : 'sign', value: tokens.value(at),
    });
    const code = Array.from({ length: tokens.count }, (_, at) => codeToken(at));
    const codeOf = (list: number[]): CodeToken[] => list.map((at) => code[at]!);
    const lineCode = lines.lists.map(codeOf);
    const statementCode = statements.lists.map((list) => (list.length > MAX_STATEMENT ? [] : codeOf(list)));

    return rules.flatMap((rule): Hit[] => {
        const matcher = rule.scan!;
        const found: Hit[] = [];
        const add = (list: number[], { start, end }: CodeRange): void => {
            found.push({ rule, at: list[start]!, end: list[end - 1]! });
        };
        lineCode.forEach((line, i) => {
            const range = matcher.onLine(line);
            if (range) {
                add(lines.lists[i]!, range);
            }
        });
        statementCode.forEach((statement, i) => {
            matcher.inStatement(statement).forEach((range) => add(statements.lists[i]!, range));
        });
        // asked once for each line and statement: one long line can hold thousands of hits
        const answers = new Map<CodeToken[], boolean>();
        const excused = (code: CodeToken[]): boolean => {
            const answer = answers.get(code) ?? matcher.excuses(code);
            answers.set(code, answer);
            return answer;
        };
        const kept: Hit[] = [];
        for (const hit of found.sort((a, b) => a.at - b.at || b.end - a.end)) {
            const last = kept.at(-1);
            // two patterns of a rule often meet in one call over two lines
            if (last && (hit.at <= last.end || tokens.line[hit.at] === tokens.line[last.at])) {
                continue;
            }
            if (!excused(lineCode[lines.of[hit.at]!]!) && !excused(statementCode[statements.of[hit.at]!]!)) {
                kept.push(hit);
            }
        }
        return kept;
    }).sort((a, b) => a.at - b.at);
}

/** The smallest method or property around a line, with its class. */
function methodAt({ types }: SourceFile, line: number): string | null {
    let name: string | null = null;
    let smallest = Infinity;
    for (const type of types) {
        const short = type.name.replace(/^.*[.$](?=.)/, '');
        for (const method of [...type.properties, ...type.methods]) {
            const isImplied = method.start === method.end && method.start === type.line && method.elsewhere.length > 0;
            const isHeader = /^<(?:cl)?init>$/.test(method.name) && method.line === type.line;
            if (contains(method, line) && method.end - method.start < smallest && !isImplied && !isHeader) {
                smallest = method.end - method.start;
                name = short && !/(?:^|__)\w*Kt$/.test(short) ? `${short}.${method.name}` : method.name;
            }
        }
    }
    return name;
}

/** Looks for the patterns of rules in every source file of a config. */
export async function scanCodebase(config: Config, rules: Rule[], packs: readonly string[], opts: { limitPerRule?: number } = {}): Promise<ScanReport> {
    const scannable = rules.filter((rule) => rule.scan);
    const results = new Map(scannable.map((rule) => [rule.id, { rule, matches: [] as ScanMatch[], files: new Set<string>() }]));
    // also the ids of packs that this scan leaves out, so that naming one does not silence all the others
    const known = new Set([...resolveRules(PACKS), ...rules].map(({ id }) => id));
    let filesScanned = 0;
    let suppressed = 0;

    const scanFile = (file: string, text: string): void => {
        const possible = scannable.filter((rule) => appliesTo(rule, file) && rule.scan!.possibleIn(text));
        if (possible.length === 0) {
            return;
        }
        const tokens = new Tokens(text, languageOf(file));
        const statements = statementsOf(tokens);
        const hits = hitsIn(tokens, possible, statements);
        if (hits.length === 0) {
            return;
        }
        const ignores = ignoresOf(tokens, statements.of, known);
        const source = tokens.language === 'groovy' ? null : readSource(text, file, tokens);
        const repoPath = repoRelative(config, file);
        const lines = text.split('\n');
        for (const { rule, at } of hits) {
            const line = tokens.line[at]!;
            const shown = lines[line - 1]!.trim();
            if (shown.length > MAX_LINE) {
                continue;
            }
            if (ignores.some(({ from, to, statement, rules: ids }) => ((line >= from && line <= to) || statements.of[at] === statement) && (ids === null || ids.has(rule.id)))) {
                suppressed++;
                continue;
            }
            const result = results.get(rule.id)!;
            // printed to a terminal, so nothing in a source file or its name may steer it
            const method = source && methodAt(source, line);
            result.matches.push({ repoPath: cleanText(repoPath, MAX_LINE), line, text: cleanText(shown, MAX_LINE), method: method && cleanText(method, MAX_LINE) });
            result.files.add(file);
        }
    };

    const files = await sourceFiles(config);
    // a part at a time, so that not all of a large codebase is in memory at once
    for (let from = 0; from < files.length; from += FILES_AT_ONCE) {
        const part = files.slice(from, from + FILES_AT_ONCE);
        const texts = await eachOf(part, ({ file }) => textOf(file));
        texts.forEach((text, i) => {
            if (text === null) {
                return;
            }
            try {
                scanFile(part[i]!.file, text);
                filesScanned++;
            } catch {
                // one file that is too strange to read must not end the scan of all others
            }
        });
    }

    const limit = opts.limitPerRule ?? 12;
    return {
        filesScanned,
        codebases: config.codebases.map(({ name }) => name),
        packs,
        ruleCount: scannable.length,
        suppressed,
        results: [...results.values()]
            .filter(({ matches }) => matches.length > 0)
            // most-frequent first; it is the loudest signal even if not the hottest
            .sort((a, b) => b.matches.length - a.matches.length)
            .map(({ rule, matches, files: inFiles }) => ({ rule, matches: matches.slice(0, limit), totalMatches: matches.length, fileCount: inFiles.size })),
    };
}

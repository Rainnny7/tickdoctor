/**
 * Turns the text of a rule file into rules, or says exactly what is wrong with it.
 *
 * @author Braydon (Rainnny)
 */
import type { WaitKind } from '../classify/waits/classify.ts';
import { Fields } from './fields.ts';
import { readMatcher, type Budget } from './matcher.ts';
import { readSnippets } from './snippet.ts';
import { PLATFORMS, type Applies, type Examples, type Fixes, type Origin, type Platform, type Rule, type RulePack } from './types.ts';
import { parseRange } from './versions.ts';
import { printable, readYaml, RuleFileError, type Value } from './yaml.ts';

/** Rules one file may hold. */
export const MAX_RULES = 500;
/** Ids are also written in `spark-reader:ignore` comments, which need the hyphen to tell them from plain words. */
const ID = /^[a-z][a-z0-9]*(?:-[a-z0-9]+)+$/;
const WAITS: WaitKind[] = ['lock', 'chunk', 'future', 'database', 'network', 'file', 'other'];

/**
 * Reads one file of rules. `file` names it in errors and, for a file the user
 * added, in the output. Throws a RuleFileError naming the file, rule and field.
 */
export function parseRulePack(text: string, file: string, builtIn = false): RulePack {
    const name = printable(file, 200);
    const top = new Fields(readYaml(text, file), name);
    const pack = top.text('pack', 40);
    const origin: Origin = { builtIn, name: builtIn ? pack : name };
    const budget: Budget = { conditions: 0 };
    const about = top.text('about');
    const applies = readApplies(top.group('applies'), null);
    const detect = top.has('detect') ? readMatcher(top, 'detect', budget) : null;
    top.raw('detect');
    const entries = top.groups('rules', MAX_RULES);
    top.done();

    const rules: Rule[] = [];
    const seen = new Set<string>();
    entries.forEach((entry, i) => {
        const id = entry instanceof Map ? entry.get('id') : undefined;
        const place = `${name}: rule ${typeof id === 'string' ? `"${printable(id)}"` : `number ${i + 1}`}`;
        const rule = readRule(new Fields(entry, place), applies, origin, budget);
        if (seen.has(rule.id)) {
            throw new RuleFileError(`${place}, field "id": is used by an earlier rule of this file`);
        }
        seen.add(rule.id);
        rules.push(rule);
    });
    return { name: pack, about, detect, rules };
}

function readRule(fields: Fields, packApplies: Applies, origin: Origin, budget: Budget): Rule {
    const id = fields.text('id', 80);
    if (!ID.test(id)) {
        fields.fail('id', 'must be lower case words joined by hyphens, such as chunk-load-on-tick');
    }
    const fixes = readFixes(fields.group('fix'));
    const rule: Rule = {
        id,
        title: oneLine(fields, 'title', 120),
        tags: fields.list('tags', 30),
        applies: fields.has('applies') ? readApplies(fields.group('applies'), packApplies) : packApplies,
        why: fields.text('why'),
        fix: fixes.developer ?? fixes.owner!,
        fixes,
        source: fields.link('source'),
        checked: fields.date('checked'),
        origin,
        examples: { match: [], miss: [] },
        codeExamples: { match: [], miss: [] },
    };
    if (fields.has('gameplay')) {
        const gameplay = fields.group('gameplay');
        rule.gameplay = { change: gameplay.text('change', 400), effect: gameplay.text('effect', 400), undo: gameplay.text('undo', 400) };
        gameplay.done();
    }
    if (fields.has('when')) {
        readWhen(fields.group('when'), rule, budget);
    }
    if (fields.has('scan')) {
        const scan = fields.group('scan');
        rule.scan = readSnippets(scan);
        if (scan.has('examples')) {
            const examples = scan.group('examples');
            rule.codeExamples = { match: examples.list('match'), miss: examples.has('miss') ? examples.list('miss') : [] };
            examples.raw('miss');
            examples.done();
        }
        scan.raw('examples');
        scan.done();
    }
    if (!rule.trace && !rule.wait && !rule.scan) {
        fields.fail('when', 'is missing. A rule needs "when", "scan" or both');
    }
    if (fields.has('examples')) {
        rule.examples = readExamples(fields.group('examples'));
    }
    for (const field of ['applies', 'gameplay', 'when', 'scan', 'examples']) {
        fields.raw(field);
    }
    fields.done();
    checkExamples(fields, rule);
    return rule;
}

function readWhen(when: Fields, rule: Rule, budget: Budget): void {
    if (when.has('frame')) {
        rule.trace = readMatcher(when, 'frame', budget);
    }
    if (when.has('wait')) {
        const wait = when.text('wait', 20) as WaitKind;
        if (!WAITS.includes(wait)) {
            when.fail('wait', `must be one of ${WAITS.join(', ')}`);
        }
        rule.wait = wait;
    }
    if (!rule.trace && !rule.wait) {
        when.fail('', 'needs "frame" or "wait"');
    }
    if (when.has('under')) {
        rule.under = readMatcher(when, 'under', budget);
    }
    if (when.has('maxDepth')) {
        const depth = when.raw('maxDepth');
        if (typeof depth !== 'number' || !Number.isInteger(depth) || depth < 1 || depth > 100) {
            when.fail('maxDepth', 'must be a whole number from 1 to 100');
        }
        rule.maxDepth = depth as number;
    }
    if (!rule.trace && (rule.under || rule.maxDepth)) {
        when.fail('frame', 'is missing, and "under" and "maxDepth" only work together with it');
    }
    for (const field of ['frame', 'under', 'maxDepth', 'wait']) {
        when.raw(field);
    }
    when.done();
}

/** Reads where an entry holds. A rule may name only what differs from its pack. */
export function readApplies(fields: Fields, base: Applies | null): Applies {
    let platforms = base?.platforms;
    if (fields.has('platform') || !platforms) {
        const names = fields.list('platform', 20);
        const unknown = names.find((name) => name !== 'any' && !PLATFORMS.includes(name as Platform));
        if (unknown !== undefined) {
            fields.fail('platform', `"${printable(unknown)}" is not known. Use any, or some of ${PLATFORMS.join(', ')}`);
        }
        platforms = names.includes('any') ? 'any' : (names as Platform[]);
    }
    let minecraft = base?.minecraft;
    if (fields.has('minecraft') || !minecraft) {
        minecraft = parseRange(fields.text('minecraft', 60)) ?? fields.fail('minecraft', 'must be any, a version, or a range such as ">=1.21.1 <26.4"');
    }
    fields.raw('platform');
    fields.raw('minecraft');
    fields.done();
    return { platforms, minecraft };
}

function readFixes(fields: Fields): Fixes {
    const fixes = { owner: fields.optionalText('owner'), developer: fields.optionalText('developer') };
    fields.done();
    if (!fixes.owner && !fixes.developer) {
        fields.fail('', 'needs "owner", "developer" or both');
    }
    return fixes;
}

function readExamples(fields: Fields): Examples {
    const stacks = (field: string): string[][] =>
        fields.groups(field, 50).map((stack: Value, i) => {
            const frames = Array.isArray(stack) ? stack : [stack];
            return frames.map((frame) => (typeof frame === 'string' && frame.includes('#') ? frame : fields.fail(`${field}[${i + 1}]`, 'must be a list of frames written as class#method')));
        });
    const examples = { match: stacks('match'), miss: fields.has('miss') ? stacks('miss') : [] };
    fields.raw('miss');
    fields.done();
    return examples;
}

/** Text shown on one line. */
export function oneLine(fields: Fields, field: string, limit: number): string {
    const text = fields.text(field, limit);
    return /[\r\n]/.test(text) ? fields.fail(field, 'must be one line') : text;
}

/** Whether a stack, the running method first, is one the rule's frames describe. */
export function matchesStack(rule: Pick<Rule, 'trace' | 'under' | 'maxDepth'>, stack: string[]): boolean {
    const at = stack.findIndex((frame, i) => rule.trace?.test(frame) && (!rule.under || stack.slice(i + 1).some((caller) => rule.under!.test(caller))));
    return at >= 0 && at < (rule.maxDepth ?? Infinity);
}

/** A rule that fails its own examples is wrong, and its author should hear so before anyone relies on it. */
function checkExamples(fields: Fields, rule: Rule): void {
    if (rule.trace) {
        // a wait is read from the whole stack by other code, so only frames are checked here
        rule.examples.match.forEach((stack, i) => matchesStack(rule, stack) || rule.wait || fields.fail(`examples.match[${i + 1}]`, 'the rule does not match this stack'));
        rule.examples.miss.forEach((stack, i) => matchesStack(rule, stack) && fields.fail(`examples.miss[${i + 1}]`, 'the rule matches this stack'));
    }
    if (rule.scan) {
        rule.codeExamples.match.forEach((line, i) => rule.scan!.test(line) || fields.fail(`scan.examples.match[${i + 1}]`, 'the rule does not match this line'));
        rule.codeExamples.miss.forEach((line, i) => rule.scan!.test(line) && fields.fail(`scan.examples.miss[${i + 1}]`, 'the rule matches this line'));
    }
}

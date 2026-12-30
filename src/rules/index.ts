import type { Model, Node } from '../types.ts';
import { SOURCE_LINE_COMMENT } from './shared.ts';
import { JVM_RULES } from './jvm.ts';
import { KOTLIN_RULES } from './kotlin.ts';
import { GROOVY_RULES } from './groovy.ts';
import { PAPER_RULES } from './paper.ts';
import { FOLIA_RULES } from './folia.ts';

export type { Rule } from './shared.ts';
import type { Rule } from './shared.ts';

/**
 * Rule packs, in layering order: a later pack replaces an earlier rule with the
 * same id.
 */
export const PACKS: Record<string, Rule[]> = {
    jvm: JVM_RULES,
    kotlin: KOTLIN_RULES,
    groovy: GROOVY_RULES,
    paper: PAPER_RULES,
    folia: FOLIA_RULES,
};

/**
 * Decide which packs apply by looking at what is actually in the profile, so a
 * vanilla server, a Folia server and a proxy each get only the rules that fit.
 */
export function detectPacks(model: Model): string[] {
    const evidence = { kotlin: false, groovy: false, paper: false, folia: false };

    for (const frame of model.frames.values()) {
        const c = frame.className;
        // Kotlin stdlib / coroutines frames prove Kotlin is running. The user's
        // own Kotlin classes carry their package prefix, not `kotlin.`.
        if (!evidence.kotlin && (c.startsWith('kotlin.') || c.startsWith('kotlinx.'))) {
            evidence.kotlin = true;
        }
        if (!evidence.groovy && (c.startsWith('org.codehaus.groovy.') || c.startsWith('groovy.'))) {
            evidence.groovy = true;
        }
        if (
            !evidence.paper &&
            (c.startsWith('net.minecraft.') || c.startsWith('org.bukkit.') || c.startsWith('io.papermc.'))
        ) {
            evidence.paper = true;
        }
        // Folia's regionised threading package is Folia-only, absent from Paper
        if (!evidence.folia && c.startsWith('io.papermc.paper.threadedregions.')) {
            evidence.folia = true;
        }
    }

    return [
        'jvm',
        ...(evidence.kotlin ? ['kotlin'] : []),
        ...(evidence.groovy ? ['groovy'] : []),
        ...(evidence.paper ? ['paper'] : []),
        ...(evidence.folia ? ['folia'] : []),
    ];
}

/** The rules of the named packs. Throws on a name that is not a pack, so a typo cannot silently check nothing. */
export function resolveRules(packs: string[]): Rule[] {
    const unknown = packs.filter((name) => !Object.hasOwn(PACKS, name));
    if (unknown.length) {
        throw new Error(`unknown rule pack: ${unknown.join(', ')}\nValid packs: ${Object.keys(PACKS).join(', ')}`);
    }
    const byId = new Map<string, Rule>();
    for (const [name, rules] of Object.entries(PACKS)) {
        if (!packs.includes(name)) {
            continue;
        }
        for (const rule of rules) {
            byId.set(rule.id, rule);
        }
    }
    return [...byId.values()];
}

/** Where a rule fired, and how much to trust it. */
export interface Finding {
    rule: Rule;
    confidence: 'high' | 'medium';
    /** The frame in the hot stack that matched, if the trace signal fired. */
    traceFrame?: string;
    /** The source line that matched, if the source signal fired. */
    sourceLine?: { n: number; text: string };
}

/**
 * The first frame of a leaf-first stack that the rule's trace signal accepts.
 * `callers` is the whole stack when `stack` has been cut short, so a rule that
 * depends on a caller further out (`under`) can still see it.
 */
export function matchTrace(rule: Rule, stack: Node[], callers: Node[] = stack): string | null {
    if (!rule.trace) {
        return null;
    }
    const keyOf = (node: Node) => `${node.className}#${node.methodName}`;
    const depth = Math.min(stack.length, rule.maxDepth ?? stack.length);
    for (let i = 0; i < depth; i++) {
        const key = keyOf(stack[i]!);
        if (!rule.trace.test(key)) {
            continue;
        }
        if (!rule.under || callers.slice(i + 1).some((node) => rule.under!.test(keyOf(node)))) {
            return key;
        }
    }
    return null;
}

export function matchSource(rule: Rule, lines: Array<{ n: number; text: string }>): { n: number; text: string } | null {
    if (!rule.source) return null;
    for (const line of lines) {
        if (SOURCE_LINE_COMMENT.test(line.text)) continue; // don't fire on commented-out code
        if (rule.source.test(line.text)) return line;
    }
    return null;
}

/**
 * Run rules against one hot frame's stack and mapped source. A rule needs at
 * least one signal. The trace signal proves it ran; source alone only says the
 * pattern is nearby, which is a hint rather than a verdict.
 */
export function evaluate(
    rules: Rule[],
    stack: Node[],
    sourceLines: Array<{ n: number; text: string }>,
    callers: Node[] = stack,
): Finding[] {
    const out: Finding[] = [];
    for (const rule of rules) {
        const traceFrame = matchTrace(rule, stack, callers);
        const sourceLine = matchSource(rule, sourceLines);
        if (!traceFrame && !sourceLine) continue;

        out.push({
            rule,
            confidence: traceFrame ? 'high' : 'medium',
            ...(traceFrame ? { traceFrame } : {}),
            ...(sourceLine ? { sourceLine } : {}),
        });
    }
    return out;
}

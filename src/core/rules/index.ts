import type { Model } from '../format/types.ts';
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

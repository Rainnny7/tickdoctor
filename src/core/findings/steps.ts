/**
 * What the server was doing when it ran into a plugin or mod.
 *
 * A row for a plugin says what it costs, not why it ran. The methods above its
 * own often do: a player opened a chest, its loot was rolled, and that searched
 * for a structure.
 *
 * @author Braydon (Rainnny)
 */
import type { Forest } from './forest.ts';
import { outerClass, shortClass, shortMethod, type FrameFacts, type FrameTable } from './frames.ts';
import type { Pick } from './pick.ts';
import type { Part } from './types.ts';

/** A step must lie on the way to this much of the problem. */
const MOST = 0.6;
const MAX_STEPS = 6;

/** Names that say nothing about what happens. */
const MEANINGLESS = /#(accept|apply|run|get|test|call|execute|invoke|forEach\w*|access\$\w*|<init>|<clinit>)$|\bclass_\d+|\.(Server|Client)?(Level|World)(Server|Client)?#(m|func)_\d+_/;

/** Method names of Forge and older versions, which only a developer with the mappings can read. */
const OBFUSCATED = /^(m|func)_\d+_/;

/** Things a player or the world does that a server owner recognises. */
const TELLING =
    /#(open\w*|createMenu|unpackLootTable|findNearest\w*|locate\w*|teleport\w*|changeDimension|explode|use(Item|Without|On)\w*|interact\w*|attack\w*|place\w*|destroyBlock|spawn\w*|finalizeSpawn|loadChunk\w*|getChunk\w*|performCommand|placeNewPlayer|disconnect|respawn|save\w*)$|\.Serverbound\w+Packet#handle$/;

const nameOf = (facts: FrameFacts): string => (OBFUSCATED.test(facts.methodName) ? shortClass(facts.className) : shortMethod(facts));

/**
 * The steps that led to a plugin's row, outermost first. Empty when nothing but
 * the tick itself lies above it, or when no way in carries most of its cost.
 */
export function stepsTo(forest: Forest, table: FrameTable, pick: Pick): Part[] {
    const factsAt = (at: number) => table.frames[forest.frame[at]!]!;
    // samples share few entries, so each way in is walked once
    const entries = new Map<number, number>();
    pick.samples.forEach((sample) => {
        let entry = -1;
        for (let up = sample; up >= 0; up = forest.parent[up]!) {
            const facts = factsAt(up);
            if (facts.plugin === pick.plugin) {
                entry = up;
            } else if (entry >= 0 && facts.endsPlugin) {
                break;
            }
        }
        if (entry >= 0) {
            entries.set(entry, (entries.get(entry) ?? 0) + forest.cost[sample]!);
        }
    });

    const costs = new Map<number, number>();
    const ways: Array<{ keys: number[]; cost: number }> = [];
    for (const [entry, cost] of entries) {
        const keys: number[] = [];
        for (let up = forest.parent[entry]!; up >= 0 && !factsAt(up).endsPlugin; up = forest.parent[up]!) {
            const facts = factsAt(up);
            if (!facts.library && !facts.dispatch && facts.place?.type !== 'pass' && !MEANINGLESS.test(facts.key) && !keys.includes(facts.keyId)) {
                keys.push(facts.keyId);
            }
        }
        keys.reverse();
        ways.push({ keys, cost });
        for (const key of keys) {
            costs.set(key, (costs.get(key) ?? 0) + cost);
        }
    }

    const common = (keys: number[]): number[] => keys.filter((key) => costs.get(key)! >= pick.cost * MOST);
    // the way with the most common steps gives their order
    const best = ways.map(({ keys, cost }) => ({ steps: common(keys), cost }))
        .sort((a, b) => b.steps.length - a.steps.length || b.cost - a.cost)[0]?.steps ?? [];
    const steps = best.map((id) => table.frames[id]!);
    // without a readable method, a class is worth naming once
    return choose(steps.filter((facts, i) => steps.findIndex((other) => nameOf(other) === nameOf(facts)) === i))
        .map((facts) => ({ name: nameOf(facts), percentOfProblem: (costs.get(facts.id)! / pick.cost) * 100 }));
}

/** The first and last step, those a person recognises, and others while there is room. */
function choose(steps: FrameFacts[]): FrameFacts[] {
    // methods of one class that call each other are one step, and so is a method that calls its parent's version
    const distinct = steps.filter((step, i) => {
        const above = steps[i - 1];
        return !above || (above.methodName !== step.methodName && (outerClass(above.className) !== outerClass(step.className) || TELLING.test(step.key)));
    });
    if (distinct.length <= MAX_STEPS) {
        return distinct;
    }
    const chosen = new Set<FrameFacts>([distinct[0]!, distinct.at(-1)!]);
    const telling = distinct.filter((step) => TELLING.test(step.key));
    for (const step of [...telling, ...distinct]) {
        if (chosen.size < MAX_STEPS) {
            chosen.add(step);
        }
    }
    return distinct.filter((step) => chosen.has(step));
}

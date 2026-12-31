/**
 * Turns a picked problem into something a person can act on.
 *
 * @author Braydon (Rainnny)
 */
import type { Rule } from '../rules/index.ts';
import { locate, type SourceIndex } from '../source.ts';
import { AREAS, CONTEXTS } from './areas.ts';
import type { Forest } from './forest.ts';
import { outerClass, shortClass, shortMethod, type FrameTable } from './frames.ts';
import { guideFor, type GuideSubject } from './guides.ts';
import { callerOf, createInspector, RULE_COVERAGE, tally, type Inspector } from './inspect.ts';
import { stepsTo } from './steps.ts';
import type { Pick } from './pick.ts';
import type { Advice, Cost, Evidence, Measure, Part, Problem, ProblemOwner } from './types.ts';

/** Facts about the report that every problem of a group shares. */
export interface GroupContext {
    forest: Forest;
    table: FrameTable;
    measure: Measure;
    /** Turns cost into samples. 0 when the report does not allow it. */
    samplesPerCost: number;
    /** Ticks the group's cost is spread over, or null when unknown. */
    ticks: number | null;
    seconds: number | null;
    windowCount: number;
    javaEngine: boolean;
    onTick: boolean;
    addon: string;
    /** Whether this is the game itself rather than a server. */
    client: boolean;
    bukkit: boolean;
    versions: ReadonlyMap<string, string>;
    /** Rules not used yet. A rule explains one problem per report. */
    rules: Set<Rule>;
    sourceIndex: SourceIndex | null;
}

const MEGABYTE = 1024 ** 2;

/** The cost of a share of the group in every unit that applies. */
function costOf(pick: Pick, context: GroupContext): Cost {
    const { measure, ticks, seconds } = context;
    const bytes = measure === 'allocation';
    const megabytes = bytes ? pick.cost / MEGABYTE : null;
    return {
        percent: (pick.cost / context.forest.total) * 100,
        totalMs: bytes ? null : pick.cost,
        msPerTick: !bytes && ticks ? pick.cost / ticks : null,
        megabytes,
        megabytesPerSecond: megabytes !== null && seconds ? megabytes / seconds : null,
        megabytesPerTick: megabytes !== null && ticks ? megabytes / ticks : null,
    };
}

function ownerOf(pick: Pick, { table, client }: GroupContext): ProblemOwner {
    if (pick.plugin >= 0) {
        const plugin = table.plugins[pick.plugin]!;
        return { type: plugin.yours ? 'yours' : 'plugin', name: plugin.name };
    }
    if (pick.kind === 'small-plugins') {
        return { type: 'plugin', name: 'several' };
    }
    return { type: 'server', name: client ? 'the game itself' : 'server software' };
}

/** `EntityZombie` and `Zombie` both read "Zombie". */
const entityName = (name: string): string =>
    /^(Mob|LivingEntity|EntityLiving(Base)?|Entity)$/.test(name) ? 'Mobs of a type the report does not name' : name.replace(/^Entity(?=[A-Z])/, '');

/** Classes that hold entities and are none. */
const HOLDER = /^(World|WorldServer|Level|ServerLevel|LevelChunk|Chunk)$/;

function titleOf(pick: Pick, owner: ProblemOwner, context: GroupContext, deepest: string | null): string {
    const { onTick, measure } = context;
    const host = context.client ? 'game' : 'server';
    const who = owner.type === 'server' ? `The ${host}` : owner.name;
    const during = onTick ? ' during the tick' : '';
    switch (pick.kind) {
        case 'lock':
            return `Threads queue for one lock in ${pick.subject}`;
        case 'chunk':
            return `${who} waits for chunks to load${during}`;
        case 'database':
            return `${who} waits for the database${during}`;
        case 'network':
            return `${who} waits for the network${during}`;
        case 'file':
            return `${who} waits for the disk${during}`;
        case 'future':
            return owner.type === 'server' ? `The ${host} waits for its own helper threads` : `${who} waits for its own background work${during}`;
        case 'other-wait':
            return `${who} waits${during}`;
        case 'unclear-wait':
            return `${who} pauses here, and the report does not show why`;
        case 'plugin':
            return `${owner.name}${measure === 'time' ? ` and the ${host} work it triggers` : ''}`;
        case 'small-plugins':
            return `Other ${context.addon}s, each small`;
        case 'hot-method':
            return `${pick.subject} itself`;
        case 'rest':
            return CONTEXTS[pick.context!].rest;
        case 'server':
            if (pick.area) {
                return AREAS[pick.area].title;
            }
            if (pick.context === 'entities' || pick.context === 'block-entities') {
                return `${CONTEXTS[pick.context].title}: ${entityName(pick.subject!)}`;
            }
            // the method the cost really goes to says more than the one that starts it
            return deepest ?? pick.subject!;
    }
}

/** The plugin's own method nearest to a sample: the one its developer can change. */
function ownMethod(forest: Forest, table: FrameTable, plugin: number, at: number): number {
    for (let up = at; up >= 0; up = forest.parent[up]!) {
        if (table.frames[forest.frame[up]!]!.plugin === plugin) {
            return forest.frame[up]!;
        }
    }
    return -1;
}

function evidenceOf(pick: Pick, context: GroupContext, inspector: Inspector, parts: Part[]): Evidence {
    const { forest, table, samplesPerCost } = context;
    const factsAt = (at: number) => table.frames[forest.frame[at]!]!;
    const calledBy = (_sample: number, anchor: number): string | null => {
        const caller = callerOf(forest, table, anchor);
        return caller ? shortMethod(caller) : null;
    };
    const siteOf = (_sample: number, anchor: number): string => shortMethod(factsAt(anchor));

    let sites: Part[] = [];
    let callers: Part[] = [];
    let inside = parts;
    if (pick.kind === 'plugin') {
        sites = tally(forest, pick, (sample) => {
            const id = ownMethod(forest, table, pick.plugin, sample);
            return id >= 0 ? shortMethod(table.frames[id]!) : null;
        });
        callers = stepsTo(forest, table, pick);
    } else if (pick.kind === 'small-plugins') {
        inside = tally(forest, pick, (sample) => {
            for (let up = sample; up >= 0; up = forest.parent[up]!) {
                if (factsAt(up).plugin >= 0) {
                    return table.plugins[factsAt(up).plugin]!.name;
                }
            }
            return null;
        });
    } else if (pick.kind === 'rest') {
        const typed = pick.context === 'entities' || pick.context === 'block-entities';
        inside = tally(forest, pick, (_sample, anchor) => {
            const name = shortClass(outerClass(factsAt(anchor).className));
            if (factsAt(anchor).library || (typed && HOLDER.test(name))) {
                return null;
            }
            return typed ? entityName(name) : shortMethod(factsAt(anchor));
        });
    } else if (pick.kind === 'server') {
        callers = pick.area || pick.context ? [] : tally(forest, pick, calledBy);
    } else {
        sites = pick.kind === 'hot-method' ? [] : tally(forest, pick, siteOf);
        // a plugin's wait is its own doing, however many server methods lie between
        callers = tally(forest, pick, pick.plugin < 0 || pick.kind === 'lock' ? calledBy : (sample) => {
            const id = ownMethod(forest, table, pick.plugin, sample);
            return id >= 0 ? shortMethod(table.frames[id]!) : null;
        });
        if (callers[0]?.name === sites[0]?.name) {
            callers = [];
        }
        inside = [];
    }
    return {
        samples: samplesPerCost > 0 ? Math.round(pick.cost * samplesPerCost) : null,
        sites,
        callers,
        inside,
        betweenTicksPercent: context.onTick
            ? (pick.samples.reduce((all, sample) => all + (forest.between[sample] ? forest.cost[sample]! : 0), 0) / pick.cost) * 100
            : null,
        windows: inspector.windows(pick),
    };
}

/** File and line of the user's own methods in a problem, most expensive first. */
async function sourceOf(pick: Pick, context: GroupContext): Promise<Problem['source']> {
    const { forest, table, sourceIndex } = context;
    if (!sourceIndex?.size) {
        return [];
    }
    const costs = new Map<number, { cost: number; lines: Map<number, number> }>();
    for (const sample of pick.samples) {
        // below the anchor for a plugin's own row, above it for a lock its code runs into
        for (let up = sample; up >= 0; up = forest.parent[up]!) {
            const facts = table.frames[forest.frame[up]!]!;
            if (facts.plugin < 0 || !table.plugins[facts.plugin]!.yours) {
                continue;
            }
            const entry = costs.get(facts.id) ?? { cost: 0, lines: new Map<number, number>() };
            const line = forest.nodes[up]!.lineNumber;
            entry.cost += forest.cost[sample]!;
            entry.lines.set(line, (entry.lines.get(line) ?? 0) + forest.cost[sample]!);
            costs.set(facts.id, entry);
            break;
        }
    }
    const out: Problem['source'] = [];
    for (const [id, { lines }] of [...costs].sort((a, b) => b[1].cost - a[1].cost).slice(0, 3)) {
        const facts = table.frames[id]!;
        const found = await locate(sourceIndex, facts.className, facts.methodName);
        if (found) {
            const line = [...lines].sort((a, b) => b[1] - a[1])[0]![0];
            out.push({ method: shortMethod(facts), file: found.file, line: line || found.line });
        }
    }
    return out;
}

/** The unused rule that matches most of the problem, or null when none matches enough. */
function chooseRule(pick: Pick, context: GroupContext, inspector: Inspector, frames: Array<{ id: number; share: number }>): Rule | null {
    if (pick.kind === 'small-plugins') {
        return null;
    }
    let best: { rule: Rule; coverage: number } | null = null;
    for (const rule of context.rules) {
        const coverage = inspector.coverage(pick, rule, frames);
        if (coverage >= RULE_COVERAGE && coverage > (best?.coverage ?? 0)) {
            best = { rule, coverage };
        }
    }
    if (best) {
        context.rules.delete(best.rule);
    }
    return best?.rule ?? null;
}

function confidenceOf(pick: Pick, evidence: Evidence, context: GroupContext): Problem['confidence'] {
    const { samples, windows } = evidence;
    if (pick.kind === 'unclear-wait') {
        return { level: 'low', reason: 'the thread waits here, but the frames do not show whether that held anything up' };
    }
    if (samples !== null && samples < 50) {
        return { level: 'low', reason: `only ${samples} samples` };
    }
    if (windows && windows.present < windows.of * 0.7) {
        return { level: 'medium', reason: `it shows in only ${windows.present} of ${windows.of} minutes` };
    }
    if (samples !== null && samples < 200) {
        return { level: 'medium', reason: `only ${samples} samples, so the share is rough` };
    }
    if (context.javaEngine && context.measure === 'time' && (pick.kind === 'server' || pick.kind === 'hot-method' || pick.kind === 'plugin')) {
        return { level: 'medium', reason: "spark's Java sampler cannot tell working from queueing for a lock" };
    }
    const steady = windows ? `, in ${windows.present} of ${windows.of} minutes` : '';
    return { level: 'high', reason: samples === null ? `measured directly${steady}` : `${samples.toLocaleString('en-US')} samples${steady}` };
}

function limitOf(pick: Pick, context: GroupContext): string | null {
    switch (pick.kind) {
        case 'lock':
            return 'The report shows who waits, not who holds the lock meanwhile.';
        case 'rest':
        case 'server':
            return pick.context === 'entities' || pick.context === 'block-entities' || pick.area === 'mob-spawning'
                ? 'The report does not say where in the world this is.' : null;
        case 'hot-method':
        case 'plugin':
            return context.javaEngine && context.measure === 'time' ? 'Waiting for a lock would look like work here.' : null;
        default:
            return null;
    }
}

/** Describes the problems of one group, largest first. */
export async function describeProblems(picks: Pick[], context: GroupContext): Promise<Problem[]> {
    const { forest, table } = context;
    const inspector = createInspector(forest, table, context.windowCount, context.samplesPerCost);
    const problems: Problem[] = [];
    for (const pick of picks) {
        const { deepest, parts, frames } = inspector.breakdown(pick);
        const owner = ownerOf(pick, context);
        const rule = chooseRule(pick, context, inspector, frames);
        const subject: GuideSubject = {
            pick, owner,
            bukkit: context.bukkit,
            client: context.client,
            addon: context.addon,
            version: context.versions.get(owner.name) ?? null,
            measure: context.measure,
            onTick: context.onTick,
        };
        const guide = guideFor(subject);
        // a rule tells how to change code, which only helps those who can
        const yours = owner.type === 'yours';
        const advice: Advice[] = rule && yours ? [{ text: rule.fix, gameplay: null }] : [...guide.advice];
        // its settings are in the files of Bukkit servers
        if (rule?.gameplay && context.bukkit && !advice.some(({ gameplay }) => gameplay)) {
            const { change, effect, undo } = rule.gameplay;
            advice.push({ text: change, gameplay: { effect, undo } });
        }
        advice.sort((a, b) => Number(a.gameplay !== null) - Number(b.gameplay !== null));

        const title = titleOf(pick, owner, context, deepest ? shortMethod(deepest) : null);
        const evidence = evidenceOf(pick, context, inspector, parts.filter((part) => part.name !== title));
        const cost = costOf(pick, context);
        problems.push({
            id: pick.key,
            kind: pick.kind,
            title,
            cost,
            owner,
            evidence,
            source: await sourceOf(pick, context),
            explanation: rule && yours ? rule.why : guide.explanation,
            advice,
            rule: rule?.id ?? null,
            confidence: confidenceOf(pick, evidence, context),
            confirm: `Record again the same way ${context.client ? 'in the same place' : 'with a similar number of players'}. This row should fall clearly below ${cost.percent.toFixed(0)}%.`,
            limit: limitOf(pick, context),
        });
    }
    return problems;
}

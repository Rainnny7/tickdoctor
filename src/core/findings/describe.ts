/**
 * Turns a picked problem into something a person can act on.
 *
 * @author Braydon (Rainnny)
 */
import type { Rule } from '../rules/index.ts';
import { NO_SOURCE, type SourceFrame, type SourceLookup } from '../format/source.ts';
import { sourceFrameAt } from '../tree/calltree.ts';
import { AREAS, CONTEXTS, NESTED_AREAS, playerPart, type AreaId } from './areas.ts';
import type { Forest } from './forest.ts';
import { outerClass, shortClass, shortMethod, type FrameFacts, type FrameTable } from './frames.ts';
import { ruleFacts, ruleHolds } from './facts.ts';
import { guideFor, type GuideSubject } from './guides.ts';
import { callerOf, RULE_COVERAGE, tally, type Inspector } from './inspect.ts';
import { stepsTo } from './steps.ts';
import { writeBrief, type BriefContext } from './brief/brief.ts';
import { checkFor, targetText, type CheckContext, type GroupCheck } from './brief/check.ts';
import { developerTask } from './brief/developer.ts';
import { placesFor, type Crowds } from './places/index.ts';
import { adviseSettings, show, type SettingsContext } from './settings/advice.ts';
import { settingsFor } from './settings/dials.ts';
import { forkSettingsFor } from './settings/fork.ts';
import { createMobNamer, entityName } from './mobs.ts';
import { isSpread, type Pick } from './pick.ts';
import { workStarts } from './starts.ts';
import { suspectsOf } from './suspects.ts';
import { proxyTitle } from './proxy/texts.ts';
import type { ProxyThreads } from './proxy/types.ts';
import type { Advice, Cost, Evidence, ForkSetting, Measure, Part, PluginCost, Problem, ProblemOwner, SettingAdvice, WorkStarts } from './types.ts';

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
    inspector: Inspector;
    javaEngine: boolean;
    onTick: boolean;
    addon: string;
    /** Whether this is the game itself rather than a server. */
    client: boolean;
    bukkit: boolean;
    /** For a proxy: which of its threads these are, and whether it is Velocity. */
    proxy: { threads: ProxyThreads; velocity: boolean } | null;
    /** Name of the server fork, or null on the common servers. */
    fork: string | null;
    versions: ReadonlyMap<string, string>;
    /** Rules not used yet. A rule explains one problem per report. */
    rules: Set<Rule>;
    source: SourceLookup;
    /** Null when nobody handed in the settings, or this is the game itself. */
    settings: SettingsContext | null;
    crowds: Crowds | null;
    /** Whether several threads tick at once, each for a part of the world. */
    regions: boolean;
    check: CheckContext;
    groupCheck: GroupCheck;
    /** What every plugin costs on these threads. */
    plugins: PluginCost[];
    brief: Omit<BriefContext, 'version' | 'settingsChecked'>;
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

/**
 * What a plugin uses itself, apart from the server work it triggers.
 *
 * The line is drawn at each sample, by the nearest frame above it that is neither
 * Java, native code nor a library. Is that the plugin's, the sample is its own, with
 * everything its libraries did. Is it the server's, the plugin only asked for it: a
 * call to `getNearbyEntities` is server work. Where the server calls the plugin back
 * from there, the plugin's part counts as its own again. Its waits follow the same line.
 */
function ownCostOf(pick: Pick, { forest, table, measure, ticks }: GroupContext): Problem['ownCost'] {
    if (pick.kind !== 'plugin') {
        return null;
    }
    let own = 0;
    for (const sample of pick.samples) {
        let up = sample;
        while (up >= 0 && table.frames[forest.frame[up]!]!.plugin !== pick.plugin && !table.frames[forest.frame[up]!]!.server) {
            up = forest.parent[up]!;
        }
        own += up >= 0 && table.frames[forest.frame[up]!]!.plugin === pick.plugin ? forest.cost[sample]! : 0;
    }
    return { percent: (own / forest.total) * 100, msPerTick: measure !== 'allocation' && ticks ? own / ticks : null };
}

function ownerOf(pick: Pick, { table, client, proxy }: GroupContext): ProblemOwner {
    if (pick.plugin >= 0) {
        const plugin = table.plugins[pick.plugin]!;
        return { type: plugin.yours ? 'yours' : 'plugin', name: plugin.name };
    }
    if (pick.kind === 'small-plugins') {
        return { type: 'plugin', name: 'several' };
    }
    return { type: 'server', name: client ? 'the game itself' : proxy ? 'proxy software' : 'server software' };
}

/** Classes that hold entities and are none. */
const HOLDER = /^(World|WorldServer|Level|ServerLevel|LevelChunk|Chunk)$/;

function titleOf(pick: Pick, owner: ProblemOwner, context: GroupContext, deepest: string | null): string {
    const { onTick, measure } = context;
    const host = context.client ? 'game' : context.proxy ? 'proxy' : 'server';
    const special = context.proxy && proxyTitle({ kind: pick.kind, owner, ...context.proxy });
    if (special) {
        return special;
    }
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
        case 'shared-method':
            return `${pick.subject}, asked for by several parts of the ${host}`;
        case 'rest':
            return CONTEXTS[pick.context!].rest;
        case 'server':
            if (pick.area) {
                return AREAS[pick.area].title;
            }
            if (pick.context === 'entities' || pick.context === 'block-entities') {
                return `${CONTEXTS[pick.context].title}: ${entityName(pick.subject!)}`;
            }
            if (context.fork && context.onTick && pick.key.startsWith('class:')) {
                return `${pick.subject}, a feature of ${context.fork}`;
            }
            // the method the cost really goes to says more than the one that starts it
            return deepest ?? pick.subject!;
    }
}

/** The method a problem starts at. */
const factsOfAnchor = (pick: Pick, { forest, table }: GroupContext): FrameFacts => table.frames[forest.frame[pick.anchors[0]!]!]!;

const NESTED: ReadonlySet<AreaId | null> = new Set<AreaId | null>(NESTED_AREAS);

/** Steps on the way to what the update of a player really does. */
const PLAYER_STEP = /#(tick|doTick|aiStep|baseTick|m_8119_|m_9240_)$/;

/** What one sample of a player's update was spent on. */
function partOfPlayer(forest: Forest, table: FrameTable, sample: number, anchor: number): string | null {
    let part: string | null = null;
    let method: string | null = null;
    for (let up = sample; up >= anchor; up = forest.parent[up]!) {
        const facts = table.frames[forest.frame[up]!]!;
        part = playerPart(facts.key) ?? part;
        method = facts.library || PLAYER_STEP.test(facts.key) ? method : shortMethod(facts);
    }
    return part ?? method;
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

/** One method this much of a plugin's largest start, and of the plugin, is a better place to look than the start. */
const SPOT_OF_START = 0.9;
const LEAST_SPOT = 20;

/**
 * Where the work of a plugin is: the methods it starts with. Where one method holds
 * much of it, the methods nearest to the samples are more exact.
 */
function sitesOf(starts: WorkStarts | null, nearest: Part[]): Part[] {
    const entries = starts?.entries ?? [];
    const spot = nearest[0]?.percentOfProblem ?? 0;
    if (!entries.length || (spot >= LEAST_SPOT && spot >= entries[0]!.percentOfProblem * SPOT_OF_START)) {
        return nearest;
    }
    return entries.slice(0, 3).map(({ name, percentOfProblem }) => ({ name, percentOfProblem }));
}

function evidenceOf(pick: Pick, context: GroupContext, inspector: Inspector, parts: Part[], starts: WorkStarts | null): Evidence {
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
        sites = sitesOf(starts, tally(forest, pick, (sample) => {
            const id = ownMethod(forest, table, pick.plugin, sample);
            return id >= 0 ? shortMethod(table.frames[id]!) : null;
        }));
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
        const mobOf = createMobNamer(forest, table);
        inside = tally(forest, pick, (sample, anchor) => {
            const name = shortClass(outerClass(factsAt(anchor).className));
            if (factsAt(anchor).library || (typed && HOLDER.test(name))) {
                return null;
            }
            return pick.context === 'entities' ? mobOf(sample, anchor) : typed ? entityName(name) : shortMethod(factsAt(anchor));
        });
    } else if (pick.kind === 'server' || pick.kind === 'shared-method') {
        const named = (pick.area && !NESTED.has(pick.area)) || pick.context;
        callers = named ? [] : tally(forest, pick, calledBy);
        if (pick.area === 'players') {
            inside = tally(forest, pick, (sample, anchor) => partOfPlayer(forest, table, sample, anchor));
        } else if (pick.key.startsWith('class:')) {
            // which of its own methods the time goes to, whatever those call
            inside = tally(forest, pick, (sample, anchor) => {
                const feature = outerClass(factsAt(anchor).className);
                let up = sample;
                while (up > anchor && outerClass(factsAt(up).className) !== feature) {
                    up = forest.parent[up]!;
                }
                return shortMethod(factsAt(up));
            });
        }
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
        deviation: inspector.deviation(pick),
    };
}

/** File and line of the user's own methods in a problem, most expensive first. */
async function sourceOf(pick: Pick, context: GroupContext): Promise<Problem['source']> {
    const { forest, table, source } = context;
    if (source === NO_SOURCE) {
        return [];
    }
    const costs = new Map<number, { cost: number; frames: Map<string, { frame: SourceFrame; cost: number }> }>();
    for (const sample of pick.samples) {
        // below the anchor for a plugin's own row, above it for a lock its code runs into
        for (let up = sample; up >= 0; up = forest.parent[up]!) {
            const facts = table.frames[forest.frame[up]!]!;
            if (facts.plugin < 0 || !table.plugins[facts.plugin]!.yours) {
                continue;
            }
            const entry = costs.get(facts.id) ?? { cost: 0, frames: new Map<string, { frame: SourceFrame; cost: number }>() };
            const frame = sourceFrameAt(forest.owners[up]!, forest.index[up]!);
            const key = `${frame.line} ${frame.descriptor}`;
            const same = entry.frames.get(key) ?? { frame, cost: 0 };
            entry.cost += forest.cost[sample]!;
            same.cost += forest.cost[sample]!;
            entry.frames.set(key, same);
            costs.set(facts.id, entry);
            break;
        }
    }
    const out: Problem['source'] = [];
    for (const [id, { frames }] of [...costs].sort((a, b) => b[1].cost - a[1].cost).slice(0, 3)) {
        const [heaviest] = [...frames.values()].sort((a, b) => b.cost - a.cost);
        const found = await source.locate(heaviest!.frame);
        if (found) {
            out.push({ method: shortMethod(table.frames[id]!), file: found.repoPath, line: found.line, note: found.note });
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
        if (!ruleHolds(rule, context.check.metadata, context.onTick)) {
            continue;
        }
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
    if (context.javaEngine && context.measure === 'time' && (pick.kind === 'server' || pick.kind === 'hot-method' || pick.kind === 'shared-method' || pick.kind === 'plugin')) {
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
        case 'shared-method':
        case 'plugin':
            return context.javaEngine && context.measure === 'time' ? 'Waiting for a lock would look like work here.' : null;
        default:
            return null;
    }
}

/** Costs that belong to the game itself, which its settings can change. */
const SET_BY_SERVER: ReadonlySet<Pick['kind']> = new Set<Pick['kind']>(['server', 'rest', 'hot-method', 'shared-method']);

/** The settings that bear on a problem, as this server has them. */
function settingsOf(pick: Pick, rule: Rule | null, evidence: Evidence, percent: number, context: GroupContext): SettingAdvice[] {
    // the settings are about the length of a tick, which bytes and lock waits do not measure
    if (!context.settings || context.measure !== 'time' || !context.onTick || !SET_BY_SERVER.has(pick.kind)) {
        return [];
    }
    const single = pick.kind === 'server' && (pick.context === 'entities' || pick.context === 'block-entities');
    return adviseSettings(settingsFor({
        area: pick.area,
        context: pick.context,
        className: single ? factsOfAnchor(pick, context).className : null,
        rule: rule?.origin.builtIn ? rule.id : null,
        parts: evidence.inside.map(({ name }) => name),
    }), percent, { ...context.settings, crowds: context.crowds });
}

/** Settings whose names fit a feature of the fork. */
function forkSettingsOf(pick: Pick, evidence: Evidence, context: GroupContext): ForkSetting[] {
    if (!context.settings || !context.fork || pick.kind !== 'server' || !pick.key.startsWith('class:')) {
        return [];
    }
    const { className, key } = factsOfAnchor(pick, context);
    const methods = [key, ...evidence.inside.map(({ name }) => name)].map((name) => name.slice(name.indexOf('#') + 1));
    return forkSettingsFor(shortClass(outerClass(className)), [...new Set(methods)], context.settings.files);
}

/** The middle of a sentence, from text written as one. */
const fragment = (text: string): string => `${text[0]?.toLowerCase() ?? ''}${text.slice(1)}`.replace(/\.$/, '');

/** A setting to change, as advice. */
function settingStep({ status, key, file, world, now, suggested, effect, undo }: SettingAdvice): Advice {
    const where = `${key} in ${file}${world === null ? '' : ` for "${world}"`}`;
    return {
        text: status === 'change'
            ? `Set ${where} from ${show(now!)} to ${show(suggested!)}, the default.`
            : `Try ${show(suggested!)} instead of ${show(now!)} for ${where}, as one step to measure and not a known best value.`,
        gameplay: { effect: fragment(effect), undo: fragment(undo) },
        from: null,
    };
}

/** Advice for a plugin says nothing where no plugin is involved. */
const ABOUT_A_PLUGIN = /\bplugin named here\b|\bin the plugin\./;

/** What to do, for whoever runs the server. Changes that players feel come last. */
function adviceOf(kind: Pick['kind'], rule: Rule | null, guide: Advice[], owner: ProblemOwner, settings: SettingAdvice[], ownFiles: boolean): Advice[] {
    const from = rule && !rule.origin.builtIn ? rule.origin.name : null;
    const step = (text: string | null | undefined): Advice[] => (text ? [{ text, gameplay: null, from }] : []);
    const { owner: forOwner, developer: forDeveloper } = rule?.fixes ?? {};
    const fitting = owner.type === 'server' && ABOUT_A_PLUGIN.test(forOwner ?? '') ? null : forOwner;
    // how to change code only helps those who can
    // for these two the rules and the guide say the same
    const repeated = fitting && owner.type === 'server' && (kind === 'lock' || kind === 'chunk');
    const safe = owner.type !== 'yours' ? [...step(fitting), ...(repeated ? [] : guide)]
        : forDeveloper || forOwner ? [...step(forDeveloper), ...step(forOwner)] : guide;

    const felt = settings.filter(({ suggested }) => suggested !== null).map(settingStep);
    // a rule can only speak of settings in general. Its files are those of Bukkit servers and proxies
    if (rule?.gameplay && settings.length === 0 && (ownFiles || from)) {
        const { change, effect, undo } = rule.gameplay;
        felt.push({ text: change, gameplay: { effect: fragment(effect), undo: fragment(undo) }, from });
    }
    return [...safe.filter(({ gameplay }) => !gameplay), ...safe.filter(({ gameplay }) => gameplay), ...felt];
}

/** What tells a row from others with the same title, to follow it: the method it starts at, or else the one that calls that. */
function difference(pick: Pick, alike: Pick[], context: GroupContext): string {
    const { forest, table } = context;
    const start = (one: Pick): string => shortMethod(factsOfAnchor(one, context));
    const caller = (one: Pick): string | null => {
        const facts = callerOf(forest, table, one.anchors[0]!);
        return facts && shortMethod(facts);
    };
    const names = [start, caller].map((nameOf) => alike.map(nameOf)).find((all) => new Set(all).size === all.length);
    const name = names?.[alike.indexOf(pick)];
    return name ? ` (${name})` : '';
}

/** Describes the problems of one group, largest first. */
export async function describeProblems(picks: Pick[], context: GroupContext): Promise<Problem[]> {
    const { inspector } = context;
    const problems: Problem[] = [];
    const named = picks.map((pick) => {
        const breakdown = inspector.breakdown(pick);
        const owner = ownerOf(pick, context);
        return { pick, breakdown, owner, title: titleOf(pick, owner, context, breakdown.deepest ? shortMethod(breakdown.deepest) : null) };
    });
    const alike = (title: string): Pick[] => named.filter((other) => other.title === title).map(({ pick }) => pick);
    for (const { pick, breakdown: { parts, frames }, owner, title: shared } of named) {
        const title = shared + (alike(shared).length > 1 ? difference(pick, alike(shared), context) : '');
        const rule = chooseRule(pick, context, inspector, frames);
        const starts = pick.kind === 'plugin' ? workStarts(context.forest, context.table, pick.plugin, pick.samples, context.measure === 'allocation' ? null : context.ticks) : null;
        const evidence = evidenceOf(pick, context, inspector, parts.filter((part) => part.name !== title), starts);
        const subject: GuideSubject = {
            pick, owner,
            start: evidence.sites[0]?.name ?? evidence.callers[0]?.name ?? null,
            fork: context.fork,
            client: context.client,
            proxy: context.proxy,
            addon: context.addon,
            version: context.versions.get(owner.name) ?? null,
            measure: context.measure,
            onTick: context.onTick,
            minecraft: context.check.metadata.platform_metadata?.minecraft_version ?? null,
            block: /^net\.minecraft\.world\.level\.block\./.test(factsOfAnchor(pick, context).className),
        };
        const guide = guideFor(subject);
        const facts = ruleFacts(rule, context.check.metadata);
        const cost = costOf(pick, context);
        const settings = settingsOf(pick, rule, evidence, cost.percent, context);
        const source = await sourceOf(pick, context);
        // nobody who plays the game can change its code
        const developer = context.client && owner.type === 'server' ? null : developerTask({
            kind: pick.kind, title, owner, evidence, source, rule,
            code: pick.kind !== 'server' || (!pick.area && !pick.context),
            measure: context.measure,
            bukkit: context.bukkit,
            proxy: context.proxy,
            regions: context.regions,
            onTick: context.onTick,
        });
        const check = checkFor({ kind: pick.kind, cost, samples: evidence.samples, deviation: evidence.deviation, settings, developer,
            plugin: owner.type === 'server' ? null : context.plugins.find(({ plugin }) => plugin === owner.name) ?? null }, context.check, context.groupCheck);
        // only a time profile measures what entities cost, and a player of the game sees them
        const placed = context.measure === 'time' && context.onTick && !context.client;
        const problem: Problem = {
            id: pick.key,
            kind: pick.kind,
            title,
            cost,
            ownCost: ownCostOf(pick, context),
            starts,
            suspects: suspectsOf(pick, context.forest, context.table),
            spread: isSpread(pick),
            owner,
            evidence,
            places: placed ? placesFor({ id: pick.key, rule: rule?.id ?? null, owner, cost, evidence }, context.crowds) : null,
            source,
            explanation: facts ? `${rule!.why} ${facts.explanation}` : rule && owner.type === 'yours' ? rule.why : guide.explanation,
            advice: adviceOf(pick.kind, rule, guide.advice, owner, settings, context.bukkit || context.proxy !== null),
            settings,
            forkSettings: forkSettingsOf(pick, evidence, context),
            developer,
            check,
            brief: '',
            rule: rule?.id ?? null,
            confidence: confidenceOf(pick, evidence, context),
            confirm: `Record again with "${check.command}". ${targetText(check, title)[1]}`,
            limit: facts?.limit ?? limitOf(pick, context),
        };
        problem.brief = writeBrief(problem, { ...context.brief, version: subject.version, settingsChecked: context.settings !== null });
        problems.push(problem);
    }
    return problems;
}

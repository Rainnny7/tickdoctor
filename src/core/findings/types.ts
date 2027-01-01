/**
 * The result of looking for problems in one report.
 *
 * Plain data only: a command line, a web page and an AI agent all read the same
 * object, so nothing in here is a class, a Map or a number JSON cannot hold.
 *
 * @author Braydon (Rainnny)
 */
import type { ThreadRole } from '../classify/threads.ts';
import type { MachineCause } from './machine/types.ts';
import type { ProxyFigures } from './proxy/types.ts';
import type { Crowds, ProblemPlaces } from './places/types.ts';

/** What the numbers of a report measure. Time, lock waits and bytes answer different questions. */
export type Measure = 'time' | 'lock-wait' | 'allocation';

/** 'problem' is for a proxy, which has no ticks that could be slow. */
export type VerdictLevel = 'healthy' | 'problem' | 'spikes' | 'overloaded' | 'unknown';

/** A recording to make next, and why this report is not enough. */
export interface Capture {
    why: string;
    command: string;
}

/** The figures a verdict was based on. Null when the report does not have them, and for a proxy. */
export interface VerdictNumbers {
    tps1m: number | null;
    tps5m: number | null;
    targetTps: number | null;
    medianMs: number | null;
    p95Ms: number | null;
    maxMs: number | null;
    idealMs: number | null;
    /** Slowest tick in any minute of the recording, which can be older than the figures above. */
    worstWindowMs: number | null;
    /** Standard error of `medianMs`, from how much it differs between the minutes. */
    medianDeviationMs: number | null;
}

/** How the slowest ticks are spread over the recording. */
export interface SpikePattern {
    /** 'once' is a single freeze, 'repeating' comes back in most minutes. */
    kind: 'once' | 'sometimes' | 'repeating';
    /** Minutes with tick times, and how many of them brought a long tick of their own. */
    minutes: number;
    slowMinutes: number;
    /** From how many ms a tick counts as long here. */
    overMs: number;
    /** The slowest tick of a typical slow minute. */
    usualMs: number;
    worstMs: number;
}

export interface Verdict {
    level: VerdictLevel;
    headline: string;
    /** The comparisons that led to the level, each with its numbers. */
    reasons: string[];
    numbers: VerdictNumbers;
    /** Null when no tick was long, or the recording is too short to say how often. */
    pattern: SpikePattern | null;
    capture: Capture | null;
    /** Null for everything but the recording of a proxy. */
    proxy: ProxyFigures | null;
}

/** Whether the report holds enough samples to rank anything. */
export interface Answerable {
    ok: boolean;
    /** Estimated samples of busy time. Null for lock reports, whose interval is a threshold. */
    samples: number | null;
    message: string | null;
    capture: Capture | null;
}

/** Whose code a problem is in. */
export interface ProblemOwner {
    type: 'yours' | 'plugin' | 'server' | 'java';
    name: string;
}

/** What kind of cost a problem is, which decides the advice when no rule explains it. */
export type ProblemKind =
    | 'lock'
    | 'chunk'
    | 'future'
    | 'database'
    | 'network'
    | 'file'
    | 'other-wait'
    | 'unclear-wait'
    | 'plugin'
    | 'small-plugins'
    | 'server'
    | 'hot-method'
    | 'shared-method'
    | 'rest';

/** A method or part, with its share of the problem it belongs to. */
export interface Part {
    name: string;
    /** Percent of the problem, not of the thread. */
    percentOfProblem: number;
}

/** What a problem costs. Fields that do not fit the report's measure are null. */
export interface Cost {
    /** Percent of the busy time (or bytes, or lock waiting) of these threads. */
    percent: number;
    totalMs: number | null;
    msPerTick: number | null;
    megabytes: number | null;
    megabytesPerSecond: number | null;
    megabytesPerTick: number | null;
}

/** One thing to try. */
export interface Advice {
    text: string;
    /** Set when the change is felt by players. */
    gameplay: { effect: string; undo: string } | null;
    /** The file of the rule this comes from when a user added it. Null for advice of TickDoctor itself. */
    from: string | null;
}

/** The value of a server setting. */
export type SettingValue = string | number | boolean;

/** The value of a setting, whether or not a problem names it. */
export interface KnownSetting {
    id: string;
    /** Null for all worlds without a value of their own. */
    world: string | null;
    key: string;
    now: SettingValue;
}

/** One server setting that bears on a problem, as this server has it. */
export interface SettingAdvice {
    id: string;
    name: string;
    does: string;
    /**
     * change           it costs more than the default, which is the suggested value
     * try              a first step from the default, to be measured. Not a known best value
     * low              already set to less work than the default
     * shown            told as it is, without a number to suggest
     * could-not-check  `reason` says why
     */
    status: 'change' | 'try' | 'low' | 'shown' | 'could-not-check';
    /** The world this value is for. Null for all worlds without one of their own. */
    world: string | null;
    /** From the server folder, or from the folder of the world for `paper-world.yml`. Null when it is not known. */
    file: string | null;
    key: string | null;
    now: SettingValue | null;
    default: SettingValue | null;
    suggested: SettingValue | null;
    /** What the suggestion rests on, or why there is none. */
    reason: string;
    /** What players notice, and how to go back. */
    effect: string;
    undo: string;
    /** Where the place and the default were read from. */
    source: string | null;
}

/** A setting of a server fork whose name fits a problem. Only the name says so. */
export interface ForkSetting {
    file: string;
    key: string;
    /** Null when the value is text, which stays private. */
    now: boolean | number | null;
}

/** What someone who can change the code needs, for a problem that sits in code. */
export interface DeveloperTask {
    /** The method to read first. The note says what is not certain about the line. */
    start: { method: string; percentOfProblem: number; file: string | null; line: number | null; note: string | null } | null;
    /** Why this pattern is slow, when a rule recognised it. */
    why: string | null;
    /** What to change, one step each. */
    change: string[];
    /** What must keep working. */
    keep: string[];
    /** The file of the rule behind `why` and `change` when a user added it. */
    from: string | null;
}

/** How to see whether a fix worked. */
export interface Check {
    /** Records again in the way this report was recorded. */
    command: string;
    /** What to keep alike, and what the command cannot repeat. */
    conditions: string[];
    now: { percent: number; msPerTick: number | null };
    /** Only a share below this is more than chance. Null when the row is too small or uneven to tell. */
    clearlyBelowPercent: number | null;
    clearlyBelowMsPerTick: number | null;
    /** Why a comparison never judges this row by itself. */
    notJudged: string | null;
    /** The same limits for the plugin's own method to start with, which a comparison judges on its own. */
    method: MethodCheck | null;
    /** What the row would come to when one named thing is fixed, with everything else unchanged. Never a promise. */
    expected: { percent: number; msPerTick: number | null; when: string } | null;
    /** For recordings of slow ticks only: how many there were per 10 minutes, and what would be clearly fewer. */
    slowTicks: { overMs: number; per10Minutes: number; clearlyBelow: number | null } | null;
    /** True when the server keeps up, so nothing has to be done. */
    optional: boolean;
}

export interface MethodCheck {
    method: string;
    waitsFor: WaitingFor | null;
    now: { percent: number; msPerTick: number | null };
    clearlyBelowPercent: number | null;
    clearlyBelowMsPerTick: number | null;
}

export interface Evidence {
    /** Null for lock reports. */
    samples: number | null;
    /** Where it happens. */
    sites: Part[];
    /**
     * Who asked for it. For a plugin or mod these are the steps of the server
     * that led to it, outermost first, when most of its cost came that way.
     */
    callers: Part[];
    /** What it spends the cost on. */
    inside: Part[];
    /** Percent of it that ran while the server waited for its next tick. Null for threads that do not tick. */
    betweenTicksPercent: number | null;
    /** In how many of the minutes with enough data it shows, or null with fewer than two of them. */
    windows: { present: number; of: number; lowestPercent: number; highestPercent: number } | null;
    /** How far chance within this recording can move the cost. Null with fewer than two minutes of enough data. */
    deviation: Deviation | null;
}

/** Standard errors, from how much a cost differs between the minutes of one recording. */
export interface Deviation {
    /** Of the share, in points of percent. */
    percent: number;
    /** Of the cost per tick, or per second where there are no ticks, in percent of that cost. */
    ratePercent: number;
}

/** What a plugin's own method can wait for. */
export type WaitingFor = 'chunk' | 'future' | 'database' | 'network' | 'file' | 'other-wait' | 'unclear-wait';

/** All of a plugin on a group of threads, with the server work it triggers and its waits, whichever problems list them. */
export interface PluginCost {
    plugin: string;
    percent: number;
    samples: number | null;
    deviation: Deviation | null;
    /** The largest first. */
    methods: MethodCost[];
}

/** The part of it that one of its own methods caused, itself or by what it called. */
export interface MethodCost {
    /** With its package, and without the numbers a compiler gives to lambdas. */
    method: string;
    /** Null for work. */
    waitsFor: WaitingFor | null;
    percent: number;
    samples: number | null;
    deviation: Deviation | null;
}

/** A cost that could have been a problem and is not listed as one. */
export interface UnlistedCost {
    /** What would be the `id` of its problem. */
    id: string;
    percent: number;
    /** The listed problems that hold it, by their place in the list. */
    within: Array<{ problem: number; percent: number }>;
}

export interface Problem {
    /** Stable within one kind of report, so two reports can be compared. */
    id: string;
    kind: ProblemKind;
    title: string;
    cost: Cost;
    /**
     * The part of `cost` a plugin or mod uses itself: its own methods and the libraries
     * they call, without the server work it triggers. Null for problems of other kinds.
     */
    ownCost: { percent: number; msPerTick: number | null } | null;
    owner: ProblemOwner;
    evidence: Evidence;
    /** Null for everything but a plugin or mod. */
    starts: WorkStarts | null;
    /** Null where the report shows none, and where the cause is known. */
    suspects: Suspects | null;
    /** It adds up many small costs, so no single change removes it. */
    spread: boolean;
    /** Where to look on the server. Null when the problem has nothing to do with places. */
    places: ProblemPlaces | null;
    /** Where your own code is involved, most expensive first. The note says what is not certain about the line. */
    source: Array<{ method: string; file: string; line: number; note: string | null }>;
    /** Why this costs time. */
    explanation: string;
    /** Safe changes first, then those that affect gameplay. */
    advice: Advice[];
    /** The server settings that bear on it, those to change first. Players feel these. */
    settings: SettingAdvice[];
    /** For a feature of a server fork: settings that may belong to it. */
    forkSettings: ForkSetting[];
    /** Null when no single piece of code is to blame. */
    developer: DeveloperTask | null;
    check: Check;
    /** The whole task as plain text, to paste into an issue or hand to an agent. */
    brief: string;
    /** The rule that explained it. */
    rule: string | null;
    confidence: { level: 'high' | 'medium' | 'low'; reason: string };
    /** How to tell that a fix worked. */
    confirm: string;
    /** What the data does not show. */
    limit: string | null;
}

/** The costs of the threads that share one job. Never mixed with another job's. */
export interface ProblemGroup {
    /** The role, or 'render' for the thread that draws the game, which ticks too. */
    id: ThreadRole | 'render';
    role: ThreadRole;
    label: string;
    /** What runs on them beside plugins and mods. */
    host: 'server' | 'proxy' | 'game';
    title: string;
    threadCount: number;
    /** Busy ms, bytes, or ms of lock waiting: the 100% of this group. */
    total: number;
    /** Set when only ticks longer than this were recorded. Figures per tick are then per recorded slow tick. */
    slowTicksOverMs: number | null;
    samples: number | null;
    /** Average number of threads working at once. Null for bytes and lock waits. */
    averageBusyThreads: number | null;
    problems: Problem[];
    unexplained: { percent: number; largest: Array<{ name: string; percent: number }> };
    /** Costs that were too small for the list, or are told as part of a listed one. */
    unlisted: UnlistedCost[];
    /** What every plugin costs, by method. */
    plugins: PluginCost[];
    /** All of the group per tick. Null where that cannot be said. */
    msPerTick: number | null;
    notes: string[];
}

/** A wait in the list that is large enough to be behind slow ticks that keep coming. */
export interface Suspect {
    /** The `id` of the problem in the main group. */
    problem: string;
    text: string;
}

/** A problem that cost more per tick in the slow minutes. */
export interface SlowdownCost {
    /** The `id` of the problem in the main group. */
    problem: string;
    slowMsPerTick: number;
    calmMsPerTick: number;
    text: string;
}

/** Something the server measured that was higher in the slow minutes. */
export interface SlowdownFigure {
    id: 'players' | 'entities' | 'tile-entities' | 'chunks' | 'cpu-process' | 'cpu-other' | 'heap' | 'allocation';
    name: string;
    unit: 'count' | 'percent' | 'megabytes' | 'megabytes-per-second';
    slow: number;
    calm: number;
    text: string;
}

/** The minutes in which a normal tick took longer, and what else was higher in them. Single long ticks are in `Verdict.pattern`. */
export interface Slowdown {
    /**
     * found        `costs` or `figures` name what was clearly higher
     * nothing      nothing the report holds was
     * cannot-tell  the minutes do not allow an answer, and `text` says why
     */
    status: 'found' | 'nothing' | 'cannot-tell';
    /** Minutes that could be judged, and how many of them were slow. */
    minutes: number;
    slowMinutes: number;
    /** A normal tick in the slow minutes and in the others. */
    slowMs: number;
    calmMs: number;
    text: string;
    /** Higher at the same time, which does not prove a cause. Largest rise first. */
    costs: SlowdownCost[];
    figures: SlowdownFigure[];
}

/** From a lower to an upper bound that leave out little of what fits the minutes. */
export interface Range {
    low: number;
    high: number;
}

/** What the minutes with few and with many players say about how many the server can hold. */
export interface PlayerCapacity {
    /** `cannot-tell` leaves every estimate null, and `text` says why. */
    status: 'estimate' | 'cannot-tell';
    /** Minutes that were compared. */
    minutes: number;
    /** The fewest and the most players on in them. */
    seen: Range;
    /** Tick time that each player adds. */
    msPerPlayer: Range | null;
    /** A normal tick with nobody on. */
    emptyMs: Range | null;
    /**
     * Players at which a normal tick takes all the time it may. `high` is null when the
     * minutes allow more than the recording can speak for, and all of it is when even `low` is.
     */
    limit: { low: number; high: number | null } | null;
    /** The highest player count the recording can speak for. */
    farthest: number;
    text: string;
}

/** The size of a recording, which stays known where nothing is left to rank. */
export interface Recorded {
    /** Busy ms, bytes, or ms of lock waiting. */
    total: number;
    /** Null for bytes and lock waits. */
    averageBusyThreads: number | null;
}

/** What to do after reading the verdict. */
export interface NextStep {
    text: string;
    /** Typed on the server. Null when nothing has to be typed. */
    command: string | null;
}

/** What one recorded minute of the tick thread spent its time on. */
export interface MinuteCosts {
    /** Unix time in ms. */
    startedAt: number;
    /** The largest first. */
    costs: MinuteCost[];
    /** Work that ran almost only in this minute, the largest first. */
    unusual: UnusualWork[];
    /** What can be said of its longest tick, and how sure that is. Null for a minute without a long one. */
    text: string | null;
}

export interface MinuteCost {
    /** The `id` of a problem in the main group. */
    problem: string;
    /** Percent of the busy time of this minute, and of the other minutes. */
    percent: number;
    usualPercent: number;
    ms: number;
}

export interface UnusualWork {
    /** The method where a plugin, or the server, starts it. */
    name: string;
    plugin: string | null;
    ms: number;
    /** In a normal minute. */
    usualMs: number;
    /** It took long enough to be the long tick of this minute. Never a proof: the report holds minutes, not ticks. */
    suspect: boolean;
}

/** Long ticks that come back in equal steps. */
export interface Rhythm {
    everyMs: number;
    /** How many long ticks fit the steps, of how many there were. */
    times: number;
    of: number;
    usualMs: number;
    text: string;
}

/** How the server comes to run the code of a plugin. */
export interface WorkStarts {
    /** By kind, the largest first. */
    kinds: Array<{ kind: StartKind; percentOfProblem: number }>;
    /** The methods it starts with, the largest first. Each includes all that it calls. */
    entries: Array<{ name: string; kind: StartKind; percentOfProblem: number; msPerTick: number | null }>;
    /** How many more there are. */
    more: number;
}

/** 'other' is one that the stack does not show, as with many mods. */
export type StartKind = 'task' | 'event' | 'command' | 'mob-goal' | 'packet' | 'other';

/** Plugins that were seen doing what can lead to a cost of the server. No proof that they do. */
export interface Suspects {
    text: string;
    found: Array<{ name: string; plugin: string; percent: number }>;
}

export interface FindingsResult {
    measure: Measure;
    verdict: Verdict;
    /** Never proven: the report holds minutes, not single ticks. */
    suspect: Suspect | null;
    /** Null when normal ticks were steady, or cannot be told by the minute. */
    slowdown: Slowdown | null;
    /** Null for short recordings, servers nobody was on, and where several threads tick. */
    capacity: PlayerCapacity | null;
    nextStep: NextStep | null;
    /** Every minute of the tick thread. Empty when the minutes cannot be told apart. */
    minutes: MinuteCosts[];
    rhythm: Rhythm | null;
    /** Where the entities were. Null when the report does not say. */
    crowds: Crowds | null;
    answerable: Answerable;
    /** What was recorded on the threads of `main`, also when it was too little to rank. */
    recorded: Recorded | null;
    /** The threads that decide the tick, or the busiest ones where nothing ticks. */
    main: ProblemGroup | null;
    /** Other threads with a heavy load of their own. */
    others: ProblemGroup[];
    machine: MachineCause[];
    /** What this report cannot prove. */
    limits: string[];
}

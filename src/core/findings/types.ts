/**
 * The result of looking for problems in one report.
 *
 * Plain data only: a command line, a web page and an AI agent all read the same
 * object, so nothing in here is a class, a Map or a number JSON cannot hold.
 *
 * @author Braydon (Rainnny)
 */
import type { ThreadRole } from '../classify/threads.ts';

/** What the numbers of a report measure. Time, lock waits and bytes answer different questions. */
export type Measure = 'time' | 'lock-wait' | 'allocation';

export type VerdictLevel = 'healthy' | 'spikes' | 'overloaded' | 'unknown';

/** A recording to make next, and why this report is not enough. */
export interface Capture {
    why: string;
    command: string;
}

/** The figures a verdict was based on. Null when the report does not have them. */
export interface VerdictNumbers {
    tps1m: number | null;
    tps5m: number | null;
    targetTps: number;
    medianMs: number | null;
    p95Ms: number | null;
    maxMs: number | null;
    idealMs: number;
    /** Slowest tick in any minute of the recording, which can be older than the figures above. */
    worstWindowMs: number | null;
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
    /** The file of the rule this comes from when a user added it. Null for advice of spark-reader itself. */
    from: string | null;
}

/** The value of a server setting. */
export type SettingValue = string | number | boolean;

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
    /** The method to read first. */
    start: { method: string; percentOfProblem: number; file: string | null; line: number | null } | null;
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
    /** What the row would come to when one named thing is fixed, with everything else unchanged. Never a promise. */
    expected: { percent: number; msPerTick: number | null; when: string } | null;
    /** For recordings of slow ticks only: how many there were per 10 minutes, and what would be clearly fewer. */
    slowTicks: { overMs: number; per10Minutes: number; clearlyBelow: number | null } | null;
    /** True when the server keeps up, so nothing has to be done. */
    optional: boolean;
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
}

export interface Problem {
    /** Stable within one kind of report, so two reports can be compared. */
    id: string;
    kind: ProblemKind;
    title: string;
    cost: Cost;
    owner: ProblemOwner;
    evidence: Evidence;
    /** Where your own code is involved, most expensive first. */
    source: Array<{ method: string; file: string; line: number }>;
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
    notes: string[];
}

/** A cause that never shows up in a call stack. */
export interface MachineCause {
    id: 'process-stopped' | 'memory-short' | 'full-collections' | 'long-pauses' | 'frequent-pauses' | 'heap-nearly-full' | 'heap-rising' | 'cpu-busy' | 'few-cores';
    title: string;
    detail: string;
    advice: string;
    /** More likely than anything in the list to be behind the verdict. */
    likelyCause: boolean;
}

/** A wait in the list that is large enough to be behind slow ticks that keep coming. */
export interface Suspect {
    /** The `id` of the problem in the main group. */
    problem: string;
    text: string;
}

export interface FindingsResult {
    measure: Measure;
    verdict: Verdict;
    /** Never proven: the report holds minutes, not single ticks. */
    suspect: Suspect | null;
    answerable: Answerable;
    /** The threads that decide the tick, or the busiest ones where nothing ticks. */
    main: ProblemGroup | null;
    /** Other threads with a heavy load of their own. */
    others: ProblemGroup[];
    machine: MachineCause[];
    /** What this report cannot prove. */
    limits: string[];
}

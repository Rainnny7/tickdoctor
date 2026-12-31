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

export interface Verdict {
    level: VerdictLevel;
    headline: string;
    /** The comparisons that led to the level, each with its numbers. */
    reasons: string[];
    numbers: VerdictNumbers;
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
    role: ThreadRole;
    label: string;
    title: string;
    threadCount: number;
    /** Busy ms, bytes, or ms of lock waiting: the 100% of this group. */
    total: number;
    samples: number | null;
    /** Average number of threads working at once. Null for bytes and lock waits. */
    averageBusyThreads: number | null;
    problems: Problem[];
    unexplained: { percent: number; largest: Array<{ name: string; percent: number }> };
    notes: string[];
}

/** A cause that never shows up in a call stack. */
export interface MachineCause {
    id: 'full-collections' | 'long-pauses' | 'frequent-pauses' | 'heap-nearly-full' | 'heap-rising' | 'cpu-busy' | 'few-cores';
    title: string;
    detail: string;
    advice: string;
    /** More likely than anything in the list to be behind the verdict. */
    likelyCause: boolean;
}

export interface FindingsResult {
    measure: Measure;
    verdict: Verdict;
    answerable: Answerable;
    /** The threads that decide the tick, or the busiest ones where nothing ticks. */
    main: ProblemGroup | null;
    /** Other threads with a heavy load of their own. */
    others: ProblemGroup[];
    machine: MachineCause[];
    /** What this report cannot prove. */
    limits: string[];
}

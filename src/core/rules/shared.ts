import type { WaitKind } from '../classify/waits/classify.ts';

/**
 * A performance anti-pattern the profiler can catch.
 *
 * Independent signals:
 *   trace   a frame in the live stack. Strong, because it actually ran.
 *   wait    what a stuck thread was waiting for, read from its whole stack.
 *   source  a regex over the mapped source line. Locates and confirms it.
 *
 * A `trace` regex must match a class#method that GENUINELY appears in a JVM
 * stack trace. An invented-but-plausible class name is worse than no rule: it
 * never fires and quietly implies the check was performed.
 */
export interface Rule {
    id: string;
    title: string;
    /** 'jvm' | 'groovy' | 'paper' | 'minecraft' | 'gc' | ... */
    tags: string[];
    /** Matched against `${className}#${methodName}` of any frame in the hot stack. */
    trace?: RegExp;
    /** Matches every wait of this kind, whichever frames it ends in. */
    wait?: WaitKind;
    /** The trace match only counts when one of its callers also matches this. */
    under?: RegExp;
    /** The trace match only counts this many frames from the leaf, for rules about the frame itself. */
    maxDepth?: number;
    /** Matched against a single line of source text. */
    source?: RegExp;
    why: string;
    /** Changes nobody playing would notice. */
    fix: string;
    /** Changes that help too, but that players feel. Shown after `fix`, with what they do and how to go back. */
    gameplay?: { change: string; effect: string; undo: string };
    /** Attribution: a doc section, or the source of the claim. */
    guide: string;
}

/** The game loop of a server's tick and region threads. Work beneath one of these delays a tick. */
export const TICK_FRAME =
    /^net\.minecraft\.server\.MinecraftServer#(runServer|tickServer|tickChildren)$|^net\.minecraft\.server\.dedicated\.DedicatedServer#tickServer$|^net\.minecraft\.server\.level\.ServerLevel#tick$|^io\.papermc\.paper\.threadedregions\.(TickRegionScheduler\$RegionScheduleHandle#runTick|TickRegions\$ConcreteRegionTickHandle#tickRegion|RegionizedServer\$GlobalTickTickHandle#tickRegion)$/;

/** Calls that only throw, or log, once a thread-ownership check has failed. */
export const THROWN_OR_LOGGED = /^java\.lang\.(Throwable#(<init>|fillInStackTrace)|IllegalStateException#<init>)$|^(org\.slf4j\.|org\.apache\.logging\.log4j\.)/;

/** Lines that are commented out shouldn't fire source rules. */
export const SOURCE_LINE_COMMENT = /^\s*(\/\/|\*|\/\*)/;

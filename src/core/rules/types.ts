/**
 * What a performance rule is once its file has been read and checked.
 *
 * A rule explains a cost the profile already measured. It never creates one.
 *
 * @author Braydon (Rainnny)
 */
import type { WaitKind } from '../classify/waits/classify.ts';

/** A check against the name of a frame, written `class#method`. */
export interface FrameMatcher {
    test(name: string): boolean;
    /** True when only frames of native libraries can match, which not every profile holds. */
    nativeOnly: boolean;
}

/** A piece of source code. A text comes without its quotes. */
export interface CodeToken {
    kind: 'name' | 'text' | 'sign';
    value: string;
}

/** A place in a list of tokens, up to and without `end`. */
export interface CodeRange {
    start: number;
    end: number;
}

/** Finds the patterns of a rule in source code. */
export interface SourceMatcher {
    /** Whether a line of code has a pattern and nothing that excuses it. */
    test(line: string): boolean;
    /** False when no pattern can be in a file, which is quick to tell. */
    possibleIn(file: string): boolean;
    /** The first pattern in the tokens of one line. */
    onLine(tokens: CodeToken[]): CodeRange | null;
    /** All patterns in the tokens of one statement, where `...` stays within the brackets and the argument it is in. */
    inStatement(tokens: CodeToken[]): CodeRange[];
    /** Whether something in these tokens excuses a pattern. */
    excuses(tokens: CodeToken[]): boolean;
}

/** Server software a rule or a setting can be limited to. Forks count as the software they are built on. */
export const PLATFORMS = ['paper', 'folia', 'spigot', 'fabric', 'forge', 'neoforge', 'velocity', 'bungeecord'] as const;
export type Platform = (typeof PLATFORMS)[number];

/** Where a rule or a setting is true. */
export interface Applies {
    platforms: 'any' | Platform[];
    minecraft: VersionRange;
}

/** A range of Minecraft versions. */
export interface VersionRange {
    /** The range as it was written, e.g. `>=1.21.1 <26.4`, or `any`. */
    text: string;
    /** Null when the range has a limit but the version cannot be read. */
    includes(version: string | null): boolean | null;
}

/** A change that players feel, with what it does and how to go back. */
export interface Gameplay {
    change: string;
    effect: string;
    undo: string;
}

/** The two people who can act on a rule. At least one is always set. */
export interface Fixes {
    /** What someone who runs the server can do, without writing code. */
    owner: string | null;
    /** What someone who writes the plugin or mod can do. */
    developer: string | null;
}

/** Where a rule came from, so text by a stranger can be labelled as theirs. */
export interface Origin {
    /** False for a file the user added. */
    builtIn: boolean;
    /** The pack for a built-in rule, else the file name. */
    name: string;
}

/** Made-up stacks, the running method first, that a rule must and must not match. */
export interface Examples {
    match: string[][];
    miss: string[][];
}

/**
 * One thing that is known to make a server slow, and how to recognise it.
 *
 *   trace  a frame in the live stack. Strong, because it really ran.
 *   wait   what a stuck thread was waiting for, read from its whole stack.
 *   scan   a pattern in source code. Says where it occurs, not that it is slow.
 */
export interface Rule {
    id: string;
    title: string;
    tags: string[];
    applies: Applies;
    trace?: FrameMatcher;
    wait?: WaitKind;
    /** The trace only counts when one of its callers matches this. */
    under?: FrameMatcher;
    /** The trace only counts this many frames from the leaf, for rules about the frame itself. */
    maxDepth?: number;
    scan?: SourceMatcher;
    why: string;
    /** The fix for whoever can change the code, or the owner's when there is no other. */
    fix: string;
    fixes: Fixes;
    /** Changes that help too, but that players feel. */
    gameplay?: Gameplay;
    /** An https link that backs the rule up. */
    source: string;
    /** The day the rule was last checked against its source, as yyyy-mm-dd. */
    checked: string;
    origin: Origin;
    examples: Examples;
    /** Lines of code that `scan` must and must not match. */
    codeExamples: { match: string[]; miss: string[] };
}

/** A file of rules. */
export interface RulePack {
    name: string;
    about: string;
    /** Classes whose presence in a profile turns the pack on. Null means always on. */
    detect: FrameMatcher | null;
    rules: Rule[];
}

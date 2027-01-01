import { buildClassifier, type Owner } from '../classify/attribute.ts';
import { attributeFrames, ownerSelfTime, type AttributedFrame } from '../tree/blame.ts';
import { modelEnvironment, type Environment } from '../runtime/environment.ts';
import { activeByThread, splitTime, type ThreadTime, type TimeSplit } from '../classify/idle.ts';
import type { SourceLine, SourceLookup } from '../format/source.ts';
import type { Config, Model } from '../format/types.ts';
import { displayStack } from '../tree/calltree.ts';
import { hottest, splitWindows, windowInfos, type FrameRow, type Split, type WindowInfo } from '../tree/windows.ts';

/**
 * A hotspot is grouped by the method you would actually go and fix, NOT by the
 * hot leaf frame.
 *
 * One `lore.each { MiniMessage.format(...) }` shows up in the profile as several
 * distinct leaf frames (DefaultGroovyMethods#each, the synthetic closure's
 * doCall, MiniMessageImpl#deserialize). Reported separately they split one
 * problem across four rows and each looks small enough to ignore. They all blame
 * back to one method, so they get summed into one row against it. Running and
 * waiting stay apart, because they are fixed differently.
 */
export interface Hotspot {
    key: string;
    title: string;
    blame: { className: string; methodName: string; owner: Owner; viaClosure: boolean } | null;
    /** The note says what is not certain about the line. */
    location: { file: string; line: number; note: string | null } | null;
    repoPath: string | null;

    /** Whether this time was spent running or waiting. */
    state: AttributedFrame['state'];
    /** What it waited for, or null when running. */
    wait: AttributedFrame['wait'];

    /** Share of active time, 0..1. */
    share: number;
    selfTotal: number;
    msPerTick: number | null;

    lines: number[];
    threads: string[];
    /** The hot leaf frames that rolled up into this, biggest first. */
    contributors: Array<{ frame: string; share: number }>;
    stack: string[];
    source: SourceLine[];
}

export interface Analysis {
    model: Model;
    time: TimeSplit;
    /** Runtime facts the frame list cannot show. Null when spark sent no statistics. */
    environment: Environment | null;
    windows: WindowInfo[];
    split: Split;
    hot: Hotspot[];
    /** Everything attributable to code we own, ranked by self time. The micro-opt worklist. */
    ours: Hotspot[];
    oursShare: number;
    ownerShares: Array<{ owner: Owner; share: number }>;
    /** Active time per thread, biggest first. The complement to ownerShares. */
    threadTimes: ThreadTime[];
    threadCount: number;
}

interface Group {
    key: string;
    blame: Hotspot['blame'];
    blamed: AttributedFrame['blamed'];
    state: Hotspot['state'];
    wait: Hotspot['wait'];
    lines: Set<number>;
    threads: Set<string>;
    rows: FrameRow[];
    /** The contributor with the most time, whose stack is shown. */
    heaviest: AttributedFrame;
    topSelf: number;
    share: number;
}

function collapse(attributed: Map<string, AttributedFrame>, rows: FrameRow[]): Group[] {
    const groups = new Map<string, Group>();

    for (const row of rows) {
        const frame = attributed.get(row.key);
        if (!frame) continue;
        const key = `${frame.groupKey} ${frame.state} ${frame.wait}`;
        let group = groups.get(key);
        if (!group) {
            group = {
                key: frame.groupKey,
                blame: frame.blame,
                blamed: frame.blamed,
                state: frame.state,
                wait: frame.wait,
                lines: new Set(),
                threads: new Set(),
                rows: [],
                heaviest: frame,
                topSelf: 0,
                share: 0,
            };
            groups.set(key, group);
        }
        group.rows.push(row);
        group.share += row.share;
        for (const line of frame.blamed ? (frame.blamed.line ? [frame.blamed.line] : []) : frame.lines) group.lines.add(line);
        for (const thread of row.threads) group.threads.add(thread);

        // keep the stack of whichever contributor carries the most time
        if (row.selfTotal > group.topSelf) {
            group.topSelf = row.selfTotal;
            group.heaviest = frame;
            if (frame.blamed && (frame.blamed.line || !group.blamed?.line)) group.blamed = frame.blamed;
        }
    }

    return [...groups.values()];
}

async function toHotspot(lookup: SourceLookup, g: Group): Promise<Hotspot> {
    const sum = (pick: (row: FrameRow) => number) => g.rows.reduce((total, row) => total + pick(row), 0);
    const perTick = g.rows.map((row) => row.msPerTick).filter((value): value is number => value !== null);

    let location: Hotspot['location'] = null;
    let repoPath: string | null = null;
    let source: SourceLine[] = [];

    if (g.blamed) {
        const found = await lookup.locate(g.blamed);
        if (found) {
            const { file, line, note } = found;
            location = { file, line, note };
            repoPath = found.repoPath;
            source = await lookup.readAround(file, line, 5);
        }
    }

    return {
        key: g.key,
        title: g.blame ? `${g.blame.className}.${g.blame.methodName}` : g.key.replace('#', '.'),
        blame: g.blame,
        location,
        repoPath,
        state: g.state,
        wait: g.wait,
        share: g.share,
        selfTotal: sum((row) => row.selfTotal),
        // a sum that leaves rows out would pass for the whole
        msPerTick: perTick.length === g.rows.length ? perTick.reduce((total, value) => total + value, 0) : null,
        lines: [...g.lines].sort((a, b) => a - b),
        threads: [...g.threads],
        contributors: g.rows
            .map((row) => ({ frame: `${row.className}.${row.methodName}`, share: row.share }))
            .sort((a, b) => b.share - a.share),
        stack: displayStack(g.heaviest.thread, g.heaviest.node),
        source,
    };
}

export interface AnalyseOptions {
    limit?: number;
    badCount?: number;
    onlyOurs?: boolean;
    /** Include every frame we own, however small. The micro-optimisation pass. */
    micro?: boolean;
}

export async function analyse(
    model: Model,
    config: Config,
    lookup: SourceLookup,
    opts: AnalyseOptions = {},
): Promise<Analysis> {
    const limit = opts.limit ?? 12;
    const classifier = buildClassifier(config, model.classSources);
    const time = splitTime(model);
    const split = splitWindows(model, time, opts.badCount !== undefined ? { badCount: opts.badCount } : {});
    const all = windowInfos(model, time);

    // Per-node blame, once. Every section below reads from this, so a frame's
    // time is split across the methods that actually drove it instead of landing
    // wholesale on whichever call path happened to be heaviest. See blame.ts.
    const attributedList = attributeFrames(model, classifier);
    const attributed = new Map(attributedList.map((f) => [f.key, f]));
    // filtered before any cap, or platform frames crowd our own out of the list
    const owned = attributedList.filter((frame) => frame.blame !== null);

    // Rank on the cheap sums first. Source lookups are the expensive part, so
    // only the groups that survive the cap pay for them.
    const build = (frames: AttributedFrame[], frameCap: number, groupCap: number) => {
        const ranked = collapse(attributed, hottest(frames, all, frameCap))
            .sort((a, b) => b.share - a.share)
            .slice(0, groupCap);
        return Promise.all(ranked.map((group) => toHotspot(lookup, group)));
    };

    const hot = await build(opts.onlyOurs ? owned : attributedList, limit * 8, limit);
    // every frame we own, however small: the micro-optimisation worklist
    const ours = opts.micro ? await build(owned, owned.length, owned.length) : [];

    // shares are over ACTIVE time; idle is reported separately, not ranked
    const ownerShares = [...ownerSelfTime(model, classifier)]
        .map(([owner, self]) => ({ owner, share: time.active > 0 ? self / time.active : 0 }))
        .sort((a, b) => b.share - a.share);
    const oursShare = ownerShares.filter((o) => classifier.isOurs(o.owner)).reduce((a, o) => a + o.share, 0);

    return {
        model,
        time,
        environment: modelEnvironment(model),
        windows: all,
        split,
        hot,
        ours,
        oursShare,
        ownerShares,
        threadTimes: activeByThread(model),
        threadCount: model.threads.length,
    };
}

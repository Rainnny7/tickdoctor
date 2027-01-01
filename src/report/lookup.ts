/**
 * One plugin, method or minute of a report as text, for the command line and for an
 * agent. `name` quotes a name from the report the way the caller does.
 *
 * @author Braydon (Rainnny)
 */
import { startsText } from '../core/findings/render.ts';
import { clockText } from '../core/findings/wording.ts';
import type { Lookup, PathNode } from '../core/result/index.ts';

/** Quotes a name from the report. */
export type Quote = (text: string) => string;

const plain: Quote = (text) => text;
const share = (value: number): string => `${value >= 10 ? value.toFixed(0) : value.toFixed(1)}%`;
const millis = (value: number): string => `${value >= 10 ? value.toFixed(0) : value.toFixed(2)} ms`;

/** A tree of call paths, one line for each method, indented under the one it hangs from. */
export function pathLines(nodes: PathNode[], name: Quote, depth = 0): string[] {
    return nodes.flatMap(({ method, percent, ownPercent, skipped, calls }) => [
        `${' '.repeat(depth)}${share(percent)} ${name(method)}${ownPercent >= 1 ? ` (itself ${share(ownPercent)})` : ''}${skipped ? ` (${skipped} between left out)` : ''}`,
        ...pathLines(calls, name, depth + 1),
    ]);
}

/** What one plugin or method costs. `pathLimit` cuts each tree of call paths to that many lines. */
export function lookupText({ name: found, kind, version, groups, note }: Lookup, { name = plain, pathLimit = 20 } = {}): string {
    const out = [`${name(found)}${version ? ` ${name(version)}` : ''} (${kind})`];
    for (const group of groups) {
        const figures = [
            `${share(group.percent)} of its time with all that it calls`,
            group.msPerTick === null ? null : `${millis(group.msPerTick)} per tick`,
            group.samples === null ? null : `${Math.round(group.samples)} samples`,
        ].filter((figure) => figure !== null).join(', ');
        out.push('', `${group.title}: ${figures}`, group.problem === null ? '  Not in the list of problems.' : `  In the list as ${name(group.problem)}.`);
        if (group.starts) {
            out.push(...startsText(group.starts, name).map((line, i) => `  ${i === 0 ? 'starts: ' : 'top: '}${line}`));
        }
        if (group.paths) {
            for (const [label, tree] of [['Called by, read upwards', group.paths.above], ['What it calls', group.paths.below]] as const) {
                const lines = pathLines(tree, name);
                out.push(...(lines.length ? [`  ${label}:`, ...lines.slice(0, pathLimit).map((line) => `    ${line}`)] : []));
                if (lines.length > pathLimit) {
                    out.push(`    and ${lines.length - pathLimit} more lines`);
                }
            }
        }
    }
    if (!groups.length) {
        out.push('', 'It was not seen at work in this report.');
    }
    return [...out, ...(note === null ? [] : ['', note])].join('\n');
}

/** What a minute of a report holds, in the shape of the findings and of the result alike. */
export interface MinuteData {
    startedAt: number | string | null;
    costs: Array<{ problem: string; percent: number; usualPercent: number; ms: number }>;
    unusual: Array<{ name: string; plugin: string | null; ms: number; usualMs: number; suspect: boolean }>;
    text: string | null;
}

/** What one minute spent its time on. `titleOf` names a problem by its id. */
export function minuteLines({ startedAt, costs, unusual, text }: MinuteData, titleOf: (id: string) => string, name: Quote = plain): string[] {
    return [
        `Minute from ${startedAt === null ? 'an unknown time' : `${clockText(startedAt)} UTC`}`,
        ...(text === null ? [] : [text]),
        ...(costs.length ? ['', 'Where the busy time of this minute went (other minutes in brackets)', ...costs.map((cost) =>
            `  ${share(cost.percent)} (${share(cost.usualPercent)})  ${millis(cost.ms)}  ${titleOf(cost.problem)}`)] : []),
        ...(unusual.length ? ['', 'Ran almost only in this minute', ...unusual.map((work) =>
            `  ${name(work.name)}${work.plugin === null ? '' : ` of ${name(work.plugin)}`}: ${millis(work.ms)}, usually ${millis(work.usualMs)}${work.suspect ? '. Long enough to be the long tick, which is no proof' : ''}`)] : []),
        ...(costs.length || unusual.length || text !== null ? [] : ['', 'Nothing stands out in it.']),
    ];
}

/** The minute at a time of day such as `9:05` or `21:04`, in UTC. Several when the recording is longer than a day. */
export function minutesAt<T extends { startedAt: number | string | null }>(minutes: T[], time: string): T[] {
    const wanted = /^(\d{1,2}):(\d{2})$/.exec(time.trim());
    if (!wanted || Number(wanted[1]) > 23 || Number(wanted[2]) > 59) {
        throw new Error(`a minute is named by its time in UTC, such as 21:04, not "${time.slice(0, 20)}"`);
    }
    const clock = `${wanted[1]!.padStart(2, '0')}:${wanted[2]}`;
    return minutes.filter(({ startedAt }) => startedAt !== null && clockText(startedAt) === clock);
}

/** Why no minute was found, with the times there are. */
export function noMinute(minutes: Array<{ startedAt: number | string | null }>, time: string): string {
    const known = minutes.flatMap(({ startedAt }) => (startedAt === null ? [] : [clockText(startedAt)]));
    return known.length
        ? `this report has no minute at ${time} UTC. It has ${known.length}, from ${known[0]} to ${known.at(-1)}`
        : 'this report does not tell its minutes apart, so no single one can be shown';
}

/** The problems of a report with the numbers and ids `--explain` and `explain_problem` take. Only the first group is numbered. */
export function problemList(main: Array<{ id: string; title: string }>, others: Array<{ id: string; title: string }> = []): string {
    return [
        ...main.map(({ id, title }, i) => `  ${i + 1}. ${title}  (${id})`),
        ...others.map(({ id, title }) => `  -  ${title}  (${id})`),
    ].join('\n');
}

/** What `look_up` and `--find` say when nothing has the name, with some of the names there are. */
export function noSuchName(wanted: string, names: Array<{ name: string; kind: string }>, name: Quote = plain): string {
    const some = names.slice(0, 15).map((known) => `\n  ${name(known.name)} (${known.kind})`).join('');
    return some
        ? `this report has no plugin or method called "${wanted.slice(0, 100)}". The largest it has:${some}`
        : 'there is nothing to look up in this report: it is a saved result, a heap summary or a health report, or it recorded too little';
}

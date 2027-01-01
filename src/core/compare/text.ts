/**
 * The parts of a comparison in words, for the terminal and for agents.
 *
 * @author Braydon (Rainnny)
 */
import type { BeforeAfter, Change, Comparison, MethodChange, ProblemChange } from '../result/types.ts';
import { shortName } from '../tree/names.ts';
import { TARGET_TICK_RATE } from './changes.ts';
import { amount, ONE_SIDE_ONLY } from './judge.ts';

/** One line of the answer. */
export interface AnswerLine {
    text: string;
    /** The problem it is about. Null for the server and for several problems at once. */
    id: string | null;
    /** What belongs to it, such as the methods of a plugin. */
    under: string[];
}

export interface AnswerPart {
    heading: string;
    lines: AnswerLine[];
}

type Quote = (text: string) => string;
type Judged = ProblemChange | MethodChange;

/** Shown one by one where nothing is proven. The rest is in the data. */
const LARGEST_SHOWN = 8;
const METHODS_SHOWN = 3;

const OUTCOMES: Record<ProblemChange['status'], string> = {
    'fixed': 'is fixed', 'better': 'costs less', 'worse': 'costs more', 'new': 'is new', 'unchanged': 'costs about the same', 'cannot-tell': 'cannot be told',
};
const WAITS: Record<NonNullable<MethodChange['waitsFor']>, string> = {
    'chunk': 'chunks', 'future': 'another thread', 'database': 'a database', 'network': 'the network', 'file': 'files', 'other-wait': 'something', 'unclear-wait': 'something unknown',
};

const isProven = ({ status }: Judged): boolean => status !== 'cannot-tell' && status !== 'unchanged';
const line = (text: string, id: string | null = null, under: string[] = []): AnswerLine => ({ text, id, under });

/** What it cost on both sides, such as "3.50 ms per tick to 0". */
function movedText({ cost: { before, after } }: Judged, unit: ProblemChange['unit']): string {
    const value = (one: number | null): string => (one === null ? 'not listed' : one === 0 ? '0' : amount(one));
    return `${value(before)}${before === null ? '' : ` ${unit}`} to ${value(after)}`;
}

function methodName({ method, waitsFor }: MethodChange, quote: Quote): string {
    if (method === null) {
        return `all its waiting for ${WAITS[waitsFor!]} together`;
    }
    return `${quote(shortName(method))}${waitsFor ? ` waiting for ${WAITS[waitsFor]}` : ''}`;
}

/** What it would take to prove a change that chance may still explain. */
const neededText = ({ recordingsNeeded, clearlyBelow }: Judged): string =>
    (recordingsNeeded !== null ? `about ${recordingsNeeded} recordings on each side would prove this much`
        : clearlyBelow !== null ? `a fall is proven below ${amount(clearlyBelow)}` : 'too little to prove');

/** A problem with something proven about it, or about one of its methods. */
function provenLine(problem: ProblemChange, quote: Quote): AnswerLine {
    const { title, status, unit, id } = problem;
    const methods = problem.methods.filter(isProven);
    const told = methods.map((method) => `${methodName(method, quote)} ${OUTCOMES[method.status]} (${movedText(method, unit)})`);
    if (isProven(problem)) {
        return line(`${title} ${OUTCOMES[status]} (${movedText(problem, unit)})`, id, told);
    }
    const moved = movedText(problem, unit);
    const whole = status === 'unchanged' ? `${title} as a whole ${OUTCOMES.unchanged} (${moved})` : `${title} as a whole: ${moved}, which proves nothing by itself`;
    return line(`${title}: ${told[0]}`, id, [...told.slice(1), whole]);
}

/** How far one cost moved that nothing is proven about. */
function openLine(problem: ProblemChange, quote: Quote): AnswerLine {
    const text = (judged: Judged, name: string): string => `${name}: ${movedText(judged, problem.unit)}, ${neededText(judged)}`;
    const methods = problem.methods.filter(({ recordingsNeeded }) => recordingsNeeded !== null).slice(0, METHODS_SHOWN);
    return line(text(problem, problem.title), problem.id, methods.map((method) => text(method, methodName(method, quote))));
}

/** The costs without a proof. Alone they are told in full, and beside something proven they are short. */
function openLines(problems: ProblemChange[], short: boolean, quote: Quote): AnswerLine[] {
    const small = problems.filter(({ reason }) => reason === 'small').length;
    const chance = problems.filter(({ reason }) => reason === 'chance');
    const out: AnswerLine[] = [];
    if (chance.length && short) {
        out.push(line(`Within chance: ${chance.map((problem) => `${problem.title} (${movedText(problem, problem.unit)})`).join('; ')}`));
    } else {
        out.push(...chance.slice(0, LARGEST_SHOWN).map((problem) => openLine(problem, quote)));
        if (chance.length > LARGEST_SHOWN) {
            out.push(line(`and ${chance.length - LARGEST_SHOWN} smaller ones`));
        }
    }
    // problems with one reason share its sentence
    const others = new Map<string, ProblemChange[]>();
    for (const problem of problems.filter(({ reason }) => reason !== 'chance' && reason !== 'small')) {
        others.set(problem.text, [...(others.get(problem.text) ?? []), problem]);
    }
    for (const [text, same] of others) {
        out.push(line(`${same.map((problem) => `${problem.title} (${movedText(problem, problem.unit)})`).join('; ')}: ${text}`));
    }
    if (small) {
        out.push(line(`${small} more ${small === 1 ? 'is' : 'are'} too small on both sides to matter`));
    }
    return out;
}

/** Whether the software or the machine differs, which a move explains as well as a second server. */
function otherServer({ changes }: Comparison): AnswerLine[] {
    const differing = changes.flatMap(({ what }) => (what === 'server-software' || what === 'processor' ? [WHAT[what]] : []));
    return differing.length ? [line(`The ${differing.join(' and the ')} ${differing.length > 1 ? 'are' : 'is'} not the same on both sides. If these are two servers, this shows how they differ, and not what a change did.`)] : [];
}

const onOneSide = ({ text }: ProblemChange): boolean => text === ONE_SIDE_ONLY.removed || text === ONE_SIDE_ONLY.added;

/** What only one side has installed. Its cost is told, and nothing is claimed about it. */
function oneSideLines(problems: ProblemChange[]): AnswerLine[] {
    return problems.map((problem) => line(`${problem.title} (${movedText(problem, problem.unit)}): not installed in the reports from ${problem.text === ONE_SIDE_ONLY.removed ? 'after' : 'before'}`, problem.id));
}

/** The answer in the order an owner needs it: what is proven, then the figures, then what is open. */
export function answerParts(comparison: Comparison, quote: Quote): AnswerPart[] {
    const { server, problems } = comparison;
    if (!server) {
        return [];
    }
    const serverProven = server.status === 'better' || server.status === 'worse';
    const proven = problems.filter((problem) => isProven(problem) || problem.methods.some(isProven));
    const same = problems.filter((problem) => problem.status === 'unchanged' && !proven.includes(problem));
    const oneSide = problems.filter(onOneSide);
    const open = problems.filter((problem) => problem.status === 'cannot-tell' && !proven.includes(problem) && !oneSide.includes(problem));
    const some = serverProven || proven.length > 0;
    const parts: AnswerPart[] = [
        { heading: 'These may be different servers', lines: otherServer(comparison) },
        some
            ? { heading: 'Proven', lines: [...(serverProven ? [line(`Server: ${server.text}`)] : []), ...proven.map((problem) => provenLine(problem, quote))] }
            : { heading: 'Result', lines: [line(same.length || server.status === 'unchanged' ? 'Nothing got better or worse by more than chance explains.' : 'These reports prove no change, for better or worse.')] },
        { heading: 'The server as a whole', lines: [...(serverProven ? [] : [line(server.text)]), ...figuresText(comparison).map((text) => line(text))] },
        { heading: 'About the same', lines: same.map((problem) => line(`${problem.title} (${movedText(problem, problem.unit)})`, problem.id)) },
        { heading: 'Installed on one side only, which proves nothing', lines: oneSideLines(oneSide) },
        { heading: proven.length ? 'Cannot be told' : 'How far the largest costs moved, which can be chance', lines: openLines(open, proven.length > 0, quote) },
    ];
    return parts.filter(({ lines }) => lines.length);
}

const both = ({ before, after }: BeforeAfter, show: (value: number) => string): string =>
    `${before === null ? 'unknown' : show(before)} before, ${after === null ? 'unknown' : show(after)} after`;

/** The figures of the server beside the one that was judged. */
function figuresText({ server, load, changes }: Comparison): string[] {
    const target = changes.find(({ what, name }) => what === 'setting' && name === TARGET_TICK_RATE);
    const known = ({ before, after }: BeforeAfter): boolean => before !== null || after !== null;
    const count = (value: number): string => value.toFixed(value < 10 && !Number.isInteger(value) ? 1 : 0);
    const figures: Array<[name: string, figure: BeforeAfter | undefined, show: (value: number) => string]> = [
        ['95% of ticks took less than', server?.p95Ms, (value) => `${amount(value)} ms`],
        ['Slow ticks per 10 minutes', server?.judgedBy === 'slow-ticks' ? undefined : server?.slowTicksPer10Minutes, count],
        ['Threads waited for locks, each second', server?.lockWaitMsPerSecond, (value) => `${amount(value)} ms`],
        ['Players on average', load?.players, count],
        ['Entities on average', load?.entities, count],
        ['Loaded chunks on average', load?.chunks, count],
    ];
    const tps = server && known(server.tps) ? [`TPS in the last minute: ${target
        ? `${server.tps.before?.toFixed(1) ?? 'unknown'} of ${String(target.before)} before, ${server.tps.after?.toFixed(1) ?? 'unknown'} of ${String(target.after)} after`
        : both(server.tps, (value) => value.toFixed(1))}`] : [];
    return [...tps, ...figures.flatMap(([name, figure, show]) => (figure && known(figure) ? [`${name}: ${both(figure, show)}`] : []))];
}

const WHAT: Record<Change['what'], string> = {
    'server-software': 'server software',
    'server-version': 'server version',
    'minecraft-version': 'Minecraft version',
    'processor': 'processor',
    'processor-threads': 'processor threads',
    'java-version': 'Java version',
    'collector': 'garbage collector',
    'maximum-heap': 'maximum heap',
    'memory-flag': 'memory flag',
    'plugin': 'plugin or mod',
    'setting': 'setting',
};

/** One change without judgement. `quote` marks what came from the report. */
export function changeText({ what, kind, name, setting, world, before, after, newer }: Change, quote: (text: string) => string): string {
    const value = (given: Change['before']): string =>
        (given === null ? 'no version' : what === 'maximum-heap' ? `${(Number(given) / 1024 ** 3).toFixed(1)} GB` : typeof given === 'string' ? quote(given) : String(given));
    if (what === 'memory-flag') {
        return kind === 'changed' ? `memory flag ${value(before)} became ${value(after)}` : `memory flag ${value(kind === 'added' ? after : before)} ${kind}`;
    }
    const subject = [WHAT[what], ...(name !== null ? [quote(name)] : setting !== null ? [setting] : []), ...(world !== null ? [`in ${quote(world)}`] : [])].join(' ');
    if (kind !== 'changed') {
        const version = kind === 'added' ? after : before;
        return `${subject} ${kind}${version === null ? '' : ` (${value(version)})`}`;
    }
    return `${subject}: ${value(before)} -> ${value(after)}${newer === null ? '' : newer ? ' (newer)' : ' (older)'}`;
}

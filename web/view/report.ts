/**
 * A judged report: the verdict, what to fix first, and everything else the result
 * holds, the less important parts closed.
 *
 * @author Braydon (Rainnny)
 */
import { ONE_MOMENT, placeText, typesText } from '../../src/core/findings/places/index.ts';
import { SUMS_RANK_LOWER, sumsRankLower, unitText } from '../../src/core/findings/wording.ts';
import type { Capture, Findings, MachineCause, ProblemGroup, ReportResult, Verdict, VerdictNumbers } from '../../src/core/result/types.ts';
import { minutesChart } from './chart.ts';
import { command, copyButton } from './copy.ts';
import { detailsView, runtimeView } from './details.ts';
import { fold, h, list, prose, section, type Child } from './dom.ts';
import { bytes, count, duration, moment, ms, percent, plural } from './format.ts';
import { headline } from './headline.ts';
import { heapView } from './heap.ts';
import type { Severity } from './icons.ts';
import { problemView, sentence, settingChange, type Context } from './problem.ts';

const KINDS: Record<ReportResult['report']['kind'], string> = {
    'time': 'Profile', 'lock-wait': 'Profile of waiting for locks', 'allocation': 'Profile of allocated memory', 'heap': 'Heap summary', 'health': 'Health report', 'unknown': 'Profile of an unknown kind',
};

/** The verdict in one or two words. */
function levelOf({ level, pattern }: Verdict): { severity: Severity; word: string } {
    switch (level) {
        case 'healthy': return { severity: 'good', word: 'Healthy' };
        case 'spikes': return { severity: 'warning', word: pattern?.kind === 'once' ? 'One freeze' : 'Lag spikes' };
        case 'problem': return { severity: 'warning', word: 'Problem' };
        case 'overloaded': return { severity: 'bad', word: 'Overloaded' };
        case 'unknown': return { severity: 'unknown', word: 'Cannot tell' };
    }
}

/** The headline without the word that already stands above it in large letters. */
function withoutWord(text: string, word: string): string {
    const rest = text.startsWith(`${word}: `) ? text.slice(word.length + 2) : text;
    return `${rest.charAt(0).toUpperCase()}${rest.slice(1)}`;
}

/** Reasons that only say again what the row of figures shows. */
const IN_FIGURES = /^[\d.]+ ticks per second, target \d+$|^a normal tick takes .* \(limit \d+ ms\)$/;

const capture = (next: Capture | null): Child => next && h('div', { class: 'next' }, h('p', {}, prose(next.why)), command(next.command));

function numbers({ tps1m, tps5m, targetTps, medianMs, p95Ms, maxMs, worstWindowMs, idealMs }: VerdictNumbers): Child {
    // the longer average first, like the verdict
    const tps = tps5m ?? tps1m;
    const slowest = Math.max(maxMs ?? 0, worstWindowMs ?? 0);
    const figures: Array<[string, string, string] | false> = [
        tps !== null && ['Ticks per second', tps.toFixed(1), targetTps !== null ? `${targetTps} is the target` : ''],
        medianMs !== null && ['A normal tick', ms(medianMs), idealMs !== null ? `may take ${idealMs} ms` : ''],
        p95Ms !== null && ['Slow ticks', ms(p95Ms), '1 in 20 takes longer'],
        slowest > 0 && ['Slowest tick', ms(slowest), ''],
    ];
    const known = figures.filter((figure) => figure !== false);
    return known.length > 0 && h('dl', { class: 'figures' }, known.map(([name, value, note]) => h('div', {}, h('dt', {}, name), h('dd', {}, h('strong', {}, value), note && h('small', {}, note)))));
}

function causes(machine: MachineCause[]): Child {
    return machine.length > 0 && h('ul', { class: 'causes' }, machine.map(({ title, detail, advice }) => h('li', {}, h('strong', {}, prose(title)), h('p', {}, prose(detail), ' ', prose(advice)))));
}

/** A ranked group of threads. */
export function groupView(group: ProblemGroup, context: Context, openFirst: boolean): Child {
    const { id, threadCount, problems, unexplained, notes, averageBusyThreads } = group;
    const largest = unexplained.largest.filter(({ percent: share }) => share >= 0.5);
    return [
        h('p', { class: 'quiet' }, `In % ${unitText(id, threadCount, context.measure, context.proxy)}`,
            averageBusyThreads !== null && id !== 'tick' && `, ${averageBusyThreads < 0.05 ? 'less than 0.1' : averageBusyThreads.toFixed(1)} busy on average`, '.'),
        h('div', { class: 'problems' }, problems.map((problem, i) => problemView(problem, i + 1, group, context, openFirst && i === 0))),
        unexplained.percent >= 0.1 && h('p', { class: 'quiet' }, `${percent(unexplained.percent)} is not listed: many small costs`, largest.length > 0 && [', the largest ', largest.map(({ name, percent: share }, i) => [i > 0 && ', ', h('code', {}, name), ` ${percent(share)}`])], '.'),
        sumsRankLower(problems) && h('p', { class: 'quiet' }, SUMS_RANK_LOWER),
        notes.map((note) => h('p', { class: 'quiet' }, prose(note))),
    ];
}

function slowdownView({ slowdown }: Findings): Child {
    return slowdown && [h('p', {}, prose(slowdown.text)), list([...slowdown.costs, ...slowdown.figures].map(({ text }) => text))];
}

function findingsView(findings: Findings, result: ReportResult, context: Context): Child {
    const { verdict, suspect, machine, answerable, main, others, capacity, limits } = findings;
    const likely = machine.filter(({ likelyCause }) => likelyCause);
    const possible = machine.filter(({ likelyCause }) => !likelyCause);
    const { severity, word } = levelOf(verdict);
    const chart = result.details && minutesChart(result.details.minutes, verdict.numbers.idealMs, verdict.numbers.targetTps);
    return [
        h('div', { class: 'verdict' },
            headline(severity, word, withoutWord(verdict.headline, word)),
            numbers(verdict.numbers),
            list(verdict.reasons.filter((reason) => !IN_FIGURES.test(reason)).map(sentence)),
            suspect && h('p', {}, prose(suspect.text)),
            capture(verdict.capture)),
        section(main?.problems.length ? 'More likely the cause than anything in the list below' : 'Likely the cause', causes(likely)),
        !answerable.ok && result.report.kind !== 'health' && section('Nothing could be ranked', answerable.message !== null && h('p', {}, prose(answerable.message)), capture(answerable.capture)),
        !answerable.ok && result.report.kind === 'health' && section('What to record next', answerable.message !== null && h('p', {}, prose(answerable.message)), capture(answerable.capture)),
        answerable.ok && main && section(main.title, groupView(main, context, verdict.level !== 'healthy')),
        section('Over time', chart, slowdownView(findings)),
        section('How many players it can hold', capacity && h('p', {}, prose(capacity.text))),
        others.map((group) => fold([h('h2', {}, group.title), h('small', {}, `${plural(group.problems.length, 'cost')} of threads beside the main ones`)], () => groupView(group, context, false), 'fold large')),
        section('Also worth knowing', causes(possible)),
        section('What this report cannot prove', list(limits)),
    ];
}

function besideView({ health, entities, worthChecking, overlaps, report }: ReportResult): Child {
    return [
        section('Beside the tick', health && health.concerns.length > 0 && h('ul', { class: 'causes' }, health.concerns.map(({ title, advice }) => h('li', {}, h('strong', {}, title), h('p', {}, advice))))),
        entities && section('Entities',
            h('p', {}, `${count(entities.total)} in ${plural(entities.chunks, 'chunk')}: `, prose(typesText(entities.types, 5, entities.typeCount)), '.'),
            entities.places.length > 0 && [h('h3', {}, 'Crowded places'), list(entities.places.map((place) => placeText(place, place.typeCount)))],
            entities.places.length === 0 && report.kind === 'health' && h('p', {}, 'No place stands out.'),
            h('p', { class: 'quiet' }, report.kind === 'health' ? entities.note : ONE_MOMENT, entities.places.length > 0 && ' A health report cannot say whether these places cost time.')),
        section('Worth checking', worthChecking.length > 0 && [h('p', { class: 'quiet' }, 'Settings that ask for far more work than the default. Nothing proves that they cost anything here.'), worthChecking.map(settingChange)]),
        section('Plugins or mods that do the same job', list(overlaps.map(({ text }) => text))),
    ];
}

const UNCHECKED: Record<string, string> = {
    'wrong platform': 'are for other server software', 'platform unknown': 'need to know the server software, which the report does not say', 'version not covered': 'are for other versions',
    'version unknown': 'need to know the version, which the report does not say', 'native frames missing': 'need a recording made on Linux or macOS', 'names not readable': 'need readable names, which this report lacks',
    'no waits in an allocation profile': 'are about waiting, which a profile of memory does not record', 'only visible in source code': 'can only be seen in source code',
};

/** What became of the known causes. */
function rulesView({ rules }: ReportResult): Child {
    return rules && fold('What was checked', () => [
        h('p', {}, `${plural(rules.found.length, 'known cause')} found, and ${rules.notFoundCount} looked for but not found.`),
        rules.couldNotCheck.length > 0 && [h('p', {}, 'Not looked for:'), h('ul', {}, rules.couldNotCheck.map(({ reason, ids }) => h('li', {}, `${ids.length} ${UNCHECKED[reason]}`)))],
    ]);
}

/** One line on what the report is of. */
function aboutText({ report, runtime }: ReportResult): Child {
    const { platform, players, durationMs, startedAt, kind } = report;
    const name = platform?.brand ?? platform?.name;
    const people = players ?? runtime?.playerCount ?? null;
    return [
        KINDS[kind],
        name && [' of ', h('strong', {}, name), platform!.minecraftVersion !== null && platform!.type !== 'proxy' && ` ${platform!.minecraftVersion}`],
        durationMs !== null && durationMs > 0 && `, ${duration(durationMs)} long`,
        people !== null && `, ${plural(Math.round(people), 'player')}`,
        startedAt !== null && `, ${moment(startedAt)}`,
        report.slowTicksOverMs !== null && `. Only ticks over ${report.slowTicksOverMs} ms were recorded${report.slowTicks !== null ? `: ${count(report.slowTicks)}` : ''}`,
    ];
}

export interface ReportSource {
    result: ReportResult;
    /** Everything the report says, for an agent. */
    task: string;
    /** The link that opens it here. Null for a file. */
    link: string | null;
    pathsOf: Context['pathsOf'];
}

/** The page of one report. */
export function reportView({ result, task, link, pathsOf }: ReportSource): HTMLElement {
    const { findings, heap, health, report } = result;
    const measure = report.kind === 'allocation' || report.kind === 'lock-wait' ? report.kind : 'time';
    const context: Context = { measure, proxy: report.platform?.type === 'proxy', pathsOf };
    const disk = health?.disk;
    return h('article', {},
        h('div', { class: 'about' },
            h('p', {}, aboutText(result)),
            h('div', { class: 'actions' }, link !== null && copyButton('Copy link to share', () => link), copyButton('Copy all for an AI agent', () => task)),
            h('p', { class: 'quiet' }, link !== null
                ? `Whoever opens the link sees this page${heap ? '' : ', with world names and the coordinates of crowded places'}.`
                : 'This is a file, so it has no link to share. It never left your computer.')),
        findings && findingsView(findings, result, context),
        heap && heapView(heap),
        besideView(result),
        section('More about this report',
            rulesView(result),
            runtimeView(result, disk ? `${bytes(disk.usedBytes)} of ${bytes(disk.totalBytes)} (${percent(disk.usedPercent)})` : null),
            detailsView(result)));
}

/**
 * The page of one report: the verdict, what costs time, when it was slow, and
 * everything else the result holds, the less important parts closed.
 *
 * On a wide screen the figures and the charts stand beside the causes and stay in
 * sight. On a narrow one the charts follow the causes.
 *
 * @author Braydon (Rainnny)
 */
import type { Findings, ReportResult } from '../../../src/core/result/types.ts';
import { SAVED_FILE_NOTICE } from '../../../src/report/saved.ts';
import type { Questions } from '../../worker/job.ts';
import { fold, h, list, prose, section, type Child } from '../dom.ts';
import { bytes, percent, plural } from '../format.ts';
import { barView, type BarOptions } from './bar.ts';
import { besideView } from './beside.ts';
import { groupView, machineView } from './causes.ts';
import type { Context } from './context.ts';
import { exploreView } from './explore.ts';
import { figuresView } from './figures.ts';
import { heapView } from './heap.ts';
import { inLocalTime } from './local.ts';
import { codeView, hasSetup, setupText, setupView } from './setup.ts';
import { timeView } from './time.ts';
import { captureView, verdictView, whatNow } from './verdict.ts';

const UNCHECKED: Record<string, string> = {
    'wrong platform': 'are for other server software', 'platform unknown': 'need to know the server software, which the report does not say', 'version not covered': 'are for other versions',
    'version unknown': 'need to know the version, which the report does not say', 'native frames missing': 'need a recording made on Linux or macOS', 'names not readable': 'need readable names, which this report lacks',
    'no waits in an allocation profile': 'are about waiting, which a profile of memory does not record', 'only visible in source code': 'can only be seen in source code',
};

/** A closed part with a title of its own and a line on what is in it. */
const closed = (title: string, about: string, make: () => Child): HTMLElement => fold([h('h2', {}, title), h('small', {}, about)], make, 'fold large');

/** What became of the known causes. */
function rulesView({ rules }: ReportResult): Child {
    return rules && [
        h('h3', {}, 'What was checked'),
        h('p', {}, `${plural(rules.found.length, 'known cause')} found, and ${rules.notFoundCount} looked for but not found.`),
        rules.couldNotCheck.length > 0 && [h('p', {}, 'Not looked for:'), h('ul', {}, rules.couldNotCheck.map(({ reason, ids }) => h('li', {}, `${ids.length} ${UNCHECKED[reason]}`)))],
    ];
}

/** Said instead of a list when too little was recorded for one. */
function unansweredView(findings: Findings, kind: ReportResult['report']['kind']): Child {
    const { ok, message, capture } = findings.answerable;
    return !ok && section(kind === 'health' ? 'What to record next' : 'Nothing could be ranked',
        message !== null && h('p', {}, prose(message)), capture?.command !== whatNow(findings)?.command && captureView(capture));
}

/** What a page is made from. */
export interface ReportSource extends BarOptions {
    result: ReportResult;
    /** A result someone saved, so that its text is not TickDoctor's own. */
    savedFile: boolean;
    /** The report that comes with the page. */
    example: boolean;
    questions: Questions;
}

const wide = window.matchMedia('(min-width: 75rem)');
/** Puts the charts of the report that was made last where they belong. */
let arrange: () => void = () => undefined;
wide.addEventListener('change', () => arrange());

/** The page of one report. */
export function reportView({ result: judged, savedFile, example, questions, ...bar }: ReportSource): HTMLElement {
    const result = inLocalTime(judged, judged.report.startedAt);
    const { findings, heap, health, report, details, allocation, rules } = result;
    const context: Context = {
        measure: report.kind === 'allocation' || report.kind === 'lock-wait' ? report.kind : 'time',
        host: report.platform?.type === 'proxy' ? 'proxy' : report.platform?.type === 'client' ? 'game' : 'server',
        notice: savedFile ? SAVED_FILE_NOTICE : null,
        healthy: findings?.verdict.level === 'healthy',
        questions, rows: new Map(),
    };
    const likely = (findings?.machine ?? []).filter(({ likelyCause }) => likelyCause);
    const main = findings?.answerable.ok ? findings.main : null;
    // made first, so that every other part can lead to their rows
    const causes = h('div', { class: 'causes-part' },
        section(main?.problems.length ? 'More likely the cause than anything in the list below' : 'Likely the cause', machineView(likely)),
        findings && unansweredView(findings, report.kind),
        main && section(main.title, groupView(main, context, true)));
    const time = findings && timeView(result, context);
    const aside = h('div', { class: 'aside' }, findings && figuresView(result, findings.verdict));
    const limits = findings?.limits ?? [];
    const disk = health?.disk;
    const rest = h('div', { class: 'rest' },
        causes,
        findings?.others.map((group) => closed(group.title, `${plural(group.problems.length, 'cost')} of threads beside the main ones`, () => groupView(group, context))),
        besideView(result),
        !savedFile && findings && report.kind !== 'health' && exploreView(context),
        hasSetup(result) && closed('Server setup', setupText(result), () => setupView(result, disk ? `${bytes(disk.usedBytes)} of ${bytes(disk.totalBytes)} (${percent(disk.usedPercent)})` : null)),
        (details || allocation) && closed('Code', details ? 'Threads, whose code ran, and the most expensive methods' : 'Whose code allocated memory, and where', () => codeView(result)),
        (limits.length > 0 || rules) && closed('Limits, and what was checked', limits.length ? `${plural(limits.length, 'thing')} this report cannot prove` : 'Which known causes were looked for', () => [
            limits.length > 0 && [h('h3', {}, 'What this report cannot prove'), list(limits)], rulesView(result)]));
    arrange = (): void => {
        if (time && wide.matches) {
            aside.append(time);
        } else if (time) {
            causes.after(time);
        }
    };
    arrange();
    return h('article', { class: 'report' },
        barView(result, bar),
        example && h('p', { class: 'notice' }, h('strong', {}, 'This is a made-up example.'), ' The server, its plugins and every number in it are invented, to show what this page does with a report.'),
        context.notice !== null && h('p', { class: 'notice' }, context.notice),
        h('div', { class: aside.childElementCount ? 'columns-two' : 'columns-one' },
            findings && verdictView(findings, context),
            heap && heapView(heap),
            aside.childElementCount > 0 && aside,
            rest));
}

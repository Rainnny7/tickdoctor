/**
 * The answers of the tools as text for an agent: the same facts as the structured
 * answer, in fewer tokens.
 *
 * Text copied from the report stands in backticks, which it cannot contain itself.
 *
 * @author Braydon (Rainnny)
 */
import { answerParts, changeText } from '../core/compare/text.ts';
import type { Comparison, Diagnosis, Explanation, HistoryAnswer, Part, PathNode, PathsAnswer, ReportText } from '../core/result/index.ts';
import { amount, CAUTION, diagnosisText, KINDS, percent, quote } from '../report/diagnosis.ts';

const parts = (list: Part[]): string => list.map(({ name, percentOfProblem }) => `${quote(name)} ${percent(percentOfProblem)}`).join(', ');

/** The answer of `diagnose`, with the tools to go on with. */
export const diagnoseText = (diagnosis: Diagnosis): string => (diagnosis.groups.length
    ? `${diagnosisText(diagnosis)}\n\nNext: explain_problem with an id for the whole task (evidence, exact settings, steps, how to check the fix), call_paths for who calls it and what it does.`
    : diagnosisText(diagnosis));

/** The answer of `explain_problem`: the task, and the evidence that is not in it. */
export function explanationText({ notice, group, problem }: Explanation): string {
    const { evidence, developer } = problem;
    const more: string[] = [];
    // the developer's part names them already
    if (evidence.callers.length && !developer) {
        more.push(`- ${problem.kind === 'plugin' ? 'led to by' : 'called by'}: ${parts(evidence.callers)}`);
    }
    if (evidence.samples !== null) {
        more.push(`- ${Math.round(evidence.samples)} samples`);
    }
    if (evidence.minutes) {
        const { present, of, lowestPercent, highestPercent } = evidence.minutes;
        more.push(`- present in ${present} of ${of} minutes, ${percent(lowestPercent)} to ${percent(highestPercent)} of the group`);
    }
    return [...(notice !== null ? [notice, ''] : []), `Problem ${quote(problem.id)} in the group "${group}"`, '', problem.brief, ...(more.length ? ['', 'MORE EVIDENCE', ...more] : [])].join('\n');
}

function tree(nodes: PathNode[], depth = 0): string[] {
    return nodes.flatMap(({ method, percent: share, ownPercent, skipped, calls }) => [
        `${' '.repeat(depth)}${percent(share)} ${quote(method)}${ownPercent >= 1 ? ` (itself ${percent(ownPercent)})` : ''}${skipped ? ` (${skipped} between left out)` : ''}`,
        ...tree(calls, depth + 1),
    ]);
}

/** The answer of `call_paths`. */
export function pathsText({ problem, title, onlyWaiting, paths }: PathsAnswer): string {
    const { above, below, cut, insideLock } = paths;
    const out = [
        CAUTION,
        `${title} (${quote(problem)}), in % of the problem`,
        '',
        'Callers. Each line was called by the line indented below it:',
        ...(above.length ? tree(above) : ['none recorded, it starts the thread']),
        '',
        'What it does. Each line called the lines indented below it:',
        ...tree(below),
        '',
        `Cut: ${percent(cut.abovePercent)} of the paths go on into callers, and ${percent(cut.belowPercent)} into calls, that are not shown: branches under ${cut.underPercent}%, or past the size limit. Library methods, and distant steps with only one way on, are left out.`,
    ];
    if (insideLock) {
        out.push('', `Who may hold the lock: what threads did inside ${quote(insideLock.lockedClass)} other than queue for it. spark does not record the holder, so these are candidates.`);
        for (const { method, percent: share, callers, threads } of insideLock.methods) {
            out.push(`- ${percent(share)} ${quote(method)}${callers.length ? ` called by ${callers.map(quote).join(' < ')}` : ''}, on ${threads.map(quote).join(', ')}`);
        }
        if (!insideLock.methods.length) {
            out.push('- nothing was recorded there. If the report left threads out, record with --thread * to see all of them.');
        }
    } else if (onlyWaiting) {
        out.push('', 'This report recorded only waiting, so it cannot show who holds the lock. Record a normal profile with --thread * for that.');
    }
    return out.join('\n');
}

/** The answer of `compare_reports`. */
export function comparisonText(comparison: Comparison): string {
    const { refused, server, changes, limits, next, before, after } = comparison;
    if (refused.length || !server) {
        return ['These reports cannot be compared:', ...refused.map((reason) => `- ${reason}`)].join('\n');
    }
    const out = [CAUTION, `Compared: ${before.length} from before, ${after.length} from after.`];
    for (const { heading, lines } of answerParts(comparison, (text) => quote(text as ReportText))) {
        out.push('', `${heading}:`, ...lines.flatMap(({ text, id, under }) => [`- ${text}${id === null ? '' : `. id ${quote(id as ReportText)}`}`, ...under.map((part) => `  - ${part}`)]));
    }
    if (next) {
        out.push('', `Record next. ${next.why}${next.command ? ` ${next.command}` : ''}`);
    }
    out.push('', 'What was set up differently:', ...(changes.length ? changes.map((change) => `- ${changeText(change, (text) => quote(text as ReportText))}`) : ['- nothing that the reports show']));
    out.push('', 'Limits:', ...limits.map((limit) => `- ${limit}`));
    return out.join('\n');
}

/** The answer of `server_history`. */
export function historyText({ servers, trend, skipped }: HistoryAnswer): string {
    const figure = (value: number | null, unit: string): string => (value === null ? `no ${unit}` : `${amount(value)} ${unit}`);
    const out = [CAUTION];
    if (trend) {
        const { server, results } = servers[0]!;
        out.push(`Saved results of ${server}: ${results}.${trend.olderCount ? ` The ${trend.olderCount} oldest are left out here.` : ''} Name one as saved:${server}/<id>.`, '', 'Reports, oldest first:');
        out.push(...trend.points.map(({ id, kind, players, medianMs, p95Ms, tps, level }) =>
            `- ${id}: ${KINDS[kind]}, ${players === null ? 'players unknown' : `${players} player${players === 1 ? '' : 's'}`}, ${figure(medianMs, 'ms median')}, ${figure(p95Ms, 'ms p95')}, ${figure(tps, 'TPS')}, ${level ?? 'no verdict'}`));
        if (trend.series.length) {
            out.push('', 'Costs in the same order. A dash means that the report does not list it, not that it was 0:');
            out.push(...trend.series.map(({ id, title, unit, values }) => `- ${title}: ${values.map((value) => (value === null ? '-' : amount(value))).join(', ')} ${unit}. id ${quote(id)}`));
        }
        const steps = trend.steps.filter(({ changes, analysisChanged }) => changes.length || analysisChanged);
        out.push('', 'What was set up differently:', ...(steps.length ? steps.flatMap(({ from, to, changes, moreChanges, analysisChanged }) => [
            `- ${from} to ${to}:`,
            ...changes.map((change) => `  - ${changeText(change, (text) => quote(text as ReportText))}`),
            ...(moreChanges ? [`  - and ${moreChanges} more`] : []),
            ...(analysisChanged ? ['  - TickDoctor itself changed, or may have, so these two cannot be compared as saved results'] : []),
        ]) : ['- nothing that the reports show']));
        out.push('', ...trend.notes, 'This is no comparison: nothing here proves that something got better or worse, or why. compare_reports can.');
    } else {
        out.push(servers.length ? 'Servers with saved results:' : 'No results are saved. The owner can save one with --save on the command line.');
        out.push(...servers.map(({ server, results, first, last }) => `- ${server}: ${results}${first ? `, from ${first.slice(0, 10)} to ${last?.slice(0, 10)}` : ''}`));
    }
    if (skipped.length) {
        out.push('', 'Files that could not be read:', ...skipped.map((note) => `- ${note}`));
    }
    return out.join('\n');
}

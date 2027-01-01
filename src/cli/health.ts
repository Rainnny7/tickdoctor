/**
 * Prints a health report: the verdict from the server's own figures, what needs
 * attention, and the recording to make next, since nothing here shows any code.
 *
 * @author Braydon (Rainnny)
 */
import { renderProblems } from '../core/findings/index.ts';
import { ONE_MOMENT, placeText, typesText } from '../core/findings/places/index.ts';
import type { HealthReport } from '../core/health/index.ts';
import type { PluginUpdate } from '../core/plugins/updates.ts';
import { playersText } from '../core/result/players.ts';
import { runtime } from './report.ts';
import { item, renderState } from './state.ts';
import { bold, bytes, dim, wrap } from './style.ts';

const MAX_PLACES = 5;

function entities({ model, findings: { crowds } }: HealthReport): string[] {
    if (model.metadata.platform_metadata?.type === 'PROXY') {
        return [];
    }
    if (!crowds) {
        return ['', bold('Entities'), ...item('the report does not say where they are')];
    }
    const { total, chunks, types, places } = crowds;
    return [
        '', bold('Entities'),
        ...item(`${total.toLocaleString('en-US')} in ${chunks.toLocaleString('en-US')} chunks: ${typesText(types, 5)}`),
        ...(places.length ? places.slice(0, MAX_PLACES).flatMap((place) => item(placeText(place))) : item('no place stands out')),
        ...wrap(`${ONE_MOMENT}${places.length ? ' A health report cannot say whether these places cost time.' : ''}`, 92, '    '),
    ];
}

/** The whole report as text. */
export function renderHealth(report: HealthReport, updates: PluginUpdate[] | undefined): string {
    const { environment, findings, disk, concerns, state } = report;
    return [
        bold('spark health report'), '',
        renderProblems(findings),
        ...(concerns.length ? ['', bold('Beside the tick'), ...concerns.flatMap(({ title, advice }) => item(`${title}. ${advice}`))] : []),
        ...entities(report),
        ...renderState(state, updates),
        '', dim('─'.repeat(96)),
        ...runtime(environment, environment && environment.players !== null ? playersText(environment.players, false) : null),
        ...(disk ? [`  ${dim('disk'.padEnd(8))} ${bytes(disk.used)} of ${bytes(disk.total)} used`] : []),
    ].join('\n');
}

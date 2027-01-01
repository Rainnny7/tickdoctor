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
import { moreLine, platformText, runtime } from './report.ts';
import { item, renderState, renderUpdates, stateNote } from './state.ts';
import { bold, bytes, dim, wrap } from './style.ts';

const MAX_PLACES = 5;
const SHORT_PLACES = 2;

function entities({ model, findings: { crowds } }: HealthReport, shown: number): string[] {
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
        ...(places.length ? places.slice(0, shown).flatMap((place) => item(placeText(place))) : item('no place stands out')),
        ...wrap(`${ONE_MOMENT}${places.length ? ' A health report cannot say whether these places cost time.' : ''}`, 92, '    '),
    ];
}

/** The report as text. `brief` leaves out the machine and shortens the rest. */
export function renderHealth(report: HealthReport, updates: PluginUpdate[] | undefined, { brief = false } = {}): string {
    const { model, environment, findings, disk, concerns, state } = report;
    const note = stateNote(state);
    const top = [
        bold('spark health report'), ...(brief ? [dim(platformText(model.metadata))] : []), '',
        renderProblems(findings, { brief }),
        ...(concerns.length ? ['', bold('Beside the tick'), ...concerns.flatMap(({ title, advice }) => item(`${title}. ${advice}`))] : []),
        ...entities(report, brief ? SHORT_PLACES : MAX_PLACES),
    ];
    if (brief) {
        return [
            ...top,
            ...(updates ? renderUpdates(updates) : []),
            ...(note ? ['', note] : []),
            '', moreLine('Everything else, with the machine, Java and the settings worth checking: add --details'),
        ].join('\n');
    }
    return [
        ...top,
        ...renderState(state, updates),
        '', dim('─'.repeat(96)),
        ...runtime(environment, environment && environment.players !== null ? playersText(environment.players, false) : null),
        ...(disk ? [`  ${dim('disk'.padEnd(8))} ${bytes(disk.used)} of ${bytes(disk.total)} used`] : []),
    ].join('\n');
}

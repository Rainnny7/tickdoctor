/**
 * What `history --json` prints and the MCP tool `server_history` answers: the
 * servers with saved results, or how one of them developed.
 *
 * @author Braydon (Rainnny)
 */
import type { HistoryAnswer, Prose, SavedServer } from '../core/result/types.ts';
import { trendOf } from '../core/trends/trends.ts';
import { listServers, readServer, type ServerHistory } from './store.ts';

/** How much of a history an answer holds. */
export interface Extent {
    /** Reports, the newest ones. */
    reports?: number;
    /** Changes between two reports. */
    changes?: number;
}

const summary = ({ server, entries }: ServerHistory): SavedServer =>
    ({ server, results: entries.length, first: entries[0]?.result.report.startedAt ?? null, last: entries.at(-1)?.result.report.startedAt ?? null });

/** The saved results of a server. Throws the names there are when it has none. */
export async function findHistory(name: string): Promise<ServerHistory> {
    const history = await readServer(name);
    if (!history) {
        const known = (await listServers()).servers.map(({ server }) => server);
        throw new Error(`there is no history for ${name}. ${known.length ? `Servers with saved results: ${known.join(', ')}` : 'No results are saved.'}`);
    }
    return history;
}

/** How a server developed. */
export function answerOf(history: ServerHistory, { reports, changes }: Extent = {}): HistoryAnswer {
    return { format: 'tickdoctor', version: 1, servers: [summary(history)], trend: trendOf(history.entries, reports, changes), skipped: history.notes as Prose[] };
}

/** The history of one server, or the list of all when none is named. */
export async function historyAnswer(name: string | null, extent: Extent = {}): Promise<HistoryAnswer> {
    if (name === null) {
        const { servers, notes } = await listServers();
        return { format: 'tickdoctor', version: 1, servers: servers.map(summary), trend: null, skipped: notes as Prose[] };
    }
    return answerOf(await findHistory(name), extent);
}

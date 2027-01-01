/**
 * The answer of a comparison in a few words.
 *
 * @author Braydon (Rainnny)
 */
import { answerParts } from '../../src/core/compare/text.ts';
import type { Comparison, ServerChange } from '../../src/core/result/types.ts';

export interface Outcome {
    severity: 'good' | 'warning' | 'bad' | 'unknown';
    word: string;
    /** The sentence under the word. Backticks mark what came from a report. */
    text: string;
}

/**
 * Words for the whole server only where the server itself is proven to have changed.
 * Methods count as costs too: a plugin can be open as a whole while one of its methods
 * is fixed.
 */
export function outcome(comparison: Comparison, server: ServerChange): Outcome {
    const statuses = comparison.problems.flatMap(({ status, methods }) => [status, ...methods.map((method) => method.status)]);
    const down = statuses.some((status) => status === 'better' || status === 'fixed');
    const up = statuses.some((status) => status === 'worse' || status === 'new');
    if (server.status === 'better' || server.status === 'worse') {
        const better = server.status === 'better';
        return (better ? up : down) ? { severity: 'warning', word: 'Better and worse', text: server.text }
            : better ? { severity: 'good', word: 'It got better', text: server.text }
                : { severity: 'bad', word: 'It got worse', text: server.text };
    }
    if (!down && !up) {
        return { severity: 'unknown', word: 'No change is proven', text: server.text };
    }
    const lines = answerParts(comparison, (text) => `\`${text}\``).find(({ heading }) => heading === 'Proven')!.lines;
    const text = `${lines[0]!.text}.${lines.length > 1 ? ` ${lines.length - 1} more below.` : ''} For the server as a whole no change is proven.`;
    return down && up ? { severity: 'warning', word: 'Costs went down and up', text }
        : down ? { severity: 'good', word: lines.length > 1 ? 'Some costs went down' : 'A cost went down', text }
            : { severity: 'bad', word: lines.length > 1 ? 'Some costs went up' : 'A cost went up', text };
}

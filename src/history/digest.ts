/**
 * Names the state of the analysis. A newer TickDoctor can judge the same report
 * differently, and that must not look like a change of the server.
 *
 * @author Braydon (Rainnny)
 */
import { createHash } from 'node:crypto';
import type { Codebase } from '../core/format/types.ts';
import { analysisState, HASH_LENGTH } from '../files/shipped.ts';

/**
 * A short hash of the code and rules that make a result. The user's own packages
 * count too when a config names some, because they get rows of their own. The paths
 * of the source do not, since they only add links.
 */
export async function analysisDigest(codebases: Codebase[] = []): Promise<string> {
    const code = await analysisState();
    return codebases.length === 0 ? code
        : createHash('sha256').update(JSON.stringify([code, codebases.map(({ name, packages, exclude = [] }) => [name, packages, exclude])])).digest('hex').slice(0, HASH_LENGTH);
}

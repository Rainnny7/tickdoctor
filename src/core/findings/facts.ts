/**
 * What a rule needs from the report beside the stacks: whether the processor is
 * busy, and which data packs are installed.
 *
 * @author Braydon (Rainnny)
 */
import type { SamplerMetadata } from '../format/types.ts';
import type { Rule } from '../rules/index.ts';

/** Work beside the tick only slows it when the machine has little processor time left. */
const BUSY = 0.85;
const FEW_THREADS = 4;
const FEW_THREADS_BUSY = 0.7;
const OFF_TICK_GENERATION = 'chunk-generate-off-tick';
const DATA_PACK_FUNCTIONS = 'data-pack-functions';
const MAX_PACKS = 12;

/** Whether the machine was short of processor time. False when the report does not say. */
function isProcessorBusy({ system_statistics: system }: SamplerMetadata): boolean {
    const { threads = 0, system_usage: usage } = system?.cpu ?? {};
    return (usage?.last1m ?? 0) >= (threads > 0 && threads <= FEW_THREADS ? FEW_THREADS_BUSY : BUSY);
}

/** Whether a built-in rule holds here, for what its stacks cannot show. */
export function ruleHolds({ id, origin }: Rule, metadata: SamplerMetadata, onTick: boolean): boolean {
    return !origin.builtIn || id !== OFF_TICK_GENERATION || (!onTick && isProcessorBusy(metadata));
}

/** What the report adds to, and cannot say about, a problem that a rule explains. */
export function ruleFacts(rule: Rule | null, metadata: SamplerMetadata): { explanation: string; limit: string } | null {
    if (!rule?.origin.builtIn || rule.id !== DATA_PACK_FUNCTIONS) {
        return null;
    }
    const packs = (metadata.platform_statistics?.world?.data_packs ?? []).flatMap(({ name }) => (name ? [name] : []));
    const more = packs.length > MAX_PACKS ? ` and ${packs.length - MAX_PACKS} more` : '';
    return {
        explanation: packs.length ? `Installed data packs: ${packs.slice(0, MAX_PACKS).join(', ')}${more}.` : 'The report names no data pack that was added to this server.',
        limit: 'The report shows that functions run, but not which data pack they come from.',
    };
}

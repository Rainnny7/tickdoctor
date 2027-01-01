/**
 * Marks the text of a result by where it came from. The two types can only be made
 * here, so the compiler finds text from a report that nobody marked.
 *
 * @author Braydon (Rainnny)
 */
import type { SamplerMetadata } from '../format/types.ts';
import { cleanText } from './clean.ts';
import type { Prose, ReportText } from './types.ts';

/** No name of a class, method, plugin or thread is longer once it was cleaned. */
const LONGEST = 700;
/** A name longer than this, or with more words, could read as a sentence. */
const PLAIN_LENGTH = 48;
const PLAIN_WORDS = 3;

/** Text copied from the report. */
export const reportText = (text: string): ReportText => cleanText(text, LONGEST) as ReportText;

/** The same, where the report may have none. */
export const reportTextOrNull = (text: string | null | undefined): ReportText | null => (text ? reportText(text) : null);

const isPlain = (name: string): boolean =>
    name.length <= PLAIN_LENGTH && name.replace(/\s*\([^)]*\)$/, '').split(/[\s,.;:!?]+(?=\S*[a-z])/i).length <= PLAIN_WORDS;

/**
 * Makes the function that marks sentences by TickDoctor. Its sentences quote names
 * of plugins, the server software and the like. One that could be a sentence of its
 * own is left out there, and only stands in the field that holds the name. `others`
 * are names from elsewhere in the report.
 */
export function proseFor(metadata: SamplerMetadata, classSources: Record<string, string>, others: string[]): (text: string) => Prose {
    const { platform_metadata: platform, system_statistics: system, platform_statistics: statistics } = metadata;
    const names = new Set([
        ...others,
        ...Object.values(classSources),
        ...Object.entries(metadata.sources ?? {}).flatMap(([key, { name, version }]) => [key, name, version]),
        platform?.name, platform?.brand, platform?.version,
        system?.os?.name, system?.os?.arch, system?.java?.vendor, system?.java?.vendor_version,
        ...Object.keys(system?.gc ?? {}), ...Object.keys(statistics?.gc ?? {}),
        ...(statistics?.memory?.pools ?? []).map((pool) => pool.name),
        ...(statistics?.world?.data_packs ?? []).map((pack) => pack.name),
    ]);
    const suspicious = [...names].filter((name) => name !== undefined && !isPlain(name)).sort((a, b) => b!.length - a!.length) as string[];
    return (text) => suspicious.reduce((all, name) => all.replaceAll(name, '(name left out)'), text) as Prose;
}

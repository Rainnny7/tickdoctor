/**
 * What the part of the address after # means. It only ever holds codes of spark, so
 * a link shows nothing that spark's own link does not.
 *
 *   #abcdef1234                        one report
 *   #compare/abcdef1234,.../ghijkl5678 reports from before and from after a fix
 *   #example                           the made-up report that comes with the page
 *
 * @author Braydon (Rainnny)
 */
import { MAX_REPORTS } from '../src/core/compare/comparable.ts';
import { ReportError } from '../src/report/errors.ts';
import { parseTarget } from '../src/report/target.ts';

export type Address =
    | { kind: 'start' }
    | { kind: 'example' }
    | { kind: 'report'; code: string }
    | { kind: 'compare'; before: string[]; after: string[] };

/** The code in what someone pasted: a code, or a link with or without https. Throws when it is neither. */
export function codeIn(pasted: string): string {
    const text = pasted.trim();
    const target = parseTarget(/^[\w-]+(\.[\w-]+)+\//.test(text) ? `https://${text}` : text, { sparkOnly: true });
    if (target.kind !== 'url') {
        throw new ReportError('link', 'this is not a link to a spark report, and not the code of one');
    }
    return target.code;
}

/** Reads the address. Throws when it names no report. */
export function readAddress(hash: string): Address {
    // some chats and forums write a comma in a link as %2C
    const text = hash.replace(/^#/, '').replace(/%2c/gi, ',');
    if (!text) {
        return { kind: 'start' };
    }
    if (text === 'example') {
        return { kind: 'example' };
    }
    if (text === 'compare') {
        return { kind: 'compare', before: [], after: [] };
    }
    if (!text.startsWith('compare/')) {
        return { kind: 'report', code: codeIn(text) };
    }
    const [before, after] = text.split('/').slice(1).map((side) => side.split(',').filter(Boolean).slice(0, MAX_REPORTS).map(codeIn));
    return { kind: 'compare', before: before ?? [], after: after ?? [] };
}

/** The address of something, to follow the #. */
export const writeAddress = (address: Address): string => (address.kind === 'start' ? ''
    : address.kind === 'example' ? 'example'
        : address.kind === 'report' ? address.code
            : address.before.length && address.after.length ? `compare/${address.before.join(',')}/${address.after.join(',')}` : 'compare');

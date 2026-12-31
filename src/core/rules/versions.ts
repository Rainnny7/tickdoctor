/**
 * Compares Minecraft versions, old style (1.21.11) and new style (26.4).
 *
 * @author Braydon (Rainnny)
 */
import type { VersionRange } from './types.ts';

const LIMIT = /^(>=|<=|>|<|=)?(\d{1,4}(?:\.\d{1,4}){1,2})$/;

/** The numbers of a version, or null when it is not one. `26.4-rc-1` counts as 26.4. */
function parse(version: string): number[] | null {
    const match = /^(\d{1,4}(?:\.\d{1,4}){1,2})(?:$|[-+ ])/.exec(version.trim());
    return match ? match[1]!.split('.').map(Number) : null;
}

function compare(a: number[], b: number[]): number {
    for (let i = 0; i < 3; i++) {
        const difference = (a[i] ?? 0) - (b[i] ?? 0);
        if (difference !== 0) {
            return difference;
        }
    }
    return 0;
}

/**
 * Reads a range such as `>=1.21.1 <26.4`, a single version, or `any`. All parts
 * must hold. Null when the text is none of these.
 */
export function parseRange(text: string): VersionRange | null {
    if (text === 'any') {
        return { text, includes: () => true };
    }
    const limits = text.split(/\s+/).slice(0, 5).map((part) => LIMIT.exec(part));
    if (limits.length > 4 || limits.some((limit) => limit === null)) {
        return null;
    }
    const tests = limits.map((limit) => ({ sign: limit![1] ?? '=', version: parse(limit![2]!)! }));
    return {
        text,
        includes(version) {
            const parsed = version === null ? null : parse(version);
            if (!parsed) {
                return null;
            }
            return tests.every(({ sign, version: limit }) => {
                const order = compare(parsed, limit);
                switch (sign) {
                    case '>=':
                        return order >= 0;
                    case '<=':
                        return order <= 0;
                    case '>':
                        return order > 0;
                    case '<':
                        return order < 0;
                    default:
                        return order === 0;
                }
            });
        },
    };
}

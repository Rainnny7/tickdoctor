/**
 * Finds the setting that may belong to a feature of a server fork, by its name.
 *
 * spark-reader does not know the files of forks. A class called `EntityGuard` and
 * a key called `entity-guard.enabled` are likely about the same thing, but only
 * the names say so, and the result has to be told that way.
 *
 * @author Braydon (Rainnny)
 */
import type { ForkSetting } from '../types.ts';
import type { SettingsFiles } from './files.ts';

/** Words so common in names that sharing one means nothing. */
const COMMON = new Set(('abstract async asynchronous base block check checker common config controller custom data default disable disabled enable enabled '
    + 'entity entities event feature global handler helper impl internal item level listener manager minecraft mob module optimize optimized performance player '
    + 'process processor provider runnable scheduler server service setting storage system task thread tick ticker ticking tracker tracking update updater util utils world '
    + 'get set is has can run call add remove for the and with from all to of on in by do new').split(' '));
/** A single shared word has to be this long to say anything. */
const MIN_SINGLE = 5;
/** Two forms of a word, such as "explosive" and "explosion", share this much at least. */
const MIN_STEM = 6;
const MAX_SHOWN = 4;
const SECRET = /secret|password|passwd|token|dsn|credential|private|api-?key/i;

const wordsOf = (name: string): string[] =>
    name.replace(/([a-z\d])([A-Z])/g, '$1 $2').replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2').toLowerCase().split(/[^a-z\d]+/).filter((word) => word.length > 1);
const telling = (name: string): string[] => [...new Set(wordsOf(name))].filter((word) => !COMMON.has(word));

function sameWord(a: string, b: string): boolean {
    const [short, long] = a.length <= b.length ? [a, b] : [b, a];
    if (short === long || `${short}s` === long) {
        return true;
    }
    let shared = 0;
    while (shared < short.length && short[shared] === long[shared]) {
        shared++;
    }
    return shared >= MIN_STEM && shared >= short.length - 3;
}

/** The settings whose names fit a feature, or none when the match could be chance. */
export function forkSettingsFor(className: string, methods: string[], files: SettingsFiles): ForkSetting[] {
    const keys = files.forkKeys().filter(({ path }) => !SECRET.test(path.join('.')));
    for (const [name, needed] of [[className, 1], ...methods.map((method) => [method, 2] as const)] as Array<[string, number]>) {
        const words = telling(name);
        if (words.length < needed || (words.length === 1 && words[0]!.length < MIN_SINGLE)) {
            continue;
        }
        const scored = keys.map((key) => {
            const own = key.path.flatMap(wordsOf);
            return { key, score: words.filter((word) => own.some((other) => sameWord(word, other))).length };
        });
        // every telling word of a short name, and two at least of a longer one
        const matching = scored.filter(({ score }) => score >= Math.min(2, words.length));
        const best = Math.max(0, ...matching.map(({ score }) => score));
        const found = matching.filter(({ score }) => score === best).map(({ key }) => key);
        const sections = new Set(found.map(({ file, path }) => `${file}:${path.slice(0, -1).join('.')}`));
        // a name that fits several unrelated places fits none of them
        const topics = new Set(found.map(({ path }) => path.slice(0, Math.max(1, path.length - 2)).join('.')));
        if (!found.length || topics.size > 1) {
            continue;
        }
        const switches = keys.filter((key) => key.path.at(-1) === 'enabled' && sections.has(`${key.file}:${key.path.slice(0, -1).join('.')}`) && !found.includes(key));
        return [...switches, ...found]
            .sort((a, b) => Number(b.path.at(-1) === 'enabled') - Number(a.path.at(-1) === 'enabled'))
            .slice(0, MAX_SHOWN)
            .map(({ file, path, value }) => ({
                file, key: path.join('.'),
                // text could be anything, a password too
                now: typeof value === 'boolean' || (typeof value === 'number' && Number.isFinite(value)) ? value : null,
            }));
    }
    return [];
}

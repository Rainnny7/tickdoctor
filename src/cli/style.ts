/**
 * Colours and line breaking for everything the command line prints.
 *
 * @author Braydon (Rainnny)
 */
const useColour = process.stdout.isTTY && !process.env['NO_COLOR'];
const c = (code: string) => (s: string) => (useColour ? `\x1b[${code}m${s}\x1b[0m` : s);
export const bold = c('1');
export const dim = c('2');
export const red = c('31');
export const yellow = c('33');
export const cyan = c('36');

/** Wrap prose to a width. Tables are laid out without it. */
export function wrap(text: string, width: number, indent: string): string[] {
    const out: string[] = [];
    let line = '';
    for (const word of text.split(' ')) {
        if (line && line.length + word.length + 1 > width) {
            out.push(indent + line);
            line = word;
        } else {
            line = line ? `${line} ${word}` : word;
        }
    }
    if (line) out.push(indent + line);
    return out;
}

/** A size in the unit people would write it in. */
export function bytes(n: number): string {
    const units = ['B', 'KB', 'MB', 'GB', 'TB'];
    let v = n;
    let i = 0;
    while (v >= 1024 && i < units.length - 1) {
        v /= 1024;
        i++;
    }
    return `${v.toFixed(i === 0 ? 0 : 1)}${units[i]}`;
}

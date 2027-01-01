/**
 * The line of a chart as the text of an SVG path.
 *
 * @author Braydon (Rainnny)
 */

/**
 * Draws known values as a line with gaps where one is unknown. A value between two
 * gaps has nothing to be joined to, so it is given apart, to be drawn as a dot.
 */
export function linePath(values: Array<number | null>, x: (i: number) => number, y: (value: number) => number): { line: string; dots: string } {
    let line = '';
    let dots = '';
    values.forEach((value, i) => {
        if (value === null) {
            return;
        }
        const at = `${x(i).toFixed(1)} ${y(value).toFixed(1)}`;
        const starts = (values[i - 1] ?? null) === null;
        if (starts && (values[i + 1] ?? null) === null) {
            // without a length, which round ends turn into a dot
            dots += `M${at}h0`;
        } else {
            line += `${starts ? 'M' : 'L'}${at}`;
        }
    });
    return { line, dots };
}

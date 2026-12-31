/**
 * The marks for how bad something is. Each has a shape of its own, so none depends
 * on its colour.
 *
 * @author Braydon (Rainnny)
 */
import { s } from './dom.ts';

export type Severity = 'good' | 'warning' | 'bad' | 'unknown';

const SHAPES: Record<Severity, { outline: string; sign: string }> = {
    good: { outline: 'M12 2.5a9.5 9.5 0 1 0 0 19 9.5 9.5 0 0 0 0-19Z', sign: 'm7.8 12.3 2.9 2.9 5.6-6' },
    warning: { outline: 'M12 3 22 20.5H2Z', sign: 'M12 9.5v5m0 2.6v.2' },
    bad: { outline: 'M8 2.5h8l5.5 5.5v8L16 21.5H8L2.5 16V8Z', sign: 'M12 7v6m0 3.4v.2' },
    unknown: { outline: 'M12 2.5a9.5 9.5 0 1 0 0 19 9.5 9.5 0 0 0 0-19Z', sign: 'M9.3 9.4a2.8 2.8 0 1 1 4 2.6c-.9.4-1.3 1-1.3 1.9m0 2.8v.2' },
};

/** The mark of a severity. The word for it always stands beside it. */
export const severityIcon = (severity: Severity): SVGElement =>
    s('svg', { viewBox: '0 0 24 24', class: `mark ${severity}`, 'aria-hidden': 'true' },
        s('path', { d: SHAPES[severity].outline }), s('path', { d: SHAPES[severity].sign }));

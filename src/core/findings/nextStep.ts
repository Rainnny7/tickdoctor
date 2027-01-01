/**
 * The one thing to do after reading a verdict.
 *
 * @author Braydon (Rainnny)
 */
import type { Model } from '../format/types.ts';
import type { MachineCause } from './machine/types.ts';
import type { Answerable, NextStep, ProblemGroup, Verdict } from './types.ts';

/** What the step rests on. */
export interface NextStepInput {
    model: Model;
    verdict: Verdict;
    answerable: Answerable;
    main: ProblemGroup | null;
    machine: MachineCause[];
}

/** Null when nothing better can be said than the verdict. */
export function nextStep(_input: NextStepInput): NextStep | null {
    return null;
}

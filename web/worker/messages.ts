/**
 * What the page and its worker say to each other.
 *
 * @author Braydon (Rainnny)
 */
import type { CallPaths, Comparison, Lookup, LookupName, ReportResult } from '../../src/core/result/types.ts';
import type { ReportErrorKind } from '../../src/report/errors.ts';

/** Where a report comes from: spark's server, a file of the visitor, or the address of the example that comes with the page. */
export type Source = { code: string } | { file: File } | { example: string };

/** What can be asked about the report that a worker opened. */
export type Question =
    | { kind: 'paths'; problem: string }
    | { kind: 'find'; name: string }
    | { kind: 'names' };

export type Request =
    | { kind: 'open'; source: Source }
    | { kind: 'compare'; before: Source[]; after: Source[] }
    | Question;

export type Stage = 'load' | 'unpack' | 'read' | 'judge';

/** Which report of a comparison something is about. */
export interface Position {
    side: 'before' | 'after';
    /** From 1. */
    number: number;
    of: number;
}

/** 'unexpected' is a mistake of TickDoctor itself. */
export type FailureKind = ReportErrorKind | 'unexpected';

export interface Failure {
    kind: FailureKind;
    message: string;
    position: Position | null;
}

export type Answer =
    | { kind: 'stage'; stage: Stage; bytes: number; position: Position | null }
    /** `task` is everything the report says, as one text for an agent. `savedFile` as in `OpenReport`. */
    | { kind: 'opened'; result: ReportResult; task: string; savedFile: boolean }
    /** `savedFile` is set when any of the reports was one. */
    | { kind: 'compared'; comparison: Comparison; savedFile: boolean }
    | { kind: 'paths'; problem: string; paths: CallPaths | null }
    | { kind: 'found'; name: string; lookup: Lookup | null }
    | { kind: 'names'; names: LookupName[] }
    | { kind: 'failed'; failure: Failure };

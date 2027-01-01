/**
 * What the page and its worker say to each other.
 *
 * @author Braydon (Rainnny)
 */
import type { CallPaths, Comparison, ReportResult } from '../../src/core/result/types.ts';
import type { ReportErrorKind } from '../../src/report/errors.ts';

/** Where a report comes from: spark's server, or a file of the visitor. */
export type Source = { code: string } | { file: File };

export type Request =
    | { kind: 'open'; source: Source }
    | { kind: 'compare'; before: Source[]; after: Source[] }
    /** Asks about a problem of the report that this worker opened. */
    | { kind: 'paths'; problem: string };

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
    | { kind: 'compared'; comparison: Comparison }
    | { kind: 'paths'; problem: string; paths: CallPaths | null }
    | { kind: 'failed'; failure: Failure };

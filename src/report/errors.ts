/**
 * Why a report could not be opened. The message is for the terminal and for
 * agents. The web page goes by the kind, because it also says what to do about it.
 *
 * @author Braydon (Rainnny)
 */

/**
 * link         what was given names no report
 * gone         spark's server has no report under the code
 * network      the server could not be reached, or took too long
 * server       the server answered with something else
 * too-large    larger than any real report
 * damaged      not a spark report, or a broken one
 * empty        a report without anything to judge
 * packing      packed in a way that this browser cannot unpack
 * saved        looks like a result of TickDoctor but cannot be read
 * heap-dump    a whole Java heap dump, which only the command line reads
 */
export type ReportErrorKind = 'link' | 'gone' | 'network' | 'server' | 'too-large' | 'damaged' | 'empty' | 'packing' | 'saved' | 'heap-dump';

/** An error whose message names the reason and never repeats what is in a report. */
export class ReportError extends Error {
    readonly kind: ReportErrorKind;

    constructor(kind: ReportErrorKind, message: string, options?: ErrorOptions) {
        super(message, options);
        this.kind = kind;
    }
}

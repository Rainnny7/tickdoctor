/**
 * What is said about the machine and the memory.
 *
 * @author Braydon (Rainnny)
 */
/** A cause that never shows up in a call stack. */
export interface MachineCause {
    id: 'process-stopped' | 'memory-short' | 'full-collections' | 'long-pauses' | 'frequent-pauses' | 'collector-behind' | 'heap-nearly-full' | 'heap-rising' | 'cpu-busy' | 'few-cores';
    title: string;
    detail: string;
    advice: string;
    /** More likely than anything in the list to be behind the verdict. */
    likelyCause: boolean;
}

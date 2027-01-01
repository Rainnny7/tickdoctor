/**
 * What went wrong, in plain words, and what to do about it.
 *
 * @author Braydon (Rainnny)
 */
import type { Failure, FailureKind } from '../worker/messages.ts';
import { h } from './dom.ts';
import { headline } from './headline.ts';

const TEXTS: Record<FailureKind, { title: string; what: string; next: string }> = {
    'link': { title: 'This is not a spark link', what: 'It is neither a link to a spark report nor the code of one.', next: 'A link looks like https://spark.lucko.me/YOUR_CODE. spark prints it in the chat or the console when a recording ends. Copy it from there.' },
    'gone': { title: 'There is no report here', what: 'spark has no report under this link. It deletes reports after a while, or a letter may be missing.', next: 'Compare the code with the one in your chat or console. If the report was deleted, record a new one.' },
    'network': { title: 'The report could not be downloaded', what: 'spark\'s server could not be reached, or it took too long.', next: 'Check your connection and try again. Ad blockers and company networks can block spark-usercontent.lucko.me. You can also download the report in spark\'s viewer and open the file here.' },
    'server': { title: 'spark\'s server did not send the report', what: 'It answered with an error.', next: 'Wait a minute and try again.' },
    'too-large': { title: 'This file is too large', what: 'It is larger than 512 MB, which no real spark report is.', next: 'Check that you chose the right file. spark reports end in .sparkprofile, .sparkhealth or .sparkheap.' },
    'damaged': { title: 'This is not a readable spark report', what: 'The file is damaged, incomplete, or something else.', next: 'Download or save the report again. spark reports end in .sparkprofile, .sparkhealth or .sparkheap.' },
    'empty': { title: 'This report is empty', what: 'It holds no threads, so there is nothing to look at.', next: 'Record a new one while the server is running, for ten minutes or more.' },
    'packing': { title: 'Your browser cannot unpack this report', what: 'It is packed in a way that this browser does not know.', next: 'Try the newest version of your browser, or use the command line version of TickDoctor.' },
    'saved': { title: 'This saved result cannot be read', what: 'It looks like a result of TickDoctor, but it is damaged or from another version.', next: 'Open the spark report itself, or save the result again with --json.' },
    'heap-dump': { title: 'This is a whole Java heap dump', what: 'It holds everything in the server\'s memory, passwords included, and is too large for a browser.', next: 'Do not share it. Run /spark heapsummary and open that link here, or read the dump with the command line version of TickDoctor.' },
    'unexpected': { title: 'Something went wrong in TickDoctor', what: 'This is a mistake in the page or a limit of the browser, not of your report.', next: 'Try again in another browser. If it happens there too, please report it at https://github.com/Rainnny7/tickdoctor/issues with the message below. Do not attach the report itself if it is private.' },
};

/** Where the message says no more than the text does. */
const SAYS_ALL: ReadonlySet<FailureKind> = new Set<FailureKind>(['link', 'gone', 'too-large', 'empty', 'heap-dump']);

/** Where trying again can help, since the mistake lies on the way and not in the report. */
const PASSES: ReadonlySet<FailureKind> = new Set<FailureKind>(['network', 'server', 'unexpected']);

/** The page for something that failed. `retry` tries it once more. Null where that is not possible. */
export function failureView({ kind, message, position }: Failure, retry: (() => void) | null): HTMLElement {
    const { title, what, next } = TEXTS[kind];
    return h('article', { class: 'failure' },
        headline('warning', title, what, position && h('p', {}, `Report ${position.number} of ${position.of} from ${position.side}.`)),
        h('p', {}, h('strong', {}, 'What to do: '), next),
        !SAYS_ALL.has(kind) && h('p', { class: 'quiet' }, 'Message: ', message),
        retry && PASSES.has(kind) && h('button', { type: 'button', class: 'main', click: retry }, 'Try again'));
}

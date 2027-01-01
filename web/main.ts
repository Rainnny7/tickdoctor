/**
 * The page: takes a link or a file, hands it to a worker and shows what it says.
 *
 * The address decides what is on screen, so the back button and shared links work.
 * The last report and the last comparison stay in memory, so going back to them
 * shows them as they were left. A file has no address, and lives only there.
 *
 * @author Braydon (Rainnny)
 */
import { ReportError } from '../src/report/errors.ts';
import { readAddress, writeAddress } from './address.ts';
import { compareForm, comparisonView, type Sides } from './view/compare.ts';
import { announce } from './view/copy.ts';
import { h } from './view/dom.ts';
import { failureView } from './view/failure.ts';
import { reportForm, type FormEvents } from './view/form.ts';
import { progressView } from './view/progress.ts';
import { reportView } from './view/report/report.ts';
import { startView } from './view/start.ts';
import { startJob, type Job } from './worker/job.ts';
import type { Failure, Source } from './worker/messages.ts';

/** What stands in an entry of the browser's history. */
interface Entry {
    /** Joins it with the page that was made for it. */
    id: string;
    /** It was a file, which cannot be opened again from the address. */
    file?: boolean;
}

/** One thing on screen, which can be left and come back. */
interface Page {
    id: string;
    /** The address it has, without the #. */
    hash: string;
    tab: 'report' | 'compare';
    view: HTMLElement;
    title: string;
    scroll: number;
    job: Job | null;
    /** Its report or comparison is on screen, so it is worth keeping. */
    finished: boolean;
    /** What happens to files that are dropped on it. */
    receive: (files: FileList, event: DragEvent) => void;
}

const main = document.querySelector<HTMLElement>('#main')!;

let page: Page | null = null;
/** The last finished page of each tab. */
const kept: Partial<Record<Page['tab'], Page>> = {};

let entries = 0;
/** An id that no entry has, also not one from before the page was loaded again. */
const newId = (): string => `${Date.now()}-${entries++}`;
const entryNow = (): Entry | null => history.state as Entry | null;

/** The address of this page without anything to open. */
const startAddress = (): string => location.href.split('#')[0]!;
/** The address of this page with something to open. */
const linkTo = (hash: string): string => (hash ? `${startAddress()}#${hash}` : startAddress());
const codesOf = (sources: Source[]): string[] => sources.flatMap((source) => ('code' in source ? [source.code] : []));
const compareAddress = ({ before, after }: Sides): string => writeAddress({ kind: 'compare', before: codesOf(before), after: codesOf(after) });

/** Puts a page on screen in place of the one that is there. */
function enter(next: Page): void {
    if (page && page !== next) {
        page.scroll = window.scrollY;
        if (!page.finished) {
            page.job?.stop();
        }
    }
    page = next;
    for (const tab of ['report', 'compare']) {
        const link = document.querySelector(`#nav-${tab}`)!;
        if (tab === next.tab) {
            link.setAttribute('aria-current', 'page');
        } else {
            link.removeAttribute('aria-current');
        }
    }
    document.title = next.title;
    main.replaceChildren(next.view);
    window.scrollTo(0, next.scroll);
}

/** Makes an empty page for the entry of the history that is open. */
function newPage(tab: Page['tab'], receive: Page['receive']): Page {
    const entry = entryNow()!;
    return { id: entry.id, hash: location.hash.replace(/^#/, ''), tab, view: h('div', {}), title: 'TickDoctor', scroll: 0, job: null, finished: false, receive };
}

/** Changes what a page shows, and goes to its title. */
function fill(target: Page, view: HTMLElement, title = ''): void {
    target.view.replaceChildren(view);
    target.title = title ? `${title} · TickDoctor` : 'TickDoctor';
    if (target === page) {
        document.title = target.title;
        window.scrollTo(0, 0);
        view.querySelector<HTMLElement>('h1')?.focus({ preventScroll: true });
    }
}

/** Keeps a finished page, and drops the one that was kept before, with its memory. */
function keep(finished: Page): void {
    finished.finished = true;
    if (kept[finished.tab] !== finished) {
        kept[finished.tab]?.job?.stop();
        kept[finished.tab] = finished;
    }
}

/** What the forms on the first page and on a report do. */
const openIt: FormEvents = { onCode: (code) => go(code), onFile: (file) => openFile(file) };

const newReportPage = (): Page => newPage('report', (files) => openFile(files[0]!));

/** The first page. `failure` stands above the form when something could not be opened. */
function startPage(text = '', failure?: HTMLElement): void {
    const target = newReportPage();
    const form = reportForm(text, openIt, h('a', { class: 'button', href: '#example' }, 'See an example'));
    target.view.append(failure ? h('div', { class: 'failed' }, failure, form) : startView(form));
    enter(target);
    if (failure) {
        target.view.querySelector('h1')!.focus({ preventScroll: true });
    }
}

function openReport(source: Source): void {
    const target = newReportPage();
    // two open reports can take more memory than a phone has
    kept.report?.job?.stop();
    delete kept.report;
    enter(target);
    const address = 'code' in source ? source.code : 'example' in source ? 'example' : null;
    const progress = progressView('file' in source, () => {
        go('');
        main.querySelector<HTMLElement>('#report')?.focus();
        announce('Cancelled');
    });
    fill(target, progress.view);
    announce('Working on the report');
    const job = startJob({ kind: 'open', source }, {
        onStage: ({ stage, bytes, position }) => progress.update(stage, bytes, position, 'code' in source),
        onFinished: (answer) => {
            if (answer.kind === 'opened') {
                const { result, task, savedFile } = answer;
                keep(target);
                const view = reportView({ result, task, savedFile, example: 'example' in source, link: address !== null ? linkTo(address) : null, questions: job, another: reportForm('', openIt) });
                fill(target, view, view.querySelector('h1')?.textContent ?? 'Report');
                announce('The report is ready');
            }
        },
        onFailed: (failure) => {
            const form = reportForm('code' in source ? source.code : '', openIt);
            fill(target, h('div', { class: 'failed' }, failureView(failure, address !== null ? reload : null), form));
        },
    });
    target.job = job;
}

/** Works on a comparison, whose result stands under the form. */
function compare(target: Page, place: HTMLElement, sides: Sides): void {
    target.job?.stop();
    target.finished = false;
    const all = [...sides.before, ...sides.after];
    const link = all.every((source) => 'code' in source) ? linkTo(compareAddress(sides)) : null;
    const show = (view: HTMLElement): void => {
        place.replaceChildren(view);
        view.querySelector<HTMLElement>('h1')?.focus({ preventScroll: true });
        const { top } = place.getBoundingClientRect();
        // the form above stays in sight unless it is taller than the screen
        if (target === page && (top > window.innerHeight * 0.6 || top < 0)) {
            place.scrollIntoView();
        }
    };
    const progress = progressView(all.every((source) => 'file' in source), () => {
        target.job?.stop();
        place.replaceChildren();
        target.view.querySelector<HTMLElement>('#side-before')?.focus();
        announce('Cancelled');
    });
    show(progress.view);
    announce('Working on the comparison');
    target.job = startJob({ kind: 'compare', ...sides }, {
        onStage: ({ stage, bytes, position }) => progress.update(stage, bytes, position, position !== null && 'code' in sides[position.side][position.number - 1]!),
        onFinished: (answer) => {
            // everything is on screen, and nothing more is asked about a comparison
            target.job?.stop();
            if (answer.kind === 'compared') {
                keep(target);
                show(comparisonView(answer.comparison, link, answer.savedFile));
                target.title = `${place.querySelector('h1')?.textContent ?? 'Comparison'} · TickDoctor`;
                document.title = target.title;
                announce('The comparison is ready');
            }
        },
        onFailed: (failure) => show(failureView(failure, () => compare(target, place, sides))),
    });
}

function comparePage(sides: Sides): void {
    const place = h('div', { class: 'place' });
    const form = compareForm(sides, (chosen) => {
        if ([...chosen.before, ...chosen.after].every((source) => 'code' in source)) {
            go(compareAddress(chosen));
            return;
        }
        // files have no address, so this entry gets one that only names the form
        push('compare', true);
        comparePage(chosen);
    });
    const target = newPage('compare', (files, event) => form.drop(files, event.clientX, event.clientY));
    target.title = 'Compare · TickDoctor';
    target.view.append(h('div', { class: 'intro' },
        h('h1', { tabindex: -1 }, 'Did the fix work?'),
        h('p', {}, 'Give reports from before and from after one change, recorded with about as many players. One on each side only proves that a cost is nearly gone. Three or more on each side prove smaller changes.')),
    form.view, place);
    enter(target);
    if (sides.before.length && sides.after.length) {
        compare(target, place, sides);
    }
}

/** Adds an entry to the history. */
function push(hash: string, file = false): void {
    history.pushState({ id: newId(), ...(file && { file }) } satisfies Entry, '', linkTo(hash));
}

function openFile(file: File): void {
    push('', true);
    openReport({ file });
}

/** Shows what the entry of the history names: the page that was made for it, or a new one. */
function route(): void {
    const entry = entryNow();
    // a change of the address is told twice by some browsers
    if (entry && entry.id === page?.id) {
        return;
    }
    const known = Object.values(kept).find(({ id }) => id === entry?.id);
    if (known) {
        enter(known);
        main.focus({ preventScroll: true });
        return;
    }
    const lost = entry?.file ?? false;
    history.replaceState({ id: newId() } satisfies Entry, '');
    try {
        const address = readAddress(location.hash);
        if (address.kind === 'compare') {
            comparePage({ before: address.before.map((code) => ({ code })), after: address.after.map((code) => ({ code })) });
        } else if (address.kind === 'start') {
            startPage();
            if (lost) {
                main.querySelector('.form-error')!.textContent = 'The file you had open here is not kept. Open it again to see it.';
            }
        } else {
            openReport(address.kind === 'example' ? { example: new URL('example.sparkprofile', startAddress()).href } : { code: address.code });
        }
    } catch (error) {
        const failure: Failure = { kind: error instanceof ReportError ? error.kind : 'unexpected', message: error instanceof Error ? error.message : String(error), position: null };
        startPage('', failureView(failure, null));
    }
}

/** Opens the address of the page once more. */
function reload(): void {
    history.replaceState(null, '');
    route();
}

/** Opens an address, also when it is the one already open. */
function go(hash: string): void {
    if (location.hash.replace(/^#/, '') === hash && !entryNow()?.file) {
        reload();
    } else {
        push(hash);
        route();
    }
}

function start(): void {
    // a page is shown again before its place on the screen can be known
    history.scrollRestoration = 'manual';
    window.addEventListener('popstate', route);
    window.addEventListener('hashchange', route);
    document.querySelector('#home')!.addEventListener('click', (event) => {
        event.preventDefault();
        go('');
    });
    // leads back to the report that is open behind a comparison
    document.querySelector('#nav-report')!.addEventListener('click', (event) => {
        event.preventDefault();
        if (page?.tab === 'compare' && kept.report) {
            history.pushState({ id: kept.report.id } satisfies Entry, '', linkTo(kept.report.hash));
            route();
        } else {
            go('');
        }
    });
    // its own address would be read as the code of a report
    document.querySelector('.skip')!.addEventListener('click', (event) => {
        event.preventDefault();
        main.focus();
    });
    let inside = 0;
    const carriesFiles = (event: DragEvent): boolean => event.dataTransfer?.types.includes('Files') ?? false;
    const highlight = (on: boolean): void => void document.body.classList.toggle('dropping', on);
    window.addEventListener('dragenter', (event) => {
        inside += carriesFiles(event) ? 1 : 0;
        highlight(inside > 0);
    });
    window.addEventListener('dragleave', (event) => {
        inside = Math.max(0, inside - (carriesFiles(event) ? 1 : 0));
        highlight(inside > 0);
    });
    // text that is dragged into a field is the business of the browser
    window.addEventListener('dragover', (event) => {
        if (carriesFiles(event)) {
            event.preventDefault();
        }
    });
    window.addEventListener('drop', (event) => {
        if (!carriesFiles(event)) {
            return;
        }
        event.preventDefault();
        inside = 0;
        highlight(false);
        const files = event.dataTransfer?.files;
        if (files?.length) {
            page?.receive(files, event);
        }
    });
    route();
}

// without these the text that stands in the page says what to do
if ('DecompressionStream' in window && 'timeout' in AbortSignal) {
    start();
}

/**
 * The page: takes a link or a file, hands it to a worker and shows what it says.
 *
 * The address decides what is on screen, so the back button and shared links work.
 * A file has no address, and stays only until something else is opened.
 *
 * @author Braydon (Rainnny)
 */
import { ReportError } from '../src/report/errors.ts';
import { codeIn, readAddress, writeAddress } from './address.ts';
import { compareForm, comparisonView, type Sides } from './view/compare.ts';
import { announce } from './view/copy.ts';
import { h, type Child } from './view/dom.ts';
import { failureView } from './view/failure.ts';
import { progressView } from './view/progress.ts';
import { reportView } from './view/report.ts';
import { startView } from './view/start.ts';
import { startJob, type Job } from './worker/job.ts';
import type { Failure, Source } from './worker/messages.ts';

const main = document.querySelector<HTMLElement>('#main')!;
const place = h('div', { id: 'place' });

let job: Job | null = null;

/** What happens to files that are dropped on the page that is open. */
let receive: (files: FileList, event: DragEvent) => void = () => undefined;

/** The address of this page without anything to open. */
const startAddress = (): string => location.href.split('#')[0]!;
/** The address of this page with something to open. */
const linkTo = (hash: string): string => `${startAddress()}#${hash}`;

/** Puts a view under the form, or nothing. The title of the page above it steps back when the view has one of its own. */
function fillPlace(view: HTMLElement | null): void {
    place.replaceChildren(...(view ? [view] : []));
    main.querySelector('.intro [role="heading"]')?.setAttribute('aria-level', view?.querySelector('h1') ? '2' : '1');
}

function show(view: HTMLElement, focus = true): void {
    fillPlace(view);
    if (focus) {
        const title = view.querySelector<HTMLElement>('h1');
        title?.focus({ preventScroll: true });
        // the form above stays in sight unless it is taller than the screen
        if (place.getBoundingClientRect().top > window.innerHeight * 0.6 || place.getBoundingClientRect().top < 0) {
            place.scrollIntoView();
        }
    }
}

function fail(failure: Failure): void {
    show(failureView(failure));
    document.title = 'TickDoctor';
}

/** Drops whatever was being worked on, with its memory. */
function stopJob(): void {
    job?.stop();
    job = null;
}

/** The field and the file button at the top of a report. */
function reportForm(code: string): HTMLElement {
    const field = h('input', { id: 'report', type: 'text', inputmode: 'url', spellcheck: 'false', autocomplete: 'off', autocapitalize: 'off', placeholder: 'https://spark.lucko.me/…' });
    field.value = code;
    const problem = h('p', { class: 'form-error', role: 'alert', id: 'report-error' });
    const picker = h('input', { type: 'file', class: 'hidden', tabindex: -1, 'aria-hidden': 'true' });
    picker.addEventListener('change', () => {
        const file = picker.files?.[0];
        picker.value = '';
        if (file) {
            openFile(file);
        }
    });
    const form = h('form', { class: 'open', novalidate: true },
        h('label', { for: 'report' }, 'Paste a spark link or code'),
        h('div', { class: 'row' }, field, h('button', { class: 'main' }, 'Check it'), h('button', { type: 'button', click: () => picker.click() }, 'Open a file')),
        picker, problem,
        h('p', { class: 'quiet' }, 'Or drop a .sparkprofile, .sparkhealth or .sparkheap file, or a saved JSON result, anywhere on this page.'));
    form.addEventListener('submit', (event) => {
        event.preventDefault();
        problem.textContent = '';
        field.removeAttribute('aria-invalid');
        try {
            go(codeIn(field.value));
        } catch {
            problem.textContent = field.value.trim() ? 'This is not a spark link or code. They look like https://spark.lucko.me/YOUR_CODE.' : 'Paste a link first. It looks like https://spark.lucko.me/YOUR_CODE.';
            field.setAttribute('aria-invalid', 'true');
            field.setAttribute('aria-describedby', 'report-error');
            field.focus();
        }
    });
    return form;
}

function setPage(page: 'report' | 'compare', onDrop: typeof receive, ...children: Child[]): void {
    receive = onDrop;
    for (const name of ['report', 'compare']) {
        const link = document.querySelector(`#nav-${name}`)!;
        if (name === page) {
            link.setAttribute('aria-current', 'page');
        } else {
            link.removeAttribute('aria-current');
        }
    }
    document.title = 'TickDoctor';
    main.replaceChildren(...children.filter((child) => child instanceof Node), place);
}

/** Goes on at the field to fill in, since the button that had the focus is gone. */
function cancelled(field: string): void {
    main.querySelector<HTMLElement>(field)?.focus();
    announce('Cancelled');
}

function openReport(source: Source): void {
    stopJob();
    const progress = progressView('file' in source, () => {
        if (location.hash) {
            history.pushState(null, '', startAddress());
        }
        route();
        cancelled('#report');
    });
    show(progress.view);
    announce('Working on the report');
    const started = startJob({ kind: 'open', source }, {
        onStage: ({ stage, bytes, position }) => progress.update(stage, bytes, position),
        onFinished: (answer) => {
            if (answer.kind === 'opened') {
                show(reportView({ result: answer.result, task: answer.task, link: 'code' in source ? linkTo(source.code) : null, savedFile: answer.savedFile, pathsOf: started.pathsOf }));
                document.title = `${place.querySelector('h1')?.textContent ?? 'Report'} · TickDoctor`;
                announce('The report is ready');
            }
        },
        onFailed: fail,
    });
    job = started;
}

function compare(sides: Sides): void {
    stopJob();
    const all = [...sides.before, ...sides.after];
    const codes = (sources: Source[]): string[] => sources.flatMap((source) => ('code' in source ? [source.code] : []));
    const link = all.every((source) => 'code' in source) ? linkTo(writeAddress({ kind: 'compare', before: codes(sides.before), after: codes(sides.after) })) : null;
    const progress = progressView(all.every((source) => 'file' in source), () => {
        stopJob();
        fillPlace(null);
        cancelled('#side-before');
    });
    show(progress.view);
    announce('Working on the comparison');
    job = startJob({ kind: 'compare', ...sides }, {
        onStage: ({ stage, bytes, position }) => progress.update(stage, bytes, position),
        onFinished: (answer) => {
            // everything is on screen, and nothing more is asked about a comparison
            stopJob();
            if (answer.kind === 'compared') {
                show(comparisonView(answer.comparison, link));
                document.title = `${place.querySelector('h1')?.textContent ?? 'Comparison'} · TickDoctor`;
                announce('The comparison is ready');
            }
        },
        onFailed: fail,
    });
}

const setReportPage = (code: string): void => setPage('report', (files) => openFile(files[0]!), reportForm(code));

function openFile(file: File): void {
    // the address of an earlier report must not stand over another one
    history.pushState(null, '', startAddress());
    setReportPage('');
    openReport({ file });
}

function comparePage(sides: Sides): void {
    const form = compareForm(sides, (chosen) => {
        const all = [...chosen.before, ...chosen.after];
        if (all.every((source) => 'code' in source)) {
            const codes = (sources: Source[]): string[] => sources.flatMap((source) => ('code' in source ? [source.code] : []));
            go(writeAddress({ kind: 'compare', before: codes(chosen.before), after: codes(chosen.after) }));
            return;
        }
        // files have no address, and that of an earlier comparison must not stand over this one
        if (location.hash !== '#compare') {
            history.pushState(null, '', '#compare');
        }
        compare(chosen);
    });
    setPage('compare', (files, event) => form.drop(files, event.clientX, event.clientY),
        h('div', { class: 'intro' },
            h('p', { class: 'title', role: 'heading', 'aria-level': 1 }, 'Did the fix work?'),
            h('p', {}, 'Give reports from before and from after one change, recorded with about as many players. One on each side only proves that a cost is nearly gone. Three or more on each side prove smaller changes.')),
        form.view);
}

/** Shows what the address names. */
function route(): void {
    stopJob();
    fillPlace(null);
    try {
        const address = readAddress(location.hash);
        if (address.kind === 'compare') {
            const sides: Sides = { before: address.before.map((code) => ({ code })), after: address.after.map((code) => ({ code })) };
            comparePage(sides);
            if (sides.before.length && sides.after.length) {
                compare(sides);
            }
        } else {
            setReportPage(address.kind === 'report' ? address.code : '');
            if (address.kind === 'report') {
                openReport({ code: address.code });
            } else {
                show(startView(), false);
            }
        }
    } catch (error) {
        setReportPage('');
        fail({ kind: error instanceof ReportError ? error.kind : 'unexpected', message: error instanceof Error ? error.message : String(error), position: null });
    }
}

/** Opens an address, also when it is the one already open. */
function go(hash: string): void {
    if (location.hash.replace(/^#/, '') === hash) {
        route();
    } else {
        location.hash = hash;
    }
}

function start(): void {
    window.addEventListener('hashchange', route);
    for (const name of ['home', 'nav-report']) {
        // a click on it also has to leave a file, which has no address of its own
        document.querySelector(`#${name}`)!.addEventListener('click', (event) => {
            event.preventDefault();
            go('');
        });
    }
    // its own address would be read as the code of a report
    document.querySelector('.skip')!.addEventListener('click', (event) => {
        event.preventDefault();
        main.focus();
    });
    // going back to an address without # after a file fires no hashchange
    window.addEventListener('popstate', () => {
        if (!location.hash) {
            route();
        }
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
            receive(files, event);
        }
    });
    route();
}

// without these the text that stands in the page says what to do
if ('DecompressionStream' in window && 'timeout' in AbortSignal) {
    start();
}

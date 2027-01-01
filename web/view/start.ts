/**
 * What the page shows before there is a report: how to get a good one.
 *
 * The commands are those of docs/reports.md.
 *
 * @author Braydon (Rainnny)
 */
import { command } from './copy.ts';
import { h } from './dom.ts';

/** How to record a report. */
export function startView(): HTMLElement {
    const way = (title: string, text: string, line: string): HTMLElement => h('div', {}, h('h2', {}, title), h('p', {}, text), command(line));
    return h('article', { class: 'start' },
        h('h1', {}, 'No report yet?'),
        h('p', {}, 'spark is built into newer Paper servers. For others, get it from ', h('a', { href: 'https://spark.lucko.me/download' }, 'spark.lucko.me'), '. Run one of these in the game or the console while the problem is happening, with your players on. spark prints a link when the time is up.'),
        h('div', { class: 'ways' },
            way('The server lags', 'Records ten minutes.', '/spark profiler start --timeout 600'),
            way('It freezes now and then', 'Records only ticks over 100 ms, for 15 minutes.', '/spark profiler start --only-ticks-over 100 --timeout 900'),
            way('A Velocity proxy', 'On BungeeCord it starts with /sparkb.', '/sparkv profiler start --timeout 600 --not-combined')),
        h('p', { class: 'quiet' }, 'Reports are read in your browser and sent nowhere. With a link, the page downloads the report from spark\'s server, and that is its only request.'));
}

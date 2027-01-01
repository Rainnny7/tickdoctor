/**
 * The first page: what this is for, the field for a report, and how to record a
 * good one.
 *
 * The commands are those of docs/reports.md.
 *
 * @author Braydon (Rainnny)
 */
import { command } from './copy.ts';
import { h } from './dom.ts';

/** The first page around the form. */
export function startView(form: HTMLElement): HTMLElement {
    const way = (title: string, text: string, line: string): HTMLElement => h('div', {}, h('h3', {}, title), h('p', { class: 'quiet' }, text), command(line));
    return h('article', { class: 'start' },
        h('div', { class: 'hero' },
            h('h1', { tabindex: -1 }, 'Find out why your Minecraft server lags'),
            h('p', { class: 'lead' }, 'TickDoctor reads a report of the spark profiler and tells you what slows the server down, the most expensive first, and what to do about it.'),
            form,
            h('p', { class: 'privacy' }, h('strong', {}, 'Your report stays with you. '), 'It is read in your browser and sent nowhere. For a link, the page downloads the report from spark\'s server, and that is its only request.')),
        h('section', { class: 'record' },
            h('h2', {}, 'No report yet?'),
            h('ol', { class: 'three' },
                h('li', {}, h('strong', {}, 'Wait for the lag.'), ' Record while it is happening, with your players on.'),
                h('li', {}, h('strong', {}, 'Run this'), ' in the game or the console. It records ten minutes.', command('/spark profiler start --timeout 600')),
                h('li', {}, h('strong', {}, 'Paste the link'), ' that spark prints when the time is up.')),
            h('p', { class: 'quiet' }, 'spark is built into newer Paper servers. For others, get it from ', h('a', { href: 'https://spark.lucko.me/download' }, 'spark.lucko.me'), '.'),
            way('If it only freezes now and then', 'Records only ticks over 100 ms, for 15 minutes.', '/spark profiler start --only-ticks-over 100 --timeout 900'),
            way('For a Velocity proxy', 'On BungeeCord it starts with /sparkb.', '/sparkv profiler start --timeout 600 --not-combined')));
}

/**
 * What is worth knowing and is no cost of the list: the machine, crowded places,
 * plugins that overlap, how many players fit, and the network.
 *
 * @author Braydon (Rainnny)
 */
import { ONE_MOMENT, placeText, typesText } from '../../../src/core/findings/places/index.ts';
import type { Place, ReportResult } from '../../../src/core/result/types.ts';
import { h, list, prose, section, topic, type Child } from '../dom.ts';
import { bytes, count, ms, plural } from '../format.ts';
import { machineView } from './causes.ts';
import { settingChange } from './problem.ts';

const PLACES_SHOWN = 5;

/** The crowded places the report names anywhere, each once, the fullest first. */
function crowdedPlaces({ entities, findings }: ReportResult): Place[] {
    const named = [...entities?.places ?? [], ...[findings?.main, ...findings?.others ?? []].flatMap((group) => group?.problems ?? []).flatMap(({ places }) => places?.places ?? [])];
    return [...new Map(named.map((place) => [`${place.world} ${place.x} ${place.z}`, place])).values()].sort((a, b) => b.entities - a.entities).slice(0, PLACES_SHOWN);
}

function entitiesTopic(result: ReportResult): Child {
    const { entities, report } = result;
    const places = crowdedPlaces(result);
    return entities && topic(places.length ? 'Crowded places' : 'Entities',
        list(places.map((place) => placeText(place, place.typeCount))),
        h('p', {}, `${count(entities.total)} entities in ${plural(entities.chunks, 'chunk')}: `, prose(typesText(entities.types, 5, entities.typeCount)), '.', places.length === 0 && ' No place stands out.'),
        h('p', { class: 'quiet' }, report.kind === 'health' ? `${entities.note} A health report cannot say whether places cost time.` : ONE_MOMENT));
}

function networkTopic({ runtime }: ReportResult): Child {
    const { ping, network } = runtime ?? {};
    return topic('Network and ping',
        ping && h('p', {}, `Ping is ${ms(ping.medianMs)} for a normal player, and over ${ms(ping.p95Ms)} for 1 in 20.`),
        network && h('p', {}, `The machine sends ${bytes(network.sentBytesPerSecond)} and receives ${bytes(network.receivedBytesPerSecond)} a second, in ${count(network.sentPacketsPerSecond)} and ${count(network.receivedPacketsPerSecond)} packets. This counts all that runs on it.`));
}

/** The part "Also worth knowing". */
export function besideView(result: ReportResult): Child {
    const { findings, health, overlaps, worthChecking } = result;
    return section('Also worth knowing',
        topic('The machine and Java', machineView((findings?.machine ?? []).filter(({ likelyCause }) => !likelyCause))),
        topic('Beside the tick', health && health.concerns.length > 0 && h('ul', { class: 'causes' }, health.concerns.map(({ title, advice }) => h('li', {}, h('strong', {}, title), h('p', {}, advice))))),
        entitiesTopic(result),
        topic('Plugins or mods that do the same job', list(overlaps.map(({ text }) => text))),
        topic('How many players it can hold', findings?.capacity && h('p', {}, prose(findings.capacity.text))),
        networkTopic(result),
        topic('Settings worth checking', worthChecking.length > 0 && [h('p', { class: 'quiet' }, 'They ask for far more work than the default. Nothing proves that they cost anything here.'), worthChecking.map(settingChange)]));
}

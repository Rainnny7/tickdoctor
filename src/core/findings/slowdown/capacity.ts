/**
 * How much tick time a player adds, and near how many players a normal tick would
 * reach its limit, from the minutes of one recording.
 *
 * It takes a normal tick as a fixed part and an equal part for each player. A cost
 * per player fits when the ticks, with that much taken off for everyone on, no longer
 * follow the player count more than they do with the minutes moved along the recording
 * (see chance.ts). The range is every cost that fits, and a bit. No cost at all has to be one that
 * does not, so chance alone gives no estimate.
 *
 * @author Braydon (Rainnny)
 */
import type { Model } from '../../format/types.ts';
import type { PlayerCapacity, Range } from '../types.ts';
import { arrangementsOf, CHANCE_LEVEL, ranksOf } from './chance.ts';
import { median, minutesOf } from './minutes.ts';

/** A player count has to rise and fall for a while to tell its part from everything else. */
const MIN_MINUTES = 20;
/** The player count has to differ this much between its quiet and its busy minutes, in players ... */
const MIN_SPREAD = 5;
/** ... and as a part of the busy ones. Below it the line to zero and to the limit is mostly guessed. */
const MIN_SPREAD_PART = 0.2;
/** The highest cost per player that fits, against the lowest. A wider range helps nobody. */
const WIDEST = 3;
/**
 * How far past the most players seen an estimate may go. The equal cost per player is
 * only known to hold in between, and what players do to each other, such as seeing or
 * pushing one another, grows faster than their number. At half as many again, a server
 * where all of the cost grew that way would already take half as long again as estimated.
 */
const FARTHEST = 1.5;
/**
 * How much wider than the costs that fit the range is made. Minutes that hang together
 * make the test a little too sure: on made-up servers with a known cost per player, the
 * plain range missed it in up to 1 of 5 recordings.
 */
const WIDENED = 1.5;
/** Steps in which costs per player are tried. */
const STEP = 1.03;

const tenth = (value: number): string => value.toFixed(value < 0.1 ? 3 : value < 1 ? 2 : value < 10 ? 1 : 0);

function rangeText({ low, high }: Range, text: (value: number) => string): string {
    return text(low) === text(high) ? `about ${text(low)}` : `${text(low)} to ${text(high)}`;
}

/** The costs per player that fit the minutes, or null when no cost at all does too, or the range is too wide. */
function costsThatFit(players: number[], medians: number[]): Range | null {
    const places = ranksOf(players);
    const arrangements = arrangementsOf(players.length);
    const left = (cost: number): number[] => ranksOf(medians.map((value, i) => value - cost * players[i]!));
    /** How far what is left of the ticks follows the player count of the minutes `at`. */
    const follows = (ranks: number[], at: number[]): number => ranks.reduce((all, rank, i) => all + rank * places[at[i]!]!, 0);
    const fits = (cost: number): boolean => {
        const ranks = left(cost);
        const found = Math.abs(follows(ranks, arrangements[0]!)) - 1e-9;
        return arrangements.filter((at) => Math.abs(follows(ranks, at)) >= found).length > arrangements.length * CHANCE_LEVEL;
    };
    const tooLow = (cost: number): boolean => follows(left(cost), arrangements[0]!) > 0;
    if (!tooLow(0) || fits(0)) {
        return null;
    }
    // the cost that leaves nothing of the player count in the ticks is the middle of the range
    let low = 0;
    let high = median(medians) / Math.max(...players);
    while (tooLow(high)) {
        low = high;
        high *= 2;
    }
    for (let i = 0; i < 30; i++) {
        const middle = (low + high) / 2;
        [low, high] = tooLow(middle) ? [middle, high] : [low, middle];
    }
    let least = high;
    let most = high;
    for (let factor = STEP; factor <= WIDEST; factor *= STEP) {
        least = fits(high / factor) ? high / factor : least;
        most = fits(high * factor) ? high * factor : most;
    }
    const range = { low: high - (high - least) * WIDENED, high: high + (most - high) * WIDENED };
    return range.low > 0 && range.high <= range.low * WIDEST ? range : null;
}

/** The estimate, or why there is none. Null when nobody would expect one. */
export function estimateCapacity(model: Model, idealMs: number): PlayerCapacity | null {
    const minutes = minutesOf(model);
    const players = minutes.map(({ stats }) => stats.players ?? 0);
    if (minutes.length < MIN_MINUTES || Math.max(...players) === 0) {
        return null;
    }
    const sorted = [...players].sort((a, b) => a - b);
    const seen: Range = { low: sorted[0]!, high: sorted.at(-1)! };
    const farthest = Math.floor(seen.high * FARTHEST);
    const none = (why: string): PlayerCapacity => ({
        status: 'cannot-tell', minutes: minutes.length, seen, msPerPlayer: null, emptyMs: null, limit: null, farthest,
        text: `How many players the server can hold cannot be told from this recording: ${why}`,
    });

    // a tenth at each end may be a single odd minute
    const [quiet, busy] = [sorted[Math.floor(sorted.length * 0.1)]!, sorted[Math.ceil(sorted.length * 0.9) - 1]!];
    if (busy - quiet < Math.max(MIN_SPREAD, busy * MIN_SPREAD_PART)) {
        return none(`the player count changed too little (${rangeText(seen, String)}).`);
    }
    // after a single rise or fall, whatever else is different since then would seem to belong to the players
    const crowded = players.map((count) => count > (quiet + busy) / 2);
    if (crowded.filter((value, i) => i > 0 && value !== crowded[i - 1]).length < 2) {
        return none(`the player count rose or fell only once (${rangeText(seen, String)}), so anything else that changed since then would count as theirs.`);
    }
    const medians = minutes.map(({ medianMs }) => medianMs);
    const costs = costsThatFit(players, medians);
    if (!costs) {
        return none(`the length of a normal tick did not follow the player count (${rangeText(seen, String)}) clearly enough.`);
    }

    // the other end of the line moves with its slope, and by how far a usual minute is off the line
    const ends = [costs.low, costs.high].map((cost) => {
        const left = medians.map((value, i) => value - cost * players[i]!);
        const level = median(left);
        const off = median(left.map((value) => Math.abs(value - level)));
        return { cost, low: Math.max(0, level - off), high: Math.max(0, level + off) };
    });
    const emptyMs: Range = { low: Math.min(...ends.map((end) => end.low)), high: Math.max(...ends.map((end) => end.high)) };
    const low = Math.max(0, Math.min(...ends.map((end) => (idealMs - end.high) / end.cost)));
    const high = Math.max(0, ...ends.map((end) => (idealMs - end.low) / end.cost));
    const limit = low > farthest ? null : { low: Math.floor(low), high: high > farthest ? null : Math.ceil(high) };
    const where = !limit
        ? `The limit of ${idealMs} ms is past ${farthest} players, which is too far beyond the ${seen.high} seen here to say where.`
        : limit.high === null
            ? `It would reach its limit of ${idealMs} ms at ${limit.low} players or more. How many more is too far beyond the ${seen.high} seen here to say.`
            : `It would reach its limit of ${idealMs} ms near ${rangeText({ low: limit.low, high: limit.high }, String)} players.`;
    return {
        status: 'estimate', minutes: minutes.length, seen, msPerPlayer: costs, emptyMs, limit, farthest,
        text: `Each player adds ${rangeText(costs, tenth)} ms to a normal tick, which would take ${rangeText(emptyMs, tenth)} ms with nobody on. ${where} `
            + `This comes from ${minutes.length} minutes with ${rangeText(seen, String)} players. It assumes that players keep doing the same things and that nothing else changes. `
            + 'Players who join also load chunks, so arriving costs more than being there.',
    };
}

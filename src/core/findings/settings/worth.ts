/**
 * Settings that ask for far more work than the default, for a server that has a
 * problem. Nothing measured what they cost, so this list stays apart from the
 * ranked problems and leaves out what those already name.
 *
 * @author Braydon (Rainnny)
 */
import type { SettingAdvice } from '../types.ts';
import { adviseOne, show, type SettingsContext } from './advice.ts';
import { DIAL_IDS, dialOf } from './dials.ts';

/** Less than this many times the usual work is a matter of taste. */
const TIMES_USUAL = 2;
const MAX_LISTED = 5;

/** How many times the work of the default a value asks for. Null when that is not known. */
function timesUsual({ id, now, default: usual }: SettingAdvice): number | null {
    const dial = dialOf(id);
    if (!dial?.grows || typeof now !== 'number' || typeof usual !== 'number') {
        return null;
    }
    if (now === 0 && dial.zero === 'no limit') {
        return Infinity;
    }
    if (dial.grows === 'area') {
        return ((2 * now + 1) / (2 * usual + 1)) ** 2;
    }
    return dial.less === 'higher' ? usual / now : now / usual;
}

/** The settings worth a look, the furthest from the default first. `named` are the ids that a problem already speaks of. */
export function worthChecking(context: SettingsContext, named: ReadonlySet<string>): SettingAdvice[] {
    if (context.healthy) {
        return [];
    }
    return DIAL_IDS.filter((id) => !named.has(id))
        .flatMap((id) => adviseOne(id, 100, context))
        .flatMap((advice) => {
            const times = advice.status === 'change' ? timesUsual(advice) : null;
            return times !== null && times >= TIMES_USUAL ? [{ advice, times }] : [];
        })
        .sort((a, b) => b.times - a.times)
        .slice(0, MAX_LISTED)
        .map(({ advice, times }) => ({
            ...advice,
            reason: `The default is ${show(advice.default!)}. ${Number.isFinite(times) ? `This can mean up to ${times >= 10 ? times.toFixed(0) : times.toFixed(1)} times the work for this one job` : '0 removes the limit'}, but nothing in the report shows that it costs much here.`,
        }));
}

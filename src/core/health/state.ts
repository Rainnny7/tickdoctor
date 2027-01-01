/**
 * What the server looked like when a report was made, as far as it bears on the
 * findings: settings far from their default, and plugins that do the same job.
 *
 * None of this is measured time. It is worked out beside the findings and never
 * changes them.
 *
 * @author Braydon (Rainnny)
 */
import { openSettings } from '../findings/settings/files.ts';
import { knownSettings, type SettingsContext } from '../findings/settings/advice.ts';
import { worthChecking } from '../findings/settings/worth.ts';
import type { FindingsResult, KnownSetting, SettingAdvice } from '../findings/types.ts';
import type { Model } from '../format/types.ts';
import { findOverlaps, type Overlap, type OverlapGroup } from '../plugins/overlaps.ts';
import { targetOf, type Setting } from '../rules/index.ts';
import { isGameClient } from '../classify/threads.ts';

/** The state of the server at one moment. */
export interface ServerState {
    /** Settings that ask for far more work than the default and that no problem names. Empty while the server keeps up. */
    worthChecking: SettingAdvice[];
    /** Installed plugins or mods that do the same job. */
    overlaps: Overlap[];
    /** Every setting of the catalogue that the report has a value for. */
    knownSettings: KnownSetting[];
}

/** The catalogues, and the settings files of the report as spark wrote them. */
export interface StateSettings {
    catalogue: Map<string, Setting>;
    files: Record<string, string> | undefined;
    overlapGroups: OverlapGroup[];
}

/** The percent of the tick's busy time each plugin takes in the ranked problems. */
function measuredPlugins({ measure, main }: FindingsResult): Map<string, number> {
    const measured = new Map<string, number>();
    for (const { owner, cost } of measure === 'time' && main ? main.problems : []) {
        if (owner.type === 'plugin') {
            measured.set(owner.name, (measured.get(owner.name) ?? 0) + cost.percent);
        }
    }
    return measured;
}

/** Works out the state for a judged report. */
export function stateOf(model: Model, findings: FindingsResult, settings: StateSettings): ServerState {
    const { verdict } = findings;
    const target = targetOf(model);
    // one freeze says nothing about the settings, and an unknown verdict shows no problem
    const slow = verdict.level === 'overloaded' || (verdict.level === 'spikes' && verdict.pattern?.kind !== 'once');
    const named = new Set([findings.main, ...findings.others].flatMap((group) => group?.problems ?? []).flatMap((problem) => problem.settings.map(({ id }) => id)));
    const context: SettingsContext = {
        catalogue: settings.catalogue,
        files: openSettings(settings.files),
        gameRules: model.metadata.platform_statistics?.world?.game_rules ?? [],
        target,
        healthy: false,
        crowds: findings.crowds,
    };
    return {
        worthChecking: slow && !isGameClient(model) ? worthChecking(context, named) : [],
        knownSettings: knownSettings(context),
        overlaps: findOverlaps(settings.overlapGroups, model.metadata.sources, target.platform, measuredPlugins(findings), model.classSources),
    };
}

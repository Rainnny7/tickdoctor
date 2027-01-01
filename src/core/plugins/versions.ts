/**
 * Orders the version numbers of plugins and mods, which follow no single format.
 * Says when two cannot be ordered, where a guess could send someone backwards.
 *
 * @author Braydon (Rainnny)
 */

/** A version split into what orders it. */
export interface PluginVersion {
    numbers: number[];
    /** How early a pre-release is, or null for a release. */
    stage: { rank: number; number: number | null } | null;
    build: number | null;
    /** Words whose meaning is unknown, such as a variant name. */
    extra: string;
}

const LOADERS = new Set(['bukkit', 'spigot', 'paper', 'purpur', 'folia', 'fabric', 'quilt', 'forge', 'neoforge', 'velocity', 'bungee', 'bungeecord', 'waterfall', 'universal', 'all']);
const STAGES: Record<string, number> = { dev: 0, snapshot: 0, alpha: 1, beta: 2, pre: 3, rc: 4 };

/**
 * Reads a version such as `v2.1.0-SNAPSHOT+45` or `fabric-0.6.13+mc1.21.1`, or
 * null when there is no number to go by.
 *
 * @param minecraft Minecraft versions that may be part of the text and do not order it
 */
export function parseVersion(text: string, minecraft: readonly string[] = []): PluginVersion | null {
    let parts = text.toLowerCase().slice(0, 100).split(/[-+_\s()[\]]+/)
        .filter((part) => part !== '' && !LOADERS.has(part) && !/^v?mc\.?\d+(?:\.[\dx]+)*$/.test(part) && part !== 'mc');
    const dotted = (part: string): boolean => /^v?\d+\.\d/.test(part);
    const others = parts.filter((part) => dotted(part) && !minecraft.includes(part));
    if (others.length) {
        parts = parts.filter((part) => !minecraft.includes(part));
    }
    // a dotted number is the version, wherever it stands
    let start = parts.findIndex(dotted);
    if (start < 0) {
        start = parts.findIndex((part) => /^v?\d/.test(part));
    }
    const match = start < 0 ? null : /^v?(\d{1,10}(?:\.\d{1,10})*)\.?(.*)$/.exec(parts[start]!);
    if (!match) {
        return null;
    }
    const version: PluginVersion = { numbers: match[1]!.split('.').map(Number), stage: null, build: null, extra: '' };
    const extra: string[] = [];
    for (const part of [match[2]!, ...parts.slice(start + 1)]) {
        const stage = /^(dev|snapshot|alpha|beta|pre|rc)\.?(\d{0,9})$/.exec(part);
        const build = /^(?:b|build\.?|#)?(\d{1,10})$/.exec(part);
        if (stage) {
            version.stage = { rank: STAGES[stage[1]!]!, number: stage[2] ? Number(stage[2]) : null };
        } else if (build) {
            version.build ??= Number(build[1]);
        } else if (part !== '' && part !== 'build' && part !== 'release' && part !== 'final' && !/^g?(?=[a-f]*\d)[\da-f]{6,40}$/.test(part)) {
            // commit hashes say nothing about order, other words may
            extra.push(part);
        }
    }
    version.extra = extra.join(' ');
    return version;
}

/** Whether a version names a build made between releases: one called so, or with the hash of a commit. */
export const isDevelopmentBuild = (text: string): boolean =>
    text.toLowerCase().split(/[-+_.\s()[\]]+/).some((part) => /^(dev|snapshot|nightly)\d*$/.test(part) || /^g?(?=[a-f]*\d)(?=\d*[a-f])[\da-f]{7,40}$/.test(part));

/** Positive when `a` is newer than `b`, 0 when they are the same, null when that cannot be told. */
export function compareVersions(a: PluginVersion, b: PluginVersion): number | null {
    // 2026.3 and 3.1 are two ways of numbering, not two places in one
    if ((a.numbers[0]! >= 1000) !== (b.numbers[0]! >= 1000)) {
        return null;
    }
    for (let i = 0; i < Math.max(a.numbers.length, b.numbers.length); i++) {
        const difference = (a.numbers[i] ?? 0) - (b.numbers[i] ?? 0);
        if (difference !== 0) {
            return Math.sign(difference);
        }
    }
    if (a.extra !== b.extra) {
        return null;
    }
    if (!a.stage !== !b.stage) {
        return a.stage ? -1 : 1;
    }
    if (a.stage && b.stage) {
        const difference = a.stage.rank - b.stage.rank || (a.stage.number ?? 0) - (b.stage.number ?? 0);
        if (difference !== 0) {
            return Math.sign(difference);
        }
        if ((a.build === null) !== (b.build === null)) {
            return null;
        }
    }
    return a.build === null || b.build === null ? 0 : Math.sign(a.build - b.build);
}

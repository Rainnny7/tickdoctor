/**
 * What the threads of a proxy say about how it is doing.
 *
 * @author Braydon (Rainnny)
 */

/**
 * What a proxy suffers from.
 *
 * blocked-network-thread  a plugin waits on a thread that carries players
 * full-network-thread     such a thread has hardly any time left
 * plugin-on-network       a plugin works a lot on those threads
 * slow-handler            a plugin makes single logins, pings or other events wait
 * machine-busy            the machine has no processor time left
 * collector               Java stops everything too long or too often to clean memory
 */
export type ProxyCause = 'blocked-network-thread' | 'full-network-thread' | 'plugin-on-network' | 'slow-handler' | 'machine-busy' | 'collector';

/** The figures a verdict on a proxy was based on. */
export interface ProxyFigures {
    /** Null without a sign of a problem. */
    cause: ProxyCause | null;
    /** Threads that carry the traffic of players. */
    networkThreads: number;
    /** Whether the report shows several of them as one, so that a single full one can hide in the average. */
    combined: boolean;
    /** Part of their time they worked, on average. Null without such threads. */
    awakePercent: number | null;
    /** Part of their time that plugins kept them waiting. */
    blockedPercent: number | null;
    /** The plugin behind `cause`, and its method that cost most. */
    plugin: string | null;
    method: string | null;
}

/** Which threads of a proxy a problem is on: those that carry players, those of plugins, or others. */
export type ProxyThreads = 'network' | 'plugin' | 'other';

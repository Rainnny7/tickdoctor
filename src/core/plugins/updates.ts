/**
 * What a lookup of newer versions found. The lookup itself needs the network and is
 * in src/plugins/updates.ts.
 *
 * @author Braydon (Rainnny)
 */
export type Site = 'Modrinth' | 'Hangar';

/**
 * 'sure': the project has the name and published the version in use. 'likely': a large project of that name, but the
 * version in use is not among its versions. 'unsure': it may be another project.
 */
export type Certainty = 'sure' | 'likely' | 'unsure';

export interface NewestVersion {
    version: string;
    /** yyyy-mm-dd. */
    date: string;
    url: string;
    site: Site;
}

export interface PluginUpdate {
    name: string;
    /** The version the report gives. */
    current: string | null;
    status: 'newer' | 'none newer' | 'cannot compare' | 'no suitable version' | 'several projects' | 'not found' | 'not checked';
    /** Null when no one project was matched. */
    certainty: Certainty | null;
    /** The newest version that fits the server. Set for 'newer', 'none newer' and 'cannot compare'. */
    newest: NewestVersion | null;
    /** The matched project, or all that fit the name. */
    projects: string[];
    /** One or two sentences that say all of the above, and why when there is no version. */
    text: string;
}

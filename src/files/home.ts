/**
 * Where this computer keeps what belongs to TickDoctor: the config, saved results
 * and the index of your source. TICKDOCTOR_HOME moves it.
 *
 * @author Braydon (Rainnny)
 */
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';

/** The folder. It may not exist yet. */
export const homeFolder = (): string => resolve(process.env['TICKDOCTOR_HOME'] || join(homedir(), '.tickdoctor'));

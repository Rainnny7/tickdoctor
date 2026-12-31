/**
 * The worker as text. build/web.ts puts the bundled worker here.
 *
 * It travels inside the page because a worker started from a blob keeps to the
 * Content-Security-Policy of the page. One started from its own file would not.
 *
 * @author Braydon (Rainnny)
 */
export const WORKER_CODE: string = '';

/**
 * Asks a public API for JSON within limits: a time limit for each request and
 * for all of them, a size limit on answers, no redirects, and the waits the
 * site asks for.
 *
 * Nothing but the address and the name of this tool is sent.
 *
 * @author Braydon (Rainnny)
 */
const REQUEST_MS = 10_000;
const MAX_BYTES = 8 * 1024 * 1024;

/** A request that got no usable answer. The message is written here and safe to print. */
export class LookupError extends Error {
    override name = 'LookupError';
}

/** Asks for JSON, or null when the site has nothing at that address. */
export type GetJson = (url: string) => Promise<unknown>;

export interface ClientOptions {
    fetch: typeof fetch;
    /** The time, in ms since 1970, after which nothing more is asked. */
    deadline: number;
    /** The least time between two requests to a host, by host name. */
    spacing?: Record<string, number>;
}

export function createClient({ fetch: request, deadline, spacing = {} }: ClientOptions): GetJson {
    /** When a host may be asked next. */
    const next = new Map<string, number>();

    const waitForTurn = async (host: string): Promise<void> => {
        for (;;) {
            const now = Date.now();
            const at = next.get(host) ?? 0;
            if (Math.max(now, at) >= deadline) {
                throw new LookupError(at > now ? `${host} asked to wait longer than there is time for` : 'the time for the lookup ran out');
            }
            if (at <= now) {
                next.set(host, now + (spacing[host] ?? 0));
                return;
            }
            await new Promise((done) => setTimeout(done, at - now));
        }
    };
    const holdBack = (host: string, seconds: number): void => {
        next.set(host, Math.max(next.get(host) ?? 0, Date.now() + seconds * 1000));
    };

    return async (url) => {
        const { host } = new URL(url);
        for (let attempt = 0; ; attempt++) {
            await waitForTurn(host);
            let response: Response;
            let text: string;
            try {
                response = await request(url, {
                    headers: { 'user-agent': 'spark-reader', accept: 'application/json' },
                    redirect: 'error',
                    signal: AbortSignal.timeout(Math.max(1, Math.min(REQUEST_MS, deadline - Date.now()))),
                });
                const seconds = Number(response.headers.get('retry-after') ?? response.headers.get('x-ratelimit-reset') ?? NaN);
                if (response.status === 429) {
                    await response.body?.cancel();
                    holdBack(host, Number.isFinite(seconds) ? Math.max(1, seconds) : 5);
                    if (attempt === 0) {
                        continue;
                    }
                    throw new LookupError(`${host} has too many requests from this address`);
                }
                if (response.headers.get('x-ratelimit-remaining') === '0' && seconds > 0) {
                    holdBack(host, seconds);
                }
                if (!response.ok) {
                    await response.body?.cancel();
                    if (response.status === 404) {
                        return null;
                    }
                    throw new LookupError(`${host} answered with status ${response.status}`);
                }
                text = await readLimited(response, host);
            } catch (error) {
                if (error instanceof LookupError) {
                    throw error;
                }
                throw new LookupError(`${host} could not be reached`);
            }
            try {
                return JSON.parse(text) as unknown;
            } catch {
                throw new LookupError(`${host} did not answer with JSON`);
            }
        }
    };
}

async function readLimited(response: Response, host: string): Promise<string> {
    const chunks: Uint8Array[] = [];
    let size = 0;
    for await (const chunk of response.body ?? []) {
        size += chunk.length;
        if (size > MAX_BYTES) {
            throw new LookupError(`${host} sent more than ${MAX_BYTES / 1024 / 1024} MB`);
        }
        chunks.push(chunk);
    }
    return Buffer.concat(chunks).toString('utf8');
}

/**
 * Works out which report a code, link or path means. Runs in a browser too.
 *
 * @author Braydon (Rainnny)
 */
import type { SparkType } from '../core/format/types.ts';
import { ReportError } from './errors.ts';

const BYTEBIN = 'https://spark-usercontent.lucko.me';
const SPARK_HOSTS = ['spark.lucko.me', new URL(BYTEBIN).hostname];
const CODE = /^[a-zA-Z0-9]{6,20}$/;
/** A link of spark's server as people copy it, without https. Only these, so that a relative path stays a path. */
const BARE_LINK = new RegExp(`^(?:${SPARK_HOSTS.map((host) => host.replaceAll('.', '\\.')).join('|')})/`, 'i');

/** What spark's server calls each kind of report. */
export const CONTENT_TYPES: Record<string, SparkType> = {
    'application/x-spark-sampler': 'sampler',
    'application/x-spark-heap': 'heap',
    'application/x-spark-health': 'health',
};

/** Where a report is. */
export type Target = { kind: 'url'; url: string; code: string } | { kind: 'file'; path: string; code: string };

/** Without `URL.canParse`, which browsers learned only late in 2023. */
function urlOf(text: string): URL | null {
    try {
        return new URL(text);
    } catch {
        return null;
    }
}

/**
 * Works out what the user named. With `sparkOnly`, for callers that pass on what
 * others wrote, links lead to spark's server alone.
 */
export function parseTarget(target: string, { sparkOnly = false } = {}): Target {
    if (CODE.test(target)) {
        return { kind: 'url', url: `${BYTEBIN}/${target}`, code: target };
    }
    const link = BARE_LINK.test(target) ? `https://${target}` : target;
    if (/^[a-z][a-z\d+.-]+:\/\//i.test(link)) {
        const url = urlOf(link);
        const code = url?.pathname.replace(/^\/+|\/+$/g, '') ?? '';
        if (url && /^https?:$/.test(url.protocol)) {
            if (SPARK_HOSTS.includes(url.host) && CODE.test(code)) {
                return { kind: 'url', url: `${BYTEBIN}/${code}`, code };
            }
            if (!sparkOnly && !SPARK_HOSTS.includes(url.host)) {
                return { kind: 'url', url: link, code };
            }
        }
        throw new ReportError('link', 'this is not a link to a spark report. They look like https://spark.lucko.me/YOUR_CODE');
    }
    if (sparkOnly && /^[\\/]{2}/.test(target)) {
        throw new Error('only files on this computer can be read, not network paths');
    }
    return { kind: 'file', path: target, code: target };
}

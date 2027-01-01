/**
 * Numbers and times as people read them.
 *
 * @author Braydon (Rainnny)
 */
export const count = (value: number): string => value.toLocaleString('en-US', { maximumFractionDigits: 0 });
export const percent = (value: number): string => `${value >= 10 ? value.toFixed(0) : value >= 0.05 ? value.toFixed(1) : 'under 0.1'}%`;
export const ms = (value: number): string => `${value >= 100 ? count(value) : value.toFixed(1)} ms`;

/** Bytes in the unit that fits. */
export const bytes = (value: number): string => (value >= 1024 ** 3 ? `${(value / 1024 ** 3).toFixed(1)} GB`
    : value >= 1024 ** 2 ? `${(value / 1024 ** 2).toFixed(value >= 100 * 1024 ** 2 ? 0 : 1)} MB` : `${Math.ceil(value / 1024)} KB`);

/** A length of time in its largest units. */
export function duration(value: number): string {
    const seconds = Math.round(value / 1000);
    const minutes = Math.round(value / 60_000);
    return seconds < 120 ? `${seconds} second${seconds === 1 ? '' : 's'}` : minutes < 120 ? `${minutes} minutes` : minutes < 2880 ? `${Math.round(minutes / 60)} hours` : `${Math.round(minutes / 1440)} days`;
}

/** A moment, in the time zone of the visitor. */
export const moment = (iso: string): string => new Date(iso).toLocaleString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' });
/** The day only. */
export const day = (iso: string): string => new Date(iso).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' });
/** The time of day only. */
export const clock = (iso: string): string => new Date(iso).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' });

export const plural = (many: number, name: string): string => `${count(many)} ${name}${many === 1 ? '' : 's'}`;

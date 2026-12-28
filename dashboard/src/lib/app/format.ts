import { live } from './live.svelte.js';

const zone = () => live.state?.timezone ?? 'UTC';
const dayKey = (at: number) => new Intl.DateTimeFormat('en-CA', { timeZone: zone(), dateStyle: 'short' }).format(at);

/** "Today", "Yesterday", "Tomorrow" or "Mon 22 Dec", in the time zone jobs use. */
export function day(at: number): string {
	const key = dayKey(at);
	const near = { Today: 0, Yesterday: -1, Tomorrow: 1 };
	for (const [name, offset] of Object.entries(near)) if (key === dayKey(Date.now() + offset * 86_400_000)) return name;
	return new Intl.DateTimeFormat('en-GB', { timeZone: zone(), weekday: 'short', day: 'numeric', month: 'short' }).format(at).replace(',', '');
}
/** A day written as YYYY-MM-DD, as "Mon 22 Dec". */
export const dayName = (d: string) => new Intl.DateTimeFormat('en-GB', { timeZone: 'UTC', weekday: 'short', day: 'numeric', month: 'short' }).format(new Date(`${d}T12:00:00Z`)).replace(',', '');
export const money = (n: number) => `$${n.toFixed(2).replace(/\.00$/, '')}`;
/** How far through a goal is, such as "Day 12 of 31". */
export function progress(g: { start: string; due: string | null }): string {
	const days = (from: string, to: string) => Math.round((Date.parse(to) - Date.parse(from)) / 86_400_000);
	const today = dayKey(Date.now());
	if (today < g.start) return `Starts ${dayName(g.start)}`;
	if (!g.due) return `Since ${dayName(g.start)}`;
	return today > g.due ? `Ended ${dayName(g.due)}` : `Day ${days(g.start, today) + 1} of ${days(g.start, g.due) + 1}`;
}
export const goalStatus = { draft: 'Not started', active: 'Under way', paused: 'Paused', done: 'Finished', dropped: 'Dropped' };
export const clock = (at: number) => new Intl.DateTimeFormat('en-GB', { timeZone: zone(), hour: '2-digit', minute: '2-digit' }).format(at);
export const moment = (at: number) => `${day(at)} ${clock(at)}`;

export function length(ms: number): string {
	const s = Math.max(1, Math.round(ms / 1000));
	if (s < 60) return `${s} s`;
	const m = Math.floor(s / 60);
	return m < 60 ? `${m} min${s % 60 ? ` ${s % 60} s` : ''}` : `${Math.floor(m / 60)} h ${m % 60} min`;
}

export function tokens(n: number): string {
	if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M tokens`;
	return n >= 1000 ? `${Math.round(n / 1000)}k tokens` : `${n} tokens`;
}

export const zoneName = (z: string) => ({ 'Europe/London': 'UK time', UTC: 'UTC', 'Europe/Paris': 'Central European time' })[z] ?? z.replace(/_/g, ' ');

const minutes = [5, 10, 15, 30];
const days = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
export const everyOptions = [...minutes.map((n) => `Every ${n} minutes`), 'Every hour', 'Every day', 'Every weekday', ...days.slice(1), days[0]]
	.map((d) => (days.includes(d) ? `Every ${d}` : d))
	.concat('Custom');
export const needsTime = (every: string) => !/minutes|hour|Custom/.test(every);

/** The plain-English version of a schedule. Anything unusual stays as "Custom". */
export function fromCron(cron: string): { every: string; time: string } {
	const [m, h, dom, mon, dow, ...rest] = cron.trim().split(/\s+/);
	const custom = { every: 'Custom', time: '09:00' };
	if (rest.length || dom !== '*' || mon !== '*') return custom;
	if (h === '*' && dow === '*') {
		const n = Number(m?.match(/^\*\/(\d+)$/)?.[1]);
		if (minutes.includes(n)) return { every: `Every ${n} minutes`, time: '09:00' };
		return m === '0' ? { every: 'Every hour', time: '09:00' } : custom;
	}
	if (!/^\d+$/.test(m ?? '') || !/^\d+$/.test(h ?? '')) return custom;
	const time = `${h.padStart(2, '0')}:${m.padStart(2, '0')}`;
	if (dow === '*') return { every: 'Every day', time };
	if (dow === '1-5') return { every: 'Every weekday', time };
	return /^[0-7]$/.test(dow) ? { every: `Every ${days[Number(dow) % 7]}`, time } : custom;
}

export function toCron(every: string, time: string): string {
	const n = every.match(/^Every (\d+) minutes$/)?.[1];
	if (n) return `*/${n} * * * *`;
	if (every === 'Every hour') return '0 * * * *';
	const [h, m] = (time || '09:00').split(':').map(Number);
	const dow = every === 'Every day' ? '*' : every === 'Every weekday' ? '1-5' : days.indexOf(every.replace('Every ', ''));
	return `${m} ${h} * * ${dow}`;
}

export function when(cron: string): string {
	const { every, time } = fromCron(cron);
	return every === 'Custom' ? `Custom: ${cron}` : needsTime(every) ? `${every} at ${time}` : every;
}

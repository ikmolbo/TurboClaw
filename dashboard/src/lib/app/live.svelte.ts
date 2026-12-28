import { toast } from 'svelte-sonner';
import { resolve } from '$app/paths';
import type { Saved, State } from '../../../../src/dashboard/types';

export type * from '../../../../src/dashboard/types';

/** What TurboClaw last told us. Pages are only shown once `state` is there. */
export const live = $state<{ state: State | null; offline: boolean; restarting: boolean }>({ state: null, offline: false, restarting: false });

let latest = '';
let asked = 0;

export async function api<T = unknown>(method: string, path: string, body?: unknown): Promise<T> {
	const response = await fetch(`${resolve('/')}api/${path}`.replace('//api', '/api'), {
		method,
		headers: { 'content-type': 'application/json', 'x-turboclaw': '1' },
		body: body === undefined ? undefined : JSON.stringify(body)
	});
	const result = await response.json().catch(() => null);
	if (!response.ok || result === null) throw new Error(result?.error ?? 'TurboClaw didn’t answer. Try again in a moment.');
	return result as T;
}

export async function refresh() {
	const mine = ++asked;
	try {
		const next = await api<State>('GET', 'state');
		if (mine !== asked) return; // a newer answer is on its way
		live.offline = false;
		const text = JSON.stringify(next);
		if (text !== latest) {
			latest = text;
			live.state = next;
		}
	} catch {
		if (mine === asked) live.offline = true;
	}
}

/** Keep up to date while the page is being looked at. */
export function keepFresh() {
	refresh();
	const timer = setInterval(() => document.hidden || refresh(), 5000);
	const shown = () => document.hidden || refresh();
	document.addEventListener('visibilitychange', shown);
	return () => {
		clearInterval(timer);
		document.removeEventListener('visibilitychange', shown);
	};
}

export const showError = (error: unknown) => toast.error(error instanceof Error ? error.message : String(error));

/** Make a change, say so, and offer to undo it. Returns null if it didn't work. */
export async function change<T extends Saved>(work: Promise<T>, message: string, undone?: () => void): Promise<T | null> {
	try {
		const result = await work;
		await refresh();
		const undo = result.undo;
		toast.success(message, undo ? { duration: 8000, action: { label: 'Undo', onClick: () => void undoChange(undo, undone) } } : undefined);
		return result;
	} catch (error) {
		showError(error);
		return null;
	}
}

export async function undoChange(id: string, undone?: () => void) {
	try {
		await api('POST', `undo/${id}`, {});
		await refresh();
		toast.success('Undone');
		undone?.();
	} catch (error) {
		showError(error);
	}
}

export async function restart() {
	const before = live.state?.power.startedAt;
	try {
		await api('POST', 'power/restart', {});
	} catch (error) {
		return showError(error);
	}
	live.restarting = true;
	for (let i = 0; i < 90 && live.restarting; i++) {
		await new Promise((r) => setTimeout(r, 1000));
		await refresh();
		if (!live.offline && live.state?.power.startedAt !== before) {
			live.restarting = false;
			toast.success('TurboClaw restarted');
			return;
		}
	}
	live.restarting = false;
	toast.error('TurboClaw hasn’t come back yet. It may need starting on the machine it runs on.');
}

export const agentName = (id: string) => live.state?.agents.find((a) => a.id === id)?.name ?? (id || 'Command');
export const names = (ids: string[]) => ids.map(agentName).join(', ');
const enc = encodeURIComponent;
export const url = (...parts: string[]) => parts.map(enc).join('/');

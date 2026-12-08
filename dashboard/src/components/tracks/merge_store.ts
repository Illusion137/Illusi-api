'use client';

import { useSyncExternalStore } from 'react';
import type { TrackSummary } from '@/lib/types';

/** More than this apart in length is another recording. */
export const MERGE_GAP_MS = 1500;
const KEY = 'illusi-admin:merge';

export interface MergePicks { tracks: TrackSummary[]; survivor: string | null }
const EMPTY: MergePicks = { tracks: [], survivor: null };

let state: MergePicks = EMPTY;
let loaded = false;
const listeners = new Set<() => void>();

function load() {
	if (loaded) return;
	loaded = true;
	try {
		const raw = localStorage.getItem(KEY);
		if (raw) state = JSON.parse(raw) as MergePicks;
	} catch { /* storage unavailable */ }
}

function set(next: MergePicks) {
	state = next;
	try { localStorage.setItem(KEY, JSON.stringify(next)); } catch { /* storage unavailable */ }
	for (const l of listeners) l();
}

/** Tracks picked for merging, kept across searches and pages (and tabs, through storage events). */
export function useMergePicks(): MergePicks {
	return useSyncExternalStore(
		(cb) => {
			listeners.add(cb);
			const on_storage = (e: StorageEvent) => { if (e.key === KEY) { loaded = false; load(); cb(); } };
			window.addEventListener('storage', on_storage);
			return () => { listeners.delete(cb); window.removeEventListener('storage', on_storage); };
		},
		() => { load(); return state; },
		() => EMPTY
	);
}

export function is_picked(id: string) {
	load();
	return state.tracks.some(t => t.id === id);
}

export function toggle_pick(t: TrackSummary, on: boolean) {
	load();
	const summary: TrackSummary = { id: t.id, title: t.title, artists: t.artists, album: t.album, duration_ms: t.duration_ms, service_ids: t.service_ids, media_count: t.media_count, backpacked: t.backpacked, backpacked_at: t.backpacked_at, imported: t.imported };
	const tracks = state.tracks.filter(x => x.id !== t.id);
	if (on) tracks.push(summary);
	set({ tracks, survivor: tracks.some(x => x.id === state.survivor) ? state.survivor : null });
}

export function set_survivor(id: string) {
	load();
	set({ ...state, survivor: id });
}

export function replace_picks(next: MergePicks) {
	set(next);
}

/** The copy that stays when none is chosen: the most service ids, then media, then not backpacked. */
export function default_survivor(tracks: TrackSummary[]): TrackSummary | undefined {
	const score = (t: TrackSummary) => [Object.keys(t.service_ids ?? {}).length, t.media_count ?? 0, t.backpacked ? 0 : 1];
	return [...tracks].sort((a, b) => {
		const [x, y] = [score(a), score(b)];
		return y[0] - x[0] || y[1] - x[1] || y[2] - x[2];
	})[0];
}

/** 3:07, or 1:02:03 past an hour. */
export function track_length(ms: number | null | undefined): string {
	if (ms == null) return '—';
	const s = Math.round(ms / 1000);
	const h = Math.floor(s / 3600);
	const m = Math.floor(s % 3600 / 60);
	const ss = String(s % 60).padStart(2, '0');
	return h ? `${h}:${String(m).padStart(2, '0')}:${ss}` : `${m}:${ss}`;
}

export function bytes(n: number | null | undefined): string {
	if (n == null) return '—';
	if (n < 1024) return `${n} B`;
	const units = ['KB', 'MB', 'GB', 'TB'];
	let v = n / 1024;
	let i = 0;
	while (v >= 1024 && i < units.length - 1) { v /= 1024; i++; }
	return `${v < 10 ? v.toFixed(1) : Math.round(v)} ${units[i]}`;
}

export function ago(value: string | number | Date | null | undefined, now = Date.now()): string {
	if (value == null) return '—';
	const s = Math.round((now - new Date(value).getTime()) / 1000);
	if (s < 5) return 'just now';
	if (s < 60) return `${s}s ago`;
	if (s < 3600) return `${Math.floor(s / 60)}m ago`;
	if (s < 86_400) return `${Math.floor(s / 3600)}h ago`;
	return `${Math.floor(s / 86_400)}d ago`;
}

export function duration(seconds: number): string {
	const d = Math.floor(seconds / 86_400);
	const h = Math.floor(seconds % 86_400 / 3600);
	const m = Math.floor(seconds % 3600 / 60);
	if (d > 0) return `${d}d ${h}h`;
	if (h > 0) return `${h}h ${m}m`;
	return `${m}m ${Math.floor(seconds % 60)}s`;
}

export function datetime(value: string | number | Date | null | undefined): string {
	if (value == null) return '—';
	return new Date(value).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
}

export const sum = (values: Iterable<number>) => [...values].reduce((a, b) => a + b, 0);

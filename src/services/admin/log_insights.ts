import { createReadStream } from 'node:fs';
import { stat } from 'node:fs/promises';
import path from 'node:path';
import { createInterface } from 'node:readline';
import { z } from 'zod';
import { config } from '../../config';
import { HttpError } from '../../core/http';
import { list_log_files } from './logs';

export function log_dir(): string {
	if (!config.LOG_DIR) throw new HttpError(404, 'file logging is disabled (LOG_DIR is empty)');
	return config.LOG_DIR;
}

export async function* log_entries(file: string): AsyncGenerator<{ line: number; raw: string; entry: Record<string, unknown> }> {
	const lines = createInterface({ input: createReadStream(file, { encoding: 'utf8' }), crlfDelay: Infinity });
	let line = 0;
	for await (const raw of lines) {
		line++;
		// Cheap pre-filters skip JSON.parse on lines that can't match; callers check the parsed entry.
		let entry: Record<string, unknown>;
		try {
			entry = JSON.parse(raw) as Record<string, unknown>;
		} catch {
			continue;
		}
		yield { line, raw, entry };
	}
}

export const trace_id_schema = z.string().regex(/^[0-9a-zA-Z-]{8,128}$/u);

/**
 * Every log line of one request across services, oldest first: its access line, the logs it wrote and their
 * errors. Looks through the last two days of files (requests span midnight).
 */
export async function trace_request(request_id: string, dir = log_dir()) {
	const files = (await list_log_files(dir)).slice(0, 40);
	const days = [...new Set(files.map(f => f.day))].slice(0, 2);
	const found: { service: string; day: string; line: number; entry: Record<string, unknown> }[] = [];
	for (const f of files.filter(f => days.includes(f.day))) {
		for await (const { line, raw, entry } of log_entries(path.join(dir, `${f.service}-${f.day}.log`))) {
			if (!raw.includes(request_id) || entry.request_id !== request_id) continue;
			found.push({ service: f.service, day: f.day, line, entry });
		}
	}
	found.sort((a, b) => String(a.entry.time).localeCompare(String(b.entry.time)));
	const access = found.find(f => f.entry.scope === 'access')?.entry ?? null;
	return { request_id, access, lines: found };
}

export const metrics_query_schema = z.object({
	service: z.string().regex(/^[a-z0-9_-]{1,64}$/iu).default('api'),
	day: z.iso.date()
});

interface RouteStats { route: string; method: string; n: number; errors: number; client_errors: number; durations: number[] }

const cache = new Map<string, { size: number; result: Awaited<ReturnType<typeof compute>> }>();

function percentile(sorted: number[], p: number): number | null {
	if (sorted.length === 0) return null;
	return sorted[Math.min(sorted.length - 1, Math.floor(p * sorted.length))];
}

/** Streaming endpoints (event streams, media) stay open by design: they'd swamp every latency figure. */
const LONG_LIVED = /\/(events|media\/[^/]+|animated_artwork\/[^/]+|exports\/[^/]+\/download)$/u;

async function compute(file: string) {
	const per_minute = new Map<string, { n: number; errors: number }>();
	const routes = new Map<string, RouteStats>();
	const statuses: Record<string, number> = {};
	const all: number[] = [];
	let total = 0;
	let errors = 0;
	for await (const { raw, entry } of log_entries(file)) {
		if (!raw.includes('"scope":"access"')) continue;
		const str = (v: unknown, fallback: string) => (typeof v === 'string' ? v : fallback);
		const time = str(entry.time, '');
		const minute = time.slice(0, 16);
		const status = Number(entry.status) || 0;
		const route = str(entry.route, str(entry.path, '?'));
		const method = str(entry.method, '?');
		const duration = Number(entry.duration_ms);
		const is_error = status >= 500;
		total++;
		if (is_error) errors++;
		statuses[`${Math.floor(status / 100)}xx`] = (statuses[`${Math.floor(status / 100)}xx`] ?? 0) + 1;
		const m = per_minute.get(minute) ?? { n: 0, errors: 0 };
		m.n++;
		if (is_error) m.errors++;
		per_minute.set(minute, m);
		const key = `${method} ${route}`;
		const r = routes.get(key) ?? { route, method, n: 0, errors: 0, client_errors: 0, durations: [] };
		r.n++;
		if (is_error) r.errors++;
		else if (status >= 400) r.client_errors++;
		const timed = Number.isFinite(duration) && !LONG_LIVED.test(route) && entry.aborted !== true;
		if (timed) {
			r.durations.push(duration);
			all.push(duration);
		}
		routes.set(key, r);
	}
	all.sort((a, b) => a - b);
	return {
		total,
		errors,
		statuses,
		latency: { p50: percentile(all, 0.5), p95: percentile(all, 0.95), p99: percentile(all, 0.99) },
		per_minute: [...per_minute.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([minute, v]) => ({ minute, ...v })),
		routes: [...routes.values()].map((r) => {
			const d = r.durations.sort((a, b) => a - b);
			return {
				method: r.method, route: r.route, n: r.n, errors: r.errors, client_errors: r.client_errors,
				error_rate: r.n ? r.errors / r.n : 0, p50: percentile(d, 0.5), p95: percentile(d, 0.95), p99: percentile(d, 0.99), max: d.at(-1) ?? null
			};
		}).sort((a, b) => b.n - a.n)
	};
}

/** Requests per minute, latency percentiles and error rates per route, from one day's access lines. */
export async function access_metrics(q: z.infer<typeof metrics_query_schema>, dir = log_dir()) {
	const file = path.join(dir, `${q.service}-${q.day}.log`);
	let size: number;
	try {
		size = (await stat(file)).size;
	} catch {
		throw new HttpError(404, 'no log file for that service and day');
	}
	// A past day's file doesn't change; today's is recomputed when it grew.
	const hit = cache.get(file);
	if (hit?.size === size) return { service: q.service, day: q.day, ...hit.result };
	const result = await compute(file);
	cache.set(file, { size, result });
	if (cache.size > 20) cache.delete(cache.keys().next().value!);
	return { service: q.service, day: q.day, ...result };
}

/**
 * One user's requests from the last two days of API access logs, newest first (at most `limit`), with how many were
 * rate-limited (429) or failed (5xx).
 */
export async function user_requests(user_id: string, limit = 100, dir = log_dir()) {
	const files = (await list_log_files(dir)).filter(f => f.service === 'api');
	const days = [...new Set(files.map(f => f.day))].slice(0, 2);
	const found: Record<string, unknown>[] = [];
	let total = 0;
	let rate_limited = 0;
	let server_errors = 0;
	for (const f of files.filter(f => days.includes(f.day))) {
		for await (const { raw, entry } of log_entries(path.join(dir, `${f.service}-${f.day}.log`))) {
			if (!raw.includes(user_id) || entry.scope !== 'access' || entry.user_id !== user_id) continue;
			total++;
			const status = Number(entry.status);
			if (status === 429) rate_limited++;
			if (status >= 500) server_errors++;
			found.push({ time: entry.time, method: entry.method, route: entry.route ?? entry.path, path: entry.path, status, duration_ms: entry.duration_ms, request_id: entry.request_id });
		}
	}
	found.sort((a, b) => String(b.time).localeCompare(String(a.time)));
	return { days, total, rate_limited, server_errors, items: found.slice(0, limit) };
}

import path from 'node:path';
import { sql } from 'drizzle-orm';
import { z } from 'zod';
import { db } from '../../db';
import { list_log_files } from './logs';
import { log_entries, log_dir } from './log_insights';

type Row = Record<string, unknown>;
const q = <T extends Row>(query: ReturnType<typeof sql>) => db.execute<T>(query, 'objects');

const CACHE_MS = 5 * 60_000;
const cache = new Map<string, { at: number; value: Promise<unknown> }>();

/** Analytics read whole tables: one computation per key every five minutes, shared by every admin. */
function cached<T>(key: string, compute: () => Promise<T>): Promise<T> {
	const hit = cache.get(key);
	if (hit && Date.now() - hit.at < CACHE_MS) return hit.value as Promise<T>;
	const value = compute();
	cache.set(key, { at: Date.now(), value });
	value.catch(() => cache.delete(key));
	return value;
}

/** "Active" means played something or pushed a sync that day: what the API sees of someone using the app. */
const ACTIVITY = sql`(select user_id, created_at from track_plays_table union all select user_id, created_at from sync_pushes_table)`;

export const usage_query_schema = z.object({ days: z.coerce.number().int().min(7).max(365).default(90) });

/** Per day: active users, plays, signups and sign-ins; DAU/WAU/MAU now; weekly signup cohorts' retention. */
export function usage(days: number) {
	return cached(`usage:${days}`, async () => {
		const [series, [now], cohorts] = await Promise.all([
			q<{ day: string; active: number; plays: number; signups: number; sign_ins: number }>(sql`
				with days as (select generate_series(current_date - ${days - 1}::int, current_date, interval '1 day')::date as day),
				a as (select created_at::date as day, count(distinct user_id)::int as n from ${ACTIVITY} x where created_at >= current_date - ${days - 1}::int group by 1),
				p as (select created_at::date as day, count(*)::int as n from track_plays_table where created_at >= current_date - ${days - 1}::int group by 1),
				s as (select created_at::date as day, count(*)::int as n from users_table where created_at >= current_date - ${days - 1}::int group by 1),
				i as (select created_at::date as day, count(distinct family_id)::int as n from sessions_table where created_at >= current_date - ${days - 1}::int and replaced_by is null group by 1)
				select to_char(d.day, 'YYYY-MM-DD') as day, coalesce(a.n, 0) as active, coalesce(p.n, 0) as plays, coalesce(s.n, 0) as signups, coalesce(i.n, 0) as sign_ins
				from days d left join a using (day) left join p using (day) left join s using (day) left join i using (day) order by d.day`),
			q<{ dau: number; wau: number; mau: number; users: number }>(sql`
				select count(distinct user_id) filter (where created_at > now() - interval '1 day')::int as dau,
					count(distinct user_id) filter (where created_at > now() - interval '7 days')::int as wau,
					count(distinct user_id)::int as mau,
					(select count(*)::int from users_table) as users
				from ${ACTIVITY} x where created_at > now() - interval '30 days'`),
			q<{ cohort: string; size: number; week: number; active: number }>(sql`
				with c as (
					select id, date_trunc('week', created_at)::date as cohort from users_table where created_at >= date_trunc('week', now()) - interval '7 weeks'),
				w as (
					select c.cohort, ((x.created_at::date - c.cohort) / 7)::int as week, count(distinct x.user_id)::int as active
					from c join ${ACTIVITY} x on x.user_id = c.id where x.created_at >= c.cohort group by 1, 2)
				select to_char(c.cohort, 'YYYY-MM-DD') as cohort, count(*)::int as size, w.week, coalesce(w.active, 0) as active
				from c left join w on w.cohort = c.cohort group by c.cohort, w.week, w.active order by c.cohort, w.week`)
		]);
		const by_cohort = new Map<string, { cohort: string; size: number; weeks: number[] }>();
		for (const r of cohorts) {
			const c = by_cohort.get(r.cohort) ?? { cohort: r.cohort, size: r.size, weeks: [] };
			if (r.week !== null && r.week >= 0 && r.week < 8) c.weeks[r.week] = r.active;
			by_cohort.set(r.cohort, c);
		}
		return { series, now, retention: [...by_cohort.values()].map(c => ({ ...c, weeks: Array.from({ length: 8 }, (_, i) => c.weeks[i] ?? 0) })) };
	});
}

/** New tracks (catalog and imported), albums and artists per day, with today's totals. */
export function catalog_growth(days: number) {
	return cached(`catalog:${days}`, async () => {
		const [series, [totals]] = await Promise.all([
			q<{ day: string; tracks: number; imported: number; albums: number; artists: number }>(sql`
				with days as (select generate_series(current_date - ${days - 1}::int, current_date, interval '1 day')::date as day),
				t as (select created_at::date as day, count(*) filter (where not imported)::int as tracks, count(*) filter (where imported)::int as imported
					from tracks_table where created_at >= current_date - ${days - 1}::int group by 1),
				al as (select created_at::date as day, count(*)::int as n from albums_table where created_at >= current_date - ${days - 1}::int group by 1),
				ar as (select created_at::date as day, count(*)::int as n from artists_table where created_at >= current_date - ${days - 1}::int group by 1)
				select to_char(d.day, 'YYYY-MM-DD') as day, coalesce(t.tracks, 0) as tracks, coalesce(t.imported, 0) as imported,
					coalesce(al.n, 0) as albums, coalesce(ar.n, 0) as artists
				from days d left join t using (day) left join al using (day) left join ar using (day) order by d.day`),
			q<{ tracks: number; imported: number; albums: number; artists: number }>(sql`
				select (select count(*)::int from tracks_table where not imported) as tracks, (select count(*)::int from tracks_table where imported) as imported,
					(select count(*)::int from albums_table) as albums, (select count(*)::int from artists_table) as artists`)
		]);
		return { series, totals };
	});
}

export const top_query_schema = z.object({
	period: z.enum(['7d', '30d', 'all']).default('7d'),
	limit: z.coerce.number().int().min(5).max(100).default(25)
});

const ARTISTS_OF = (track: ReturnType<typeof sql>) => sql`(select string_agg(a.name, ', ' order by ta.created_at) from tracks_artists_table ta join artists_table a on a.id = ta.artist_id where ta.track_id = ${track})`;

/**
 * Most played tracks, albums and artists in a period (all time uses the kept totals), and trending tracks: the most
 * plays gained this week over last week, among tracks with a few plays this week.
 */
export function top_charts(period: '7d' | '30d' | 'all', limit: number) {
	return cached(`top:${period}:${limit}`, async () => {
		const plays = period === 'all'
			? sql`(select track_id, plays from track_play_counts_table)`
			: sql`(select track_id, count(*)::int as plays from track_plays_table where created_at > now() - ${period === '7d' ? sql`interval '7 days'` : sql`interval '30 days'`} group by track_id)`;
		const [tracks, albums, artists, trending] = await Promise.all([
			q(sql`
				select t.id, t.title, ${ARTISTS_OF(sql`t.id`)} as artists, p.plays::int as plays,
					(select count(distinct user_id)::int from user_tracks_table u where u.track_id = t.id and not u.deleted) as in_libraries
				from ${plays} p join tracks_table t on t.id = p.track_id order by p.plays desc, t.id limit ${limit}`),
			q(sql`
				select al.id, al.name as title, (select ar.name from artists_table ar where ar.id = al.artist_id) as artists, sum(p.plays)::int as plays
				from ${plays} p join tracks_table t on t.id = p.track_id join albums_table al on al.id = t.album_id
				group by al.id order by plays desc, al.id limit ${limit}`),
			q(sql`
				select ar.id, ar.name as title, sum(p.plays)::int as plays, count(distinct p.track_id)::int as tracks
				from ${plays} p join tracks_artists_table ta on ta.track_id = p.track_id join artists_table ar on ar.id = ta.artist_id
				group by ar.id order by plays desc, ar.id limit ${limit}`),
			q(sql`
				with w as (
					select track_id, count(*) filter (where created_at > now() - interval '7 days')::int as this_week,
						count(*) filter (where created_at <= now() - interval '7 days')::int as last_week
					from track_plays_table where created_at > now() - interval '14 days' group by track_id)
				select t.id, t.title, ${ARTISTS_OF(sql`t.id`)} as artists, w.this_week, w.last_week
				from w join tracks_table t on t.id = w.track_id
				where w.this_week >= 5 and w.this_week > w.last_week
				order by (w.this_week - w.last_week) desc, w.this_week desc limit ${limit}`)
		]);
		return { period, tracks, albums, artists, trending };
	});
}

export const health_query_schema = z.object({ day: z.iso.date() });

const UPLOAD_ROUTE = /\/(media|upload|uploads|avatar|artwork)\b/u;
const SYNC_ROUTE = /\/sync\b/u;

/** `/tracks/<uuid>/lyrics` → `/tracks/:id/lyrics`, the shape of an Express route. */
export function fold_ids(p: string): string {
	return p.replace(/\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}(\.[a-z0-9]{2,5})?(?=\/|$)/giu, '/:id').replace(/\/\d+(?=\/|$)/gu, '/:n');
}

function percentile(sorted: number[], p: number) {
	return sorted.length ? sorted[Math.min(sorted.length - 1, Math.floor(p * sorted.length))] : null;
}

/**
 * Per client (app and version, from the access log's `client`) for one day: requests, errors, latency, failing
 * uploads and syncs, and its slowest routes. Clients that never identify themselves group as "unknown".
 */
export function client_health(day: string) {
	return cached(`health:${day}`, async () => {
		const dir = log_dir();
		const files = (await list_log_files(dir)).filter(f => f.service === 'api' && f.day === day);
		interface ClientStats { n: number; errors: number; client_errors: number; durations: number[]; uploads: number; upload_failures: number; syncs: number; sync_failures: number; users: Set<string>; routes: Map<string, number[]> }
		const clients = new Map<string, ClientStats>();
		for (const f of files) {
			for await (const { entry } of log_entries(path.join(dir, `${f.service}-${f.day}.log`))) {
				if (entry.scope !== 'access') continue;
				// Requests refused before a route matched (401s, 404s) only have their path: ids are folded so they group.
				const route = typeof entry.route === 'string' ? entry.route : typeof entry.path === 'string' ? fold_ids(entry.path) : null;
				// The dashboard's own calls and long-lived streams would swamp the apps.
				// By path: some access lines carry a nested router's route without its mount prefix.
				const full = typeof entry.path === 'string' ? entry.path : '';
				if (!route || full.includes('/admin/') || full.endsWith('/events')) continue;
				const name = typeof entry.client === 'string' ? entry.client : 'unknown';
				const c: ClientStats = clients.get(name) ?? { n: 0, errors: 0, client_errors: 0, durations: [], uploads: 0, upload_failures: 0, syncs: 0, sync_failures: 0, users: new Set<string>(), routes: new Map<string, number[]>() };
				const status = Number(entry.status);
				const ms = Number(entry.duration_ms);
				c.n++;
				if (status >= 500) c.errors++;
				else if (status >= 400 && status !== 401 && status !== 404) c.client_errors++;
				if (Number.isFinite(ms)) c.durations.push(ms);
				if (typeof entry.user_id === 'string') c.users.add(entry.user_id);
				if (entry.method !== 'GET' && UPLOAD_ROUTE.test(route)) {
					c.uploads++;
					if (status >= 400) c.upload_failures++;
				}
				if (SYNC_ROUTE.test(route)) {
					c.syncs++;
					if (status >= 400) c.sync_failures++;
				}
				const key = `${String(entry.method)} ${route}`;
				const r = c.routes.get(key) ?? [];
				if (Number.isFinite(ms)) r.push(ms);
				c.routes.set(key, r);
				clients.set(name, c);
			}
		}
		return {
			day,
			clients: [...clients.entries()].map(([client, c]) => {
				const sorted = c.durations.sort((a, b) => a - b);
				const slow = [...c.routes.entries()].filter(([, d]) => d.length >= 5).map(([route, d]) => {
					const s = d.sort((a, b) => a - b);
					return { route, n: s.length, p50: percentile(s, 0.5), p95: percentile(s, 0.95) };
				}).sort((a, b) => (b.p95 ?? 0) - (a.p95 ?? 0)).slice(0, 5);
				return {
					client, requests: c.n, users: c.users.size, errors: c.errors, client_errors: c.client_errors,
					p50: percentile(sorted, 0.5), p95: percentile(sorted, 0.95),
					uploads: c.uploads, upload_failures: c.upload_failures, syncs: c.syncs, sync_failures: c.sync_failures, slow
				};
			}).sort((a, b) => b.requests - a.requests)
		};
	});
}

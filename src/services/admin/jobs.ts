import { and, count, desc, eq, gt, inArray, max, sql } from 'drizzle-orm';
import { z } from 'zod';
import { config } from '../../config';
import { db } from '../../db';
import { album_animated_artwork_table, job_failures_table, job_states_table } from '../../db/schema';
import { write_audit } from '../../core/audit';
import { HttpError } from '../../core/http';
import { JOBS, signal_job } from '../../core/jobs';
import type { JobName } from '../../core/jobs';

/** A job that hasn't written for this long while not stopped: its process is gone. */
const STALE_MS = 30_000;

/** What an admin can tune per job, with the config default each falls back to. */
function tunables(): Partial<Record<JobName, { key: string; label: string; default: number; min: number; max: number }[]>> {
	return {
		animated_artwork: [
			{ key: 'batch', label: 'Albums per batch', default: config.ANIMATED_ARTWORK_BATCH, min: 1, max: 500 },
			{ key: 'idle_min', label: 'Minutes between batches when idle', default: config.ANIMATED_ARTWORK_IDLE_MIN, min: 1, max: 1440 }
		],
		release_checks: [
			{ key: 'batch', label: 'Artists per pass', default: config.NEW_RELEASES_SERVER_BATCH, min: 1, max: 5000 },
			{ key: 'interval_min', label: 'Minutes between passes', default: config.NEW_RELEASES_SERVER_INTERVAL_MIN, min: 1, max: 1440 }
		]
	};
}

/** Jobs whose loop has a run-now handler. */
const RUNNABLE: ReadonlySet<JobName> = new Set(['animated_artwork', 'release_checks', 'itunes', 'exports', 'cleanup', 'reconcile']);
/** Jobs whose failed items can be put back in line from the failure inbox. */
const RETRYABLE: ReadonlySet<JobName> = new Set(['animated_artwork']);

export function job_name(raw: string): JobName {
	if (!Object.hasOwn(JOBS, raw)) throw new HttpError(404, 'unknown job');
	return raw as JobName;
}

export async function list_jobs() {
	const [rows, failures] = await Promise.all([
		db.select().from(job_states_table),
		db.select({ job: job_failures_table.job, n: count(), last: max(job_failures_table.created_at) }).from(job_failures_table)
			.where(gt(job_failures_table.created_at, sql`now() - interval '24 hours'`)).groupBy(job_failures_table.job)
	]);
	const now = Date.now();
	const tune = tunables();
	return (Object.keys(JOBS) as JobName[]).map((name) => {
		const row = rows.find(r => r.name === name);
		const stale = !!row && row.state !== 'stopped' && (!row.heartbeat_at || now - row.heartbeat_at.getTime() > STALE_MS);
		const rate = row ? row.recent / 15 : 0;
		return {
			name,
			label: JOBS[name],
			state: !row ? 'never' : stale ? 'gone' : row.state,
			current: row?.current ?? null,
			queue: row?.queue ?? null,
			processed: row?.processed ?? 0,
			failed: row?.failed ?? 0,
			rate_per_min: Math.round(rate * 10) / 10,
			eta_min: row?.queue && rate > 0 ? Math.round(row.queue / rate) : null,
			last_error: row?.last_error ?? null,
			last_error_at: row?.last_error_at ?? null,
			next_run_at: row?.next_run_at ?? null,
			next_run_in_s: row?.next_run_at ? Math.round((row.next_run_at.getTime() - now) / 1000) : null,
			started_at: row?.started_at ?? null,
			host: row?.host ?? null,
			heartbeat_at: row?.heartbeat_at ?? null,
			/** Seconds since the last write, by this server's clock (the browser's may differ). */
			heartbeat_age_s: row?.heartbeat_at ? Math.max(0, Math.round((now - row.heartbeat_at.getTime()) / 1000)) : null,
			changed_at: row?.modified_at ?? null,
			paused: row?.paused ?? false,
			settings: (tune[name] ?? []).map(t => ({ ...t, value: row?.settings?.[t.key] ?? null })),
			runnable: RUNNABLE.has(name),
			failures_24h: failures.find(f => f.job === name)?.n ?? 0
		};
	});
}

export const job_patch_schema = z.object({
	paused: z.boolean().optional(),
	/** A number sets the value; null goes back to the config default. */
	settings: z.record(z.string(), z.number().nullable()).optional()
}).refine(b => b.paused !== undefined || b.settings !== undefined, 'nothing to change');

/** Controls live on the job's row even before its process ever wrote one. */
async function ensure_row(name: JobName) {
	await db.insert(job_states_table).values({ name, state: 'stopped' }).onConflictDoNothing();
}

export async function update_job(name: JobName, patch: z.infer<typeof job_patch_schema>, admin_id: string) {
	const allowed = new Map((tunables()[name] ?? []).map(t => [t.key, t]));
	for (const [k, v] of Object.entries(patch.settings ?? {})) {
		const t = allowed.get(k);
		if (!t) throw new HttpError(400, `${name} has no setting ${k}`);
		if (v !== null && (v < t.min || v > t.max)) throw new HttpError(400, `${k} must be between ${t.min} and ${t.max}`);
	}
	await ensure_row(name);
	await db.transaction(async (tx) => {
		const [before] = await tx.select({ paused: job_states_table.paused, settings: job_states_table.settings }).from(job_states_table)
			.where(eq(job_states_table.name, name)).for('update');
		const settings = { ...before.settings };
		for (const [k, v] of Object.entries(patch.settings ?? {})) {
			if (v === null) delete settings[k];
			else settings[k] = v;
		}
		await tx.update(job_states_table).set({ paused: patch.paused ?? before.paused, settings, modified_at: new Date() }).where(eq(job_states_table.name, name));
		await write_audit(tx, { action: 'admin_job_control', actor: 'admin', actor_user_id: admin_id, entity_table: 'job_states_table', entity_id: name, details: { patch, before } });
	});
	signal_job(name);
}

/** Asks the job's process to start a pass now (picked up within seconds). */
export async function run_job_now(name: JobName, admin_id: string) {
	if (!RUNNABLE.has(name)) throw new HttpError(400, `${name} runs on demand from its queue`);
	await ensure_row(name);
	await db.transaction(async (tx) => {
		await tx.update(job_states_table).set({ settings: sql`${job_states_table.settings} || '{"_run_now": 1}'::jsonb` }).where(eq(job_states_table.name, name));
		await write_audit(tx, { action: 'admin_job_run', actor: 'admin', actor_user_id: admin_id, entity_table: 'job_states_table', entity_id: name, details: {} });
	});
	signal_job(name);
}

export const failures_query_schema = z.object({ job: z.string().optional() });

/** The failure inbox: failures of the last 30 days grouped by job and error, most recent first. */
export async function list_failures(q: z.infer<typeof failures_query_schema>) {
	const rows = await db.select({
		job: job_failures_table.job,
		error_key: job_failures_table.error_key,
		n: count(),
		items: sql<number>`count(distinct ${job_failures_table.item})::int`,
		first_at: sql<string>`min(${job_failures_table.created_at})`,
		last_at: max(job_failures_table.created_at),
		sample_error: sql<string>`(array_agg(${job_failures_table.error} order by ${job_failures_table.id} desc))[1]`,
		sample_items: sql<string[]>`(array_agg(distinct ${job_failures_table.item}) filter (where ${job_failures_table.item} is not null))[1:8]`
	}).from(job_failures_table)
		.where(q.job ? eq(job_failures_table.job, q.job) : undefined)
		.groupBy(job_failures_table.job, job_failures_table.error_key)
		.orderBy(desc(max(job_failures_table.created_at))).limit(200);
	return rows.map(r => ({ ...r, retryable: RETRYABLE.has(r.job as JobName) }));
}

export const failure_group_schema = z.object({ job: z.string(), error_key: z.string().max(160) });

/** Forgets a group of failures. */
export async function dismiss_failures(body: z.infer<typeof failure_group_schema>, admin_id: string) {
	return db.transaction(async (tx) => {
		const gone = await tx.delete(job_failures_table)
			.where(and(eq(job_failures_table.job, body.job), eq(job_failures_table.error_key, body.error_key))).returning({ id: job_failures_table.id });
		await write_audit(tx, { action: 'admin_job_failures_dismiss', actor: 'admin', actor_user_id: admin_id, entity_table: 'job_failures_table', entity_id: body.job, details: { ...body, removed: gone.length } });
		return { removed: gone.length };
	});
}

/** Puts a group's failed items back in line, dismisses the group and runs the job now. */
export async function retry_failures(body: z.infer<typeof failure_group_schema>, admin_id: string) {
	const name = job_name(body.job);
	if (!RETRYABLE.has(name)) throw new HttpError(400, `${name} failures can't be retried from here`);
	const items = (await db.selectDistinct({ item: job_failures_table.item }).from(job_failures_table)
		.where(and(eq(job_failures_table.job, body.job), eq(job_failures_table.error_key, body.error_key))))
		.map(r => r.item).filter((i): i is string => !!i && z.uuid().safeParse(i).success);
	let requeued = 0;
	if (items.length > 0) {
		const rows = await db.update(album_animated_artwork_table).set({ next_check_at: new Date() })
			.where(and(inArray(album_animated_artwork_table.album_id, items), eq(album_animated_artwork_table.status, 'failed')))
			.returning({ id: album_animated_artwork_table.album_id });
		requeued = rows.length;
	}
	const { removed } = await dismiss_failures(body, admin_id);
	await run_job_now(name, admin_id);
	return { requeued, removed };
}

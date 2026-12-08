import { hostname } from 'node:os';
import { eq, sql } from 'drizzle-orm';
import { db } from '../db';
import { job_failures_table, job_states_table } from '../db/schema';
import { emit, subscribe } from './events';
import { logger } from './log';

const log = logger('jobs');

/** Every background job the dashboard shows. */
export const JOBS = {
	itunes: 'iTunes lookups',
	release_checks: 'New release checks',
	analyzer: 'Analyzer',
	animated_artwork: 'Animated covers',
	exports: 'Data exports',
	cleanup: 'Cleanup',
	reconcile: 'Reconciliation'
} as const;
export type JobName = keyof typeof JOBS;

export type JobState = 'working' | 'waiting' | 'paused' | 'stopped' | 'error';

const FLUSH_MS = 5_000;
const RECENT_MS = 15 * 60_000;
const HOST = `${hostname()}:${process.pid}`;

/** The error with ids, numbers and quoted values taken out, so the same failure groups together. */
export function error_key(message: string): string {
	return message
		.replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/giu, '<id>')
		.replace(/(["'`])[^"'`]{1,200}\1/gu, '<value>')
		.replace(/\d+(\.\d+)?/gu, '<n>')
		.replace(/\s+/gu, ' ')
		.trim()
		.slice(0, 160);
}

/**
 * A background job's live state, kept in `job_states_table` for the dashboard (written at most every 5 s), and the
 * admin's controls read back from it: `gate()` waits while paused, `setting()` returns tuning, and "run now" calls
 * the handler given to `on_run_now`. Controls arrive through the `job_control` event, and every flush re-reads them.
 */
export class JobTracker {
	private state: JobState = 'stopped';
	private current: string | null = null;
	private queue: number | null = null;
	private processed = 0;
	private failed = 0;
	private finished: number[] = [];
	private last_error: string | null = null;
	private last_error_at: Date | null = null;
	private next_run_at: Date | null = null;
	private started_at: Date | null = null;
	private paused = false;
	private settings: Record<string, number> = {};
	private timer: NodeJS.Timeout | null = null;
	private unsubscribe: (() => void) | null = null;
	private resume: (() => void)[] = [];
	private run_now: (() => void) | null = null;
	private dirty = true;
	private halted = false;

	constructor(readonly name: JobName) {}

	/** The job's loop began (in this process). */
	async started() {
		this.halted = false;
		this.state = 'working';
		this.started_at = new Date();
		this.dirty = true;
		await this.read_controls();
		this.unsubscribe = subscribe('job_control', ({ name }) => {
			if (name === this.name) void this.read_controls().then(() => this.flush());
		});
		this.timer = setInterval(() => void this.tick(), FLUSH_MS);
		this.timer.unref();
		await this.flush();
	}

	/** The process is stopping the job: a paused loop gets past `gate()` so it can end. */
	halt() {
		this.halted = true;
		for (const r of this.resume.splice(0)) r();
	}

	/** The loop ended: one last write, so the dashboard shows it stopped. */
	async stopped() {
		if (this.timer) clearInterval(this.timer);
		this.timer = null;
		this.unsubscribe?.();
		this.unsubscribe = null;
		this.state = 'stopped';
		this.current = null;
		this.dirty = true;
		for (const r of this.resume.splice(0)) r();
		await this.flush();
	}

	/** Working on `item` (shown as the current item). */
	begin(item: string | null) {
		this.state = this.paused ? 'paused' : 'working';
		this.current = item;
		this.next_run_at = null;
		this.dirty = true;
	}

	/** The current item (or `n` of them) finished. */
	succeed(n = 1) {
		this.processed += n;
		for (let i = 0; i < n; i++) this.finished.push(Date.now());
		this.current = null;
		this.dirty = true;
	}

	/** An item failed; it goes to the failure inbox. */
	fail(item: string | null, err: unknown) {
		const message = err instanceof Error ? err.message : String(err);
		this.failed++;
		this.finished.push(Date.now());
		this.current = null;
		this.last_error = message.slice(0, 1000);
		this.last_error_at = new Date();
		this.dirty = true;
		// Never in the job's way: a failure to record one is only logged.
		Promise.resolve()
			.then(() => db.insert(job_failures_table).values({ job: this.name, item: item?.slice(0, 256) ?? null, error: message.slice(0, 2000), error_key: error_key(message) }))
			.catch((e: unknown) => log.warn(`${this.name}: could not record a failure`, e));
	}

	/** A whole pass failed (not one item): shown as the job's error until it works again. */
	error(err: unknown, retry_at: Date | null = null) {
		this.fail(null, err);
		this.state = 'error';
		this.next_run_at = retry_at;
	}

	/** Nothing to do until `until` (null: until woken). */
	waiting(until: Date | null = null) {
		this.state = this.paused ? 'paused' : 'waiting';
		this.current = null;
		this.next_run_at = until;
		this.dirty = true;
	}

	set_queue(n: number | null) {
		if (n === this.queue) return;
		this.queue = n;
		this.dirty = true;
	}

	/** Called when an admin asks for a run now (wakes the loop's idle wait). */
	on_run_now(handler: () => void) {
		this.run_now = handler;
	}

	/** Resolves at once, or once an admin resumes the job (or it stops). */
	async gate(): Promise<void> {
		if (!this.paused || this.halted) return;
		const was = this.state;
		this.state = 'paused';
		this.dirty = true;
		await new Promise<void>(resolve => this.resume.push(resolve));
		if (this.state === 'paused') this.state = was === 'paused' ? 'working' : was;
		this.dirty = true;
	}

	/** A tuning value an admin set, or `fallback`. */
	setting(key: string, fallback: number): number {
		const v = this.settings[key];
		return typeof v === 'number' && Number.isFinite(v) ? v : fallback;
	}

	private async read_controls() {
		try {
			const [row] = await db.select({ paused: job_states_table.paused, settings: job_states_table.settings, run_now: sql<boolean>`${job_states_table.settings}->>'_run_now' is not null` })
				.from(job_states_table).where(eq(job_states_table.name, this.name));
			if (!row) return;
			const was_paused = this.paused;
			this.paused = row.paused;
			this.settings = row.settings ?? {};
			if (was_paused && !this.paused) {
				for (const r of this.resume.splice(0)) r();
				if (this.state === 'paused') this.state = 'waiting';
				this.dirty = true;
			}
			if (!was_paused && this.paused && this.state === 'waiting') {
				this.state = 'paused';
				this.dirty = true;
			}
			if (row.run_now) {
				await db.update(job_states_table).set({ settings: sql`${job_states_table.settings} - '_run_now'` }).where(eq(job_states_table.name, this.name));
				if (!this.paused) this.run_now?.();
			}
		} catch (err) {
			log.warn(`${this.name}: could not read controls`, err);
		}
	}

	private async tick() {
		await this.read_controls();
		await this.flush();
	}

	/** Writes the state when something changed, and a heartbeat every flush. */
	private async flush() {
		const cutoff = Date.now() - RECENT_MS;
		while (this.finished.length > 0 && this.finished[0] < cutoff) this.finished.shift();
		const values = {
			state: this.state,
			current: this.current?.slice(0, 500) ?? null,
			queue: this.queue,
			processed: this.processed,
			failed: this.failed,
			recent: this.finished.length,
			last_error: this.last_error,
			last_error_at: this.last_error_at,
			next_run_at: this.next_run_at,
			started_at: this.started_at,
			host: HOST,
			heartbeat_at: new Date(),
			...(this.dirty ? { modified_at: new Date() } : {})
		};
		this.dirty = false;
		try {
			await db.insert(job_states_table).values({ name: this.name, ...values })
				.onConflictDoUpdate({ target: job_states_table.name, set: values });
		} catch (err) {
			this.dirty = true;
			log.warn(`${this.name}: could not write job state`, err);
		}
	}
}

const trackers = new Map<JobName, JobTracker>();

/** The process-wide tracker of a job. */
export function job(name: JobName): JobTracker {
	let t = trackers.get(name);
	if (!t) trackers.set(name, t = new JobTracker(name));
	return t;
}

/** From the API (any process): tells the job's process to re-read its controls. */
export function signal_job(name: JobName) {
	emit('job_control', { name });
}

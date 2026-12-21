import type { Result } from '@origin/genius/types/Search';
import { config } from '../../config';
import { db } from '../../db';
import type { AuthUser } from '../../core/auth/tokens';
import { PendingEvents } from '../../core/events';
import { logger } from '../../core/log';
import { name_similarity } from '../../core/normalize';
import { is_challenge, sidecar_fetch } from './genius_browser';
import type { BrowserFetch, BrowserResponse } from './genius_browser';
import { ingest_genius_server } from './genius_ingest';
import type { GeniusIngestResult } from './genius_ingest';
import { extract_preloaded_state, search_url, song_hits, song_page_url } from './genius_pages';
import { client_services_to_ask } from './schedule';
import { load_track_context, search_query } from './store';
import type { LookupMap, TrackContext } from './store';

const log = logger('genius');

/**
 * The server's own Genius lookup, on demand only (GENIUS_BROWSER_URL set): `GET /tracks/:id/lyrics` once every server
 * service has a current NOT_FOUND and Genius is due, or an admin from the dashboard. Background rechecks, sync and
 * the reconcile worker never get here; they keep handing CHECK_GENIUS to clients.
 *
 * The browser sidecar makes the two requests (search, then the song page); lib-origin's URL and page shapes
 * (genius_pages.ts) read them, and the page state goes through the same matching and storing as a client's
 * `POST /ingest/genius`.
 *
 * Kept deliberately slow: one request at a time, GENIUS_MIN_INTERVAL_MS apart, GENIUS_MAX_PER_HOUR an hour, a hard
 * cooldown after a challenge or failure, one lookup per track at a time, and a failed track waits
 * GENIUS_TRACK_RETRY_MIN before the server tries it again.
 */

export type GeniusServerOutcome = GeniusIngestResult['kind'] | 'skipped' | 'failed';

export interface LimiterOptions {
	min_interval_ms: number;
	max_per_hour: number;
	/** First cooldown after a failure; doubles per consecutive failure up to `max_cooldown_ms`. */
	cooldown_ms: number;
	max_cooldown_ms: number;
	now: () => number;
	sleep: (ms: number) => Promise<void>;
}

/** Global limit on requests to genius.com: one in flight, spaced, capped per rolling hour, cooled down after failures. */
export class RequestLimiter {
	private chain: Promise<unknown> = Promise.resolve();
	private sent: number[] = [];
	private failures = 0;
	private cooldown_until = 0;

	constructor(private readonly opts: LimiterOptions) {}

	/** Why a request would be refused right now (null: it may run, possibly after waiting its turn). */
	blocked_reason(): string | null {
		const now = this.opts.now();
		if (now < this.cooldown_until) return `cooling down until ${new Date(this.cooldown_until).toISOString()}`;
		this.sent = this.sent.filter(t => t > now - 3_600_000);
		if (this.sent.length >= this.opts.max_per_hour) return 'hourly request limit reached';
		return null;
	}

	/** Runs `fn` in turn, or resolves `null` without running it when cooling down or over the hourly cap. */
	run<T>(fn: () => Promise<T>): Promise<T | null> {
		const turn = this.chain.then(async () => {
			if (this.blocked_reason()) return null;
			const last = this.sent.at(-1);
			const wait = last === undefined ? 0 : last + this.opts.min_interval_ms - this.opts.now();
			if (wait > 0) await this.opts.sleep(wait);
			if (this.blocked_reason()) return null;
			this.sent.push(this.opts.now());
			return fn();
		});
		this.chain = turn.catch(() => undefined);
		return turn;
	}

	succeeded() {
		this.failures = 0;
	}

	failed() {
		this.failures++;
		const wait = Math.min(this.opts.cooldown_ms * 2 ** (this.failures - 1), this.opts.max_cooldown_ms);
		this.cooldown_until = Math.max(this.cooldown_until, this.opts.now() + wait);
		log.warn(`Genius requests paused for ${Math.round(wait / 60_000)} min (${this.failures} failure(s) in a row)`);
	}
}

/** The first search hit whose title and artist look like the track; ingest checks the match properly. */
export function pick_hit(hits: readonly { result: Result }[], ctx: Pick<TrackContext, 'title' | 'artists'>): Result | null {
	const artist = ctx.artists[0]?.name ?? '';
	for (const { result } of hits) {
		if (!result?.path) continue;
		if (name_similarity(result.title ?? '', ctx.title) < 0.75 && name_similarity(result.title_with_featured ?? '', ctx.title) < 0.75) continue;
		if (artist && name_similarity(result.primary_artist?.name ?? result.primary_artist_names ?? '', artist) < 0.6
			&& !(result.artist_names ?? '').toLowerCase().includes(artist.toLowerCase())) continue;
		return result;
	}
	return null;
}

export interface OnDemandDeps {
	fetch: BrowserFetch;
	limiter: RequestLimiter;
	load_context: (track_id: string) => Promise<TrackContext | null>;
	/** Stores `result` (a page's preloaded_state, or `'NOT_FOUND'`) through the ingest path. */
	ingest: (user: AuthUser, track_id: string, result: unknown) => Promise<GeniusIngestResult['kind']>;
	track_retry_ms: number;
	now: () => number;
}

type Fetched = { ok: BrowserResponse } | { fail: 'not_found' | 'failed' } | null;

export class GeniusOnDemand {
	private readonly in_flight = new Map<string, Promise<GeniusServerOutcome>>();
	/** Tracks the server failed or skipped, and when it may try them again. */
	private readonly retry_at = new Map<string, number>();

	constructor(private readonly deps: OnDemandDeps) {}

	is_running(track_id: string): boolean {
		return this.in_flight.has(track_id);
	}

	/** Whether the server would try this track now: running already, or neither it nor Genius as a whole is waiting. */
	may_try(track_id: string): boolean {
		if (this.in_flight.has(track_id)) return true;
		if ((this.retry_at.get(track_id) ?? 0) > this.deps.now()) return false;
		return this.deps.limiter.blocked_reason() === null;
	}

	/** One lookup per track at a time; `force` (admin) ignores the per-track wait, never the global limits. Never rejects. */
	run(user: AuthUser, track_id: string, force = false): Promise<GeniusServerOutcome> {
		const existing = this.in_flight.get(track_id);
		if (existing) return existing;
		if (!force && (this.retry_at.get(track_id) ?? 0) > this.deps.now()) return Promise.resolve('skipped');
		const promise = this.lookup(user, track_id)
			.catch((err: unknown) => {
				log.error(`Genius lookup ${track_id} failed`, err);
				return 'failed' as const;
			})
			.then((outcome) => {
				if (outcome === 'failed' || outcome === 'skipped') {
					// Prune expired entries while here; the map only grows with failures.
					const now = this.deps.now();
					for (const [id, at] of this.retry_at) if (at <= now) this.retry_at.delete(id);
					this.retry_at.set(track_id, now + this.deps.track_retry_ms);
				} else this.retry_at.delete(track_id);
				return outcome;
			})
			.finally(() => this.in_flight.delete(track_id));
		this.in_flight.set(track_id, promise);
		return promise;
	}

	/**
	 * One limited request through the sidecar. A challenge it couldn't get past is tried once more (a fresh page load
	 * there); a second one, a 429, an error or an unreachable sidecar pauses all Genius requests. `null`: the limiter
	 * refused.
	 */
	private async request(url: string, kind: 'json' | 'html'): Promise<Fetched> {
		const { limiter } = this.deps;
		for (let attempt = 0; attempt < 2; attempt++) {
			let res: BrowserResponse | null;
			try {
				res = await limiter.run(() => this.deps.fetch(url, kind));
			} catch (err) {
				limiter.failed();
				log.warn('browser sidecar request failed', { kind, error: err instanceof Error ? err.message : String(err) });
				return { fail: 'failed' };
			}
			if (res === null) return null;
			if (res.outcome !== 'no_challenge') log.info(`Genius challenge ${res.outcome}`, { kind, clicks: res.clicks, ms: res.ms });
			if (is_challenge(res)) {
				if (attempt === 0) continue;
				limiter.failed();
				return { fail: 'failed' };
			}
			if (res.status === 404) return { fail: 'not_found' };
			if (res.status < 200 || res.status >= 300) {
				limiter.failed();
				log.warn(`Genius answered ${res.status}`, { kind });
				return { fail: 'failed' };
			}
			limiter.succeeded();
			return { ok: res };
		}
		return { fail: 'failed' };
	}

	private async lookup(user: AuthUser, track_id: string): Promise<GeniusServerOutcome> {
		const ctx = await this.deps.load_context(track_id);
		if (!ctx) return 'failed';
		const query = search_query(ctx);
		const search = await this.request(search_url(query), 'json');
		if (search === null) return 'skipped';
		if ('fail' in search) return search.fail === 'not_found' ? this.deps.ingest(user, track_id, 'NOT_FOUND') : 'failed';
		let parsed: unknown;
		try {
			parsed = JSON.parse(search.ok.body);
		} catch {
			parsed = null;
		}
		const hits = song_hits(parsed);
		if (hits === null) {
			log.warn('unreadable Genius search response', { track_id, bytes: search.ok.body.length });
			return 'failed';
		}
		const hit = pick_hit(hits, ctx);
		if (!hit) {
			log.info(`no Genius hit for track ${track_id}`, { query, hits: hits.length });
			return this.deps.ingest(user, track_id, 'NOT_FOUND');
		}
		const page = await this.request(song_page_url(hit), 'html');
		if (page === null) return 'skipped';
		if ('fail' in page) return 'failed';
		const state = extract_preloaded_state(page.ok.body);
		if (state === null) {
			log.warn('no __PRELOADED_STATE__ on the Genius page', { track_id, path: hit.path, bytes: page.ok.body.length });
			return 'failed';
		}
		return this.deps.ingest(user, track_id, state);
	}
}

async function ingest(user: AuthUser, track_id: string, result: unknown): Promise<GeniusIngestResult['kind']> {
	const events = new PendingEvents();
	const r = await db.transaction(async tx => ingest_genius_server(tx, user, track_id, result, events));
	events.flush();
	return r.kind;
}

let instance: GeniusOnDemand | null = null;

/** The process-wide on-demand runner, or null when GENIUS_BROWSER_URL is unset (Genius stays with the clients). */
export function genius_on_demand(): GeniusOnDemand | null {
	if (!config.GENIUS_BROWSER_URL) return null;
	instance ??= new GeniusOnDemand({
		fetch: sidecar_fetch(config.GENIUS_BROWSER_URL, config.GENIUS_BROWSER_TIMEOUT_MS),
		limiter: new RequestLimiter({
			min_interval_ms: config.GENIUS_MIN_INTERVAL_MS,
			max_per_hour: config.GENIUS_MAX_PER_HOUR,
			cooldown_ms: config.GENIUS_FAILURE_COOLDOWN_MIN * 60_000,
			max_cooldown_ms: 6 * 3_600_000,
			now: Date.now,
			sleep: ms => new Promise(resolve => setTimeout(resolve, ms))
		}),
		load_context: async id => load_track_context(db, id),
		ingest,
		track_retry_ms: config.GENIUS_TRACK_RETRY_MIN * 60_000,
		now: Date.now
	});
	return instance;
}

/** Resolves with the outcome, or `'pending'` once `deadline_ms` passes (the lookup keeps going and stores later). */
export async function with_deadline(promise: Promise<GeniusServerOutcome>, deadline_ms: number): Promise<GeniusServerOutcome | 'pending'> {
	let timer: NodeJS.Timeout | undefined;
	const out = await Promise.race([promise, new Promise<'pending'>((resolve) => { timer = setTimeout(() => resolve('pending'), deadline_ms); })]);
	clearTimeout(timer);
	return out;
}

export interface ServerGeniusStep {
	/** The outcome when the server looked, `'pending'` when it is still looking past the deadline, null when it didn't. */
	outcome: GeniusServerOutcome | 'pending' | null;
	/** Don't hand clients CHECK_GENIUS this time: the server's lookup is still running and will store its result. */
	skip_client_genius: boolean;
}

/**
 * The one on-demand trigger, from `GET /tracks/:id/lyrics` after the server services found nothing: runs only when
 * Genius is a client service this track needs now (every server service has a current NOT_FOUND, not instrumental,
 * Genius due) and neither the track nor Genius as a whole is waiting out a failure.
 */
export async function server_genius_step(runner: GeniusOnDemand | null, user: AuthUser, track_id: string, lookups: LookupMap, instrumental: boolean, now: Date, deadline_ms: number): Promise<ServerGeniusStep> {
	if (!runner || !client_services_to_ask(lookups, now, instrumental).includes('GENIUS') || !runner.may_try(track_id)) return { outcome: null, skip_client_genius: false };
	const outcome = await with_deadline(runner.run(user, track_id), deadline_ms);
	return { outcome, skip_client_genius: outcome === 'pending' };
}

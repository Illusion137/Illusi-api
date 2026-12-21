import { Genius } from '@origin/genius/genius';
import type { Result } from '@origin/genius/types/Search';
import { config } from '../../config';
import { db } from '../../db';
import type { AuthUser } from '../../core/auth/tokens';
import { PendingEvents } from '../../core/events';
import { logger } from '../../core/log';
import { name_similarity } from '../../core/normalize';
import { clearance_from_config } from './genius_clearance';
import type { Clearance, GeniusClearance } from './genius_clearance';
import { ingest_genius_server } from './genius_ingest';
import { error_message } from './servers';
import { load_track_context, search_query } from './store';
import type { TrackContext } from './store';

const log = logger('genius');

/**
 * The server's own Genius lookup, on demand only (GENIUS_SERVER): `GET /tracks/:id/lyrics` once every server service
 * has a current NOT_FOUND and Genius is due, or an admin from the dashboard. Background rechecks, sync and the
 * reconcile worker never get here; they keep handing CHECK_GENIUS to clients.
 *
 * lib-origin's Genius client does the requests; its default headers (a hard-coded cookie jar and User-Agent) are
 * replaced with the browser sidecar's clearance through `fetch_opts.headers`. What it finds goes through the same
 * matching and storing as a client's `POST /ingest/genius`.
 *
 * Kept deliberately slow: one request at a time, GENIUS_MIN_INTERVAL_MS apart, GENIUS_MAX_PER_HOUR an hour, a hard
 * cooldown after a challenge or failure, one lookup per track at a time, and a failed track waits
 * GENIUS_TRACK_RETRY_MIN before the server tries it again.
 */

export type GeniusServerOutcome = 'stored' | 'not_found' | 'rejected' | 'skipped' | 'failed';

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

/** The two lib-origin calls, injected in tests. Both return lib-origin's `{ error }` values instead of throwing. */
export interface GeniusClient {
	search_songs: (query: string, headers: Record<string, string>) => Promise<readonly { result: Result }[] | { error: unknown }>;
	preloaded_state: (hit: Result, headers: Record<string, string>) => Promise<unknown>;
}

const DEFAULT_USER_AGENT = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/127.0.0.0 Safari/537.36';

/** Replaces lib-origin's headers wholesale: the browser's User-Agent and cookies, nothing that could contradict them. */
export function genius_headers(clearance: Clearance | null, kind: 'json' | 'html'): Record<string, string> {
	return {
		'user-agent': clearance?.user_agent ?? DEFAULT_USER_AGENT,
		'accept': kind === 'json' ? 'application/json, text/plain, */*' : 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
		'accept-language': 'en-US,en;q=0.9',
		...(kind === 'json' ? { 'x-requested-with': 'XMLHttpRequest' } : {}),
		...(clearance ? { cookie: clearance.cookie } : {})
	};
}

export function lib_origin_client(timeout_ms: number): GeniusClient {
	return {
		search_songs: async (query, headers) => Genius.search_songs(query, { fetch_opts: { headers, abort_ms: timeout_ms } }),
		preloaded_state: async (hit, headers) => Genius.get_lyrics_preloaded_state(hit, { fetch_opts: { headers, abort_ms: timeout_ms } })
	};
}

type Failure = 'challenge' | 'rate_limited' | 'not_found' | 'error';

/** Only the first line: rozfetch appends the request, headers (and so the cookie) included, after it. */
export function classify_genius_error(value: unknown): Failure {
	const head = error_message(value).split('\n')[0].toLowerCase();
	if (/not ok \| (403|503)\b/u.test(head)) return 'challenge';
	if (/not ok \| 429\b/u.test(head)) return 'rate_limited';
	if (/not ok \| 404\b/u.test(head)) return 'not_found';
	return 'error';
}

const is_error = (value: unknown): value is { error: unknown } => typeof value === 'object' && value !== null && 'error' in value;

/** The first search hit whose title and artist look like the track; ingest checks the match properly. */
export function pick_hit(hits: readonly { result: Result }[], ctx: Pick<TrackContext, 'title' | 'artists'>): Result | null {
	const artist = ctx.artists[0]?.name ?? '';
	for (const { result } of hits) {
		if (!result?.path) continue;
		if (name_similarity(result.title, ctx.title) < 0.75 && name_similarity(result.title_with_featured ?? '', ctx.title) < 0.75) continue;
		if (artist && name_similarity(result.primary_artist?.name ?? result.primary_artist_names ?? '', artist) < 0.6
			&& !(result.artist_names ?? '').toLowerCase().includes(artist.toLowerCase())) continue;
		return result;
	}
	return null;
}

export interface OnDemandDeps {
	clearance: GeniusClearance;
	limiter: RequestLimiter;
	client: GeniusClient;
	load_context: (track_id: string) => Promise<TrackContext | null>;
	/** Stores `result` (a page's preloaded_state, or `'NOT_FOUND'`) through the ingest path. */
	ingest: (user: AuthUser, track_id: string, result: unknown) => Promise<'stored' | 'not_found' | 'rejected'>;
	track_retry_ms: number;
	now: () => number;
}

export class GeniusOnDemand {
	private readonly in_flight = new Map<string, Promise<GeniusServerOutcome>>();
	/** Tracks the server failed or skipped, and when it may try them again. */
	private readonly retry_at = new Map<string, number>();

	constructor(private readonly deps: OnDemandDeps) {}

	is_running(track_id: string): boolean {
		return this.in_flight.has(track_id);
	}

	/** Whether the server would try this track now (not cooling down for it, nor for Genius as a whole). */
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
	 * One limited request with the current clearance; a challenge refreshes the clearance once and tries again.
	 * `null` when the limiter or the launch limits refused.
	 */
	private async request<T>(send: (c: Clearance | null) => Promise<T>): Promise<{ ok: T } | { fail: Failure } | null> {
		const { clearance, limiter } = this.deps;
		let c = clearance.enabled ? await clearance.get() : null;
		if (clearance.enabled && !c) return null;
		for (let attempt = 0; attempt < 2; attempt++) {
			const res = await limiter.run(() => send(c));
			if (res === null) return null;
			if (!is_error(res)) {
				limiter.succeeded();
				return { ok: res };
			}
			const failure = classify_genius_error(res);
			if (failure === 'not_found') return { fail: failure };
			if (failure === 'challenge' && attempt === 0 && clearance.enabled) {
				log.info('Genius challenged the cached clearance; refreshing it');
				c = await clearance.refresh('https://genius.com/', c ?? undefined);
				if (!c) return null;
				continue;
			}
			limiter.failed();
			log.warn(`Genius request failed: ${failure}`, { error: error_message(res).split('\n')[0].slice(0, 200) });
			return { fail: failure };
		}
		return null;
	}

	private async lookup(user: AuthUser, track_id: string): Promise<GeniusServerOutcome> {
		const ctx = await this.deps.load_context(track_id);
		if (!ctx) return 'failed';
		const query = search_query(ctx);
		const search = await this.request(c => this.deps.client.search_songs(query, genius_headers(c, 'json')));
		if (search === null) return 'skipped';
		if ('fail' in search) return search.fail === 'not_found' ? this.deps.ingest(user, track_id, 'NOT_FOUND') : 'failed';
		const hit = pick_hit(search.ok as readonly { result: Result }[], ctx);
		if (!hit) {
			log.info(`no Genius hit for track ${track_id}`, { query });
			return this.deps.ingest(user, track_id, 'NOT_FOUND');
		}
		const page = await this.request(c => this.deps.client.preloaded_state(hit, genius_headers(c, 'html')));
		if (page === null) return 'skipped';
		if ('fail' in page) return 'failed';
		return this.deps.ingest(user, track_id, page.ok);
	}
}

async function ingest(user: AuthUser, track_id: string, result: unknown): Promise<'stored' | 'not_found' | 'rejected'> {
	const events = new PendingEvents();
	const r = await db.transaction(async tx => ingest_genius_server(tx, user, track_id, result, events));
	events.flush();
	return r.kind;
}

let instance: GeniusOnDemand | null = null;

/** The process-wide on-demand runner, or null when GENIUS_SERVER is off. */
export function genius_on_demand(): GeniusOnDemand | null {
	if (!config.GENIUS_SERVER) return null;
	instance ??= new GeniusOnDemand({
		clearance: clearance_from_config(),
		limiter: new RequestLimiter({
			min_interval_ms: config.GENIUS_MIN_INTERVAL_MS,
			max_per_hour: config.GENIUS_MAX_PER_HOUR,
			cooldown_ms: config.GENIUS_FAILURE_COOLDOWN_MIN * 60_000,
			max_cooldown_ms: 6 * 3_600_000,
			now: Date.now,
			sleep: ms => new Promise(resolve => setTimeout(resolve, ms))
		}),
		client: lib_origin_client(config.GENIUS_REQUEST_TIMEOUT_MS),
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

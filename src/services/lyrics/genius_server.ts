import { Genius } from '@origin/genius/genius';
import { genius_curl_transport } from '@origin/genius/curl_transport';
import type { Result } from '@origin/genius/types/Search';
import { config } from '../../config';
import { db } from '../../db';
import type { AuthUser } from '../../core/auth/tokens';
import { PendingEvents } from '../../core/events';
import { logger } from '../../core/log';
import { name_similarity } from '../../core/normalize';
import { is_challenge, sidecar_fetch } from './genius_browser';
import type { BrowserFetch, BrowserResponse } from './genius_browser';
import { ingest_genius_server, record_genius_failure } from './genius_ingest';
import type { GeniusIngestResult } from './genius_ingest';
import { song_hits } from './genius_pages';
import { client_services_to_ask } from './schedule';
import { load_track_context, search_query } from './store';
import type { LookupMap, TrackContext } from './store';

const log = logger('genius');

/**
 * The server's own Genius lookup, on demand only: `GET /tracks/:id/lyrics` once every server service has a current
 * NOT_FOUND and Genius is due, or an admin from the dashboard. Background rechecks, sync and the reconcile worker never
 * get here. While it's on (`server_genius_enabled`), Genius is a server-side service: clients get no CHECK_GENIUS, and
 * the server writes the GENIUS lookup row itself (FOUND / NOT_FOUND / INSTRUMENTAL through ingest, ERROR or SKIPPED
 * here). `POST /ingest/genius` stays for older app builds.
 *
 * lib-origin's Genius client makes the two requests (search, then the song page) with its own headers and referers,
 * through a transport: curl-impersonate (lib-origin's curl transport, Chrome's TLS and HTTP/2 fingerprint) first, and
 * the browser sidecar when it is configured and curl was challenged or failed (or as the only transport without curl).
 * The page state goes through the same matching and storing as a client's `POST /ingest/genius`.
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
	/** curl-impersonate (lib-origin's `genius_curl_transport`), the primary transport; null without GENIUS_CURL_BIN. */
	curl: Genius.GeniusFetch | null;
	/** The browser sidecar: the fallback after a challenge or a curl failure, or the only transport without curl. */
	browser: BrowserFetch | null;
	limiter: RequestLimiter;
	load_context: (track_id: string) => Promise<TrackContext | null>;
	/** Stores `result` (a page's preloaded_state, or `'NOT_FOUND'`) through the ingest path. */
	ingest: (user: AuthUser, track_id: string, result: unknown) => Promise<GeniusIngestResult['kind']>;
	/** Writes the GENIUS lookup row for a lookup that failed (`ERROR`) or that the rate limits refused (`SKIPPED`). */
	record_failure: (user: AuthUser, track_id: string, status: 'ERROR' | 'SKIPPED') => Promise<void>;
	track_retry_ms: number;
	now: () => number;
}

/** One response from genius.com, from whichever transport answered it. */
export interface GeniusHop extends Pick<BrowserResponse, 'status' | 'headers' | 'body'> {
	via: 'curl' | 'browser';
}

type Fetched = { ok: GeniusHop } | { fail: 'not_found' | 'failed' } | null;
type Failure = 'not_found' | 'failed' | 'skipped';

const error_message = (err: unknown) => (err instanceof Error ? err.message : String(err));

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

	/** One request: curl first; the sidecar after a challenge or a curl failure when it's there. Throws when neither answered. */
	private async transport(url: string, headers: [string, string][], kind: 'json' | 'html'): Promise<GeniusHop> {
		const { curl, browser } = this.deps;
		if (curl) {
			try {
				const res = await curl(url, headers);
				const hop: GeniusHop = { via: 'curl', status: res.status, headers: { 'content-type': res.headers.get('content-type'), 'cf-mitigated': res.headers.get('cf-mitigated') }, body: await res.text() };
				if (!browser || !is_challenge(hop)) return hop;
				log.info('curl-impersonate was challenged; trying the browser sidecar', { kind });
			} catch (err) {
				if (!browser) throw err;
				log.warn('curl-impersonate failed; trying the browser sidecar', { kind, error: error_message(err) });
			}
		}
		if (!browser) throw new Error('no Genius transport');
		const res = await browser(url, kind);
		if (res.outcome !== 'no_challenge') log.info(`Genius challenge ${res.outcome}`, { kind, clicks: res.clicks, ms: res.ms });
		return { via: 'browser', status: res.status, headers: res.headers, body: res.body };
	}

	/**
	 * One limited request. A challenge the sidecar couldn't get past is tried once more (a fresh page load there); a
	 * challenge on curl without a sidecar, a second one, a 429, an error or an unreachable transport pauses all Genius
	 * requests. `null`: the limiter refused.
	 */
	private async request(url: string, headers: [string, string][]): Promise<Fetched> {
		const { limiter } = this.deps;
		const kind = new URL(url).pathname.startsWith('/api/') ? 'json' : 'html';
		for (let attempt = 0; attempt < 2; attempt++) {
			let res: GeniusHop | null;
			try {
				res = await limiter.run(() => this.transport(url, headers, kind));
			} catch (err) {
				limiter.failed();
				log.warn('Genius request failed', { kind, error: error_message(err) });
				return { fail: 'failed' };
			}
			if (res === null) return null;
			if (is_challenge(res)) {
				if (attempt === 0 && res.via === 'browser') continue;
				limiter.failed();
				log.warn(`Genius challenged ${res.via === 'curl' ? 'curl-impersonate' : 'the browser sidecar'}`, { kind });
				return { fail: 'failed' };
			}
			if (res.status === 404) return { fail: 'not_found' };
			if (res.status < 200 || res.status >= 300) {
				limiter.failed();
				log.warn(`Genius answered ${res.status}`, { kind, via: res.via });
				return { fail: 'failed' };
			}
			limiter.succeeded();
			return { ok: res };
		}
		return { fail: 'failed' };
	}

	/** Records why a started lookup ended without a result: the GENIUS row says so instead of leaving it to clients. */
	private async give_up(user: AuthUser, track_id: string, why: 'failed' | 'skipped'): Promise<GeniusServerOutcome> {
		await this.deps.record_failure(user, track_id, why === 'failed' ? 'ERROR' : 'SKIPPED');
		return why;
	}

	private async lookup(user: AuthUser, track_id: string): Promise<GeniusServerOutcome> {
		const ctx = await this.deps.load_context(track_id);
		if (!ctx) return 'failed';
		// lib-origin's client makes the requests through this; the first failure is kept to tell what happened.
		let failure: Failure | null = null;
		const fetch: Genius.GeniusFetch = async (url, headers) => {
			const r = await this.request(url, headers);
			if (r === null || 'fail' in r) {
				failure ??= r === null ? 'skipped' : r.fail;
				throw new Error(`Genius request ${failure}`);
			}
			return new Response(r.ok.body, { status: r.ok.status, headers: r.ok.headers['content-type'] ? { 'content-type': r.ok.headers['content-type'] } : {} });
		};
		const query = search_query(ctx);
		const search = await Genius.search(query, { fetch });
		if (failure === 'not_found') return this.deps.ingest(user, track_id, 'NOT_FOUND');
		if (failure) return this.give_up(user, track_id, failure);
		const hits = 'error' in search ? null : song_hits(search);
		if (hits === null) {
			log.warn('unreadable Genius search response', { track_id, error: 'error' in search ? search.error : undefined });
			return this.give_up(user, track_id, 'failed');
		}
		const hit = pick_hit(hits, ctx);
		if (!hit) {
			log.info(`no Genius hit for track ${track_id}`, { query, hits: hits.length });
			return this.deps.ingest(user, track_id, 'NOT_FOUND');
		}
		const state = await Genius.get_lyrics_preloaded_state(hit, { fetch });
		if (failure === 'skipped') return this.give_up(user, track_id, 'skipped');
		if (failure) return this.give_up(user, track_id, 'failed');
		if ('error' in state) {
			log.warn('no __PRELOADED_STATE__ on the Genius page', { track_id, path: hit.path, error: state.error });
			return this.give_up(user, track_id, 'failed');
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

async function record_failure(user: AuthUser, track_id: string, status: 'ERROR' | 'SKIPPED') {
	await db.transaction(async tx => record_genius_failure(tx, user, track_id, status));
}

/** Server-side Genius is on: GENIUS_SERVER isn't `off` and there's a transport (curl-impersonate or the sidecar). */
export function server_genius_enabled(): boolean {
	return config.GENIUS_SERVER !== 'off' && (config.GENIUS_CURL_BIN !== '' || config.GENIUS_BROWSER_URL !== '');
}

let instance: GeniusOnDemand | null = null;

function curl_transport(): Genius.GeniusFetch | null {
	if (!config.GENIUS_CURL_BIN) return null;
	const curl = genius_curl_transport({ binary: config.GENIUS_CURL_BIN, target: config.GENIUS_CURL_TARGET, timeout_ms: config.GENIUS_CURL_TIMEOUT_MS, proxy: config.GENIUS_PROXY });
	// The proxy URL carries its password; only its host is logged.
	const via = config.GENIUS_PROXY ? ` via proxy ${URL.parse(config.GENIUS_PROXY)?.host ?? '(unparsable)'}` : '';
	curl.probe().then(
		version => log.info(`server Genius through ${version} (--impersonate ${config.GENIUS_CURL_TARGET})${via}${config.GENIUS_BROWSER_URL ? ', browser sidecar as fallback' : ''}`),
		(err: unknown) => log.error(`curl-impersonate is unusable${config.GENIUS_BROWSER_URL ? '; only the browser sidecar will answer' : ''}`, err)
	);
	return curl;
}

/** The process-wide on-demand runner, or null when server-side Genius is off (Genius stays with the clients). */
export function genius_on_demand(): GeniusOnDemand | null {
	if (!server_genius_enabled()) return null;
	instance ??= new GeniusOnDemand({
		curl: curl_transport(),
		browser: config.GENIUS_BROWSER_URL ? sidecar_fetch(config.GENIUS_BROWSER_URL, config.GENIUS_BROWSER_TIMEOUT_MS) : null,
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
		record_failure,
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

/**
 * The one on-demand trigger, from `GET /tracks/:id/lyrics` after the server services found nothing: runs only when
 * Genius is due for this track (every server service has a current NOT_FOUND, not instrumental, Genius due) and neither
 * the track nor Genius as a whole is waiting out a failure. Resolves with the outcome, `'pending'` when the lookup is
 * still running past the deadline (it stores later), or null when it didn't run.
 */
export async function server_genius_step(runner: GeniusOnDemand | null, user: AuthUser, track_id: string, lookups: LookupMap, instrumental: boolean, now: Date, deadline_ms: number): Promise<GeniusServerOutcome | 'pending' | null> {
	if (!runner || !client_services_to_ask(lookups, now, instrumental).includes('GENIUS') || !runner.may_try(track_id)) return null;
	return with_deadline(runner.run(user, track_id), deadline_ms);
}

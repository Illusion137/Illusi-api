import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { config } from '../../config';
import { logger } from '../../core/log';

const log = logger('genius');

/**
 * Cloudflare clearance for genius.com. Genius answers non-browser clients with a challenge (403, `cf-mitigated:
 * challenge`); the browser sidecar (browser/, GENIUS_BROWSER_URL) solves it in headful Chromium once and hands back
 * its cookies and User-Agent, which are then sent with lib-origin's Genius requests. cf_clearance is bound to the IP
 * and User-Agent that solved it, so both are kept together. Cached in memory and in GENIUS_CLEARANCE_FILE for
 * GENIUS_CLEARANCE_TTL_MS (or until the cookie's own expiry, if sooner).
 */
export interface Clearance {
	/** `name=value; ...` for every genius.com cookie the browser held. */
	cookie: string;
	user_agent: string;
	obtained_at: number;
	expires_at: number;
}

/** What the sidecar returns from `POST /clearance`. */
export interface SolvedChallenge {
	user_agent: string;
	cookies: readonly { name: string; value: string; expires?: number }[];
}

/** Launches the browser and solves the challenge; injected in tests. */
export type ChallengeSolver = (url: string) => Promise<SolvedChallenge>;

export interface ClearanceOptions {
	file: string | null;
	ttl_ms: number;
	/** Browser launches: at least this far apart, at most this many per rolling hour. */
	launch_min_interval_ms: number;
	launch_max_per_hour: number;
	/** First wait after a failed launch; doubles per consecutive failure up to `launch_max_backoff_ms`. */
	launch_backoff_ms: number;
	launch_max_backoff_ms: number;
	solver: ChallengeSolver | null;
	now: () => number;
}

const CHALLENGE_MARKERS = [/<title>\s*just a moment/iu, /cf-chl-|challenge-platform|cf_chl_opt/iu, /<title>\s*attention required/iu];

/** A Cloudflare challenge: `cf-mitigated: challenge`, or a 403/503 page carrying the challenge script. */
export function is_challenge(status: number, headers: Pick<Headers, 'get'> | null, body?: string): boolean {
	if (headers?.get('cf-mitigated')?.toLowerCase() === 'challenge') return true;
	if (status !== 403 && status !== 503) return false;
	return body !== undefined && CHALLENGE_MARKERS.some(re => re.test(body));
}

/** The sidecar client: `POST {GENIUS_BROWSER_URL}/clearance`. */
export function sidecar_solver(base_url: string, timeout_ms: number): ChallengeSolver {
	return async (url) => {
		const res = await fetch(`${base_url.replace(/\/+$/u, '')}/clearance`, {
			method: 'POST',
			headers: { 'content-type': 'application/json' },
			body: JSON.stringify({ url, timeout_ms }),
			signal: AbortSignal.timeout(timeout_ms + 15_000)
		});
		const body = await res.json().catch(() => null) as (SolvedChallenge & { error?: string; blocked?: boolean }) | null;
		if (!res.ok || !body) throw new Error(`browser sidecar answered ${res.status}${body?.error ? `: ${body.error}` : ''}`);
		if (body.blocked) throw new Error('browser sidecar is still challenged');
		return body;
	};
}

function is_clearance(value: unknown): value is Clearance {
	if (typeof value !== 'object' || value === null) return false;
	const v = value as Record<string, unknown>;
	return typeof v.cookie === 'string' && typeof v.user_agent === 'string' && typeof v.obtained_at === 'number' && typeof v.expires_at === 'number';
}

export class GeniusClearance {
	private cached: Clearance | null = null;
	private loaded = false;
	private pending: Promise<Clearance | null> | null = null;
	private launches: number[] = [];
	private failures = 0;
	private blocked_until = 0;

	constructor(private readonly opts: ClearanceOptions) {}

	get enabled(): boolean {
		return this.opts.solver !== null;
	}

	/** A cached clearance that is still valid, without launching anything. */
	async current(): Promise<Clearance | null> {
		await this.load();
		const c = this.cached;
		return c && c.expires_at > this.opts.now() ? c : null;
	}

	/** The cached clearance, or a fresh one when allowed to launch. Concurrent callers share one launch. */
	async get(url = 'https://genius.com/'): Promise<Clearance | null> {
		const c = await this.current();
		if (c) return c;
		return this.refresh(url);
	}

	/** Drops `stale` (the clearance a challenged request used) and solves again; single-flight, launch-limited. */
	async refresh(url = 'https://genius.com/', stale?: Clearance): Promise<Clearance | null> {
		if (this.pending) return this.pending;
		await this.load();
		if (stale && this.cached?.obtained_at === stale.obtained_at) await this.store(null);
		// Another caller may have refreshed since `stale` was handed out.
		const c = await this.current();
		if (c) return c;
		if (this.pending) return this.pending;
		if (!this.may_launch()) return null;
		this.pending = this.launch(url).finally(() => { this.pending = null; });
		return this.pending;
	}

	/** Why a launch would be refused right now (null: allowed). */
	launch_blocked_reason(): string | null {
		if (!this.opts.solver) return 'no browser configured';
		const now = this.opts.now();
		if (now < this.blocked_until) return `backing off until ${new Date(this.blocked_until).toISOString()}`;
		this.launches = this.launches.filter(t => t > now - 3_600_000);
		const last = this.launches.at(-1);
		if (last !== undefined && now - last < this.opts.launch_min_interval_ms) return 'launched too recently';
		if (this.launches.length >= this.opts.launch_max_per_hour) return 'hourly launch limit reached';
		return null;
	}

	private may_launch(): boolean {
		const reason = this.launch_blocked_reason();
		if (reason) log.info(`not launching the browser: ${reason}`);
		return reason === null;
	}

	private async launch(url: string): Promise<Clearance | null> {
		const now = this.opts.now();
		this.launches.push(now);
		try {
			const solved = await this.opts.solver!(url);
			const cf = solved.cookies.find(c => c.name === 'cf_clearance');
			if (!cf) throw new Error('no cf_clearance cookie after the challenge');
			const done = this.opts.now();
			const cookie_expiry = cf.expires !== undefined && cf.expires > 0 ? cf.expires * 1000 : Infinity;
			const clearance: Clearance = {
				cookie: solved.cookies.map(c => `${c.name}=${c.value}`).join('; '),
				user_agent: solved.user_agent,
				obtained_at: done,
				expires_at: Math.min(done + this.opts.ttl_ms, cookie_expiry)
			};
			this.failures = 0;
			this.blocked_until = 0;
			await this.store(clearance);
			log.info('got Genius clearance', { ms: done - now, expires_at: new Date(clearance.expires_at).toISOString() });
			return clearance;
		} catch (err) {
			this.failures++;
			const wait = Math.min(this.opts.launch_backoff_ms * 2 ** (this.failures - 1), this.opts.launch_max_backoff_ms);
			this.blocked_until = this.opts.now() + wait;
			log.warn(`Genius clearance failed (${this.failures} in a row); next launch in ${Math.round(wait / 60_000)} min`, { error: err instanceof Error ? err.message : String(err) });
			return null;
		}
	}

	private async load() {
		if (this.loaded) return;
		this.loaded = true;
		if (!this.opts.file) return;
		try {
			const parsed: unknown = JSON.parse(await readFile(this.opts.file, 'utf8'));
			if (is_clearance(parsed)) this.cached = parsed;
		} catch (err) {
			if ((err as NodeJS.ErrnoException).code !== 'ENOENT') log.warn('unreadable Genius clearance file; ignoring it', { error: String(err) });
		}
	}

	private async store(c: Clearance | null) {
		this.cached = c;
		if (!this.opts.file) return;
		try {
			await mkdir(path.dirname(this.opts.file), { recursive: true });
			const tmp = `${this.opts.file}.tmp`;
			await writeFile(tmp, JSON.stringify(c ?? {}), { mode: 0o600 });
			await rename(tmp, this.opts.file);
		} catch (err) {
			log.warn('could not write the Genius clearance file', { error: String(err) });
		}
	}
}

export function clearance_from_config(): GeniusClearance {
	return new GeniusClearance({
		file: config.GENIUS_CLEARANCE_FILE || null,
		ttl_ms: config.GENIUS_CLEARANCE_TTL_MIN * 60_000,
		launch_min_interval_ms: config.GENIUS_BROWSER_MIN_INTERVAL_MIN * 60_000,
		launch_max_per_hour: config.GENIUS_BROWSER_MAX_PER_HOUR,
		launch_backoff_ms: config.GENIUS_BROWSER_BACKOFF_MIN * 60_000,
		launch_max_backoff_ms: 6 * 3_600_000,
		solver: config.GENIUS_BROWSER_URL ? sidecar_solver(config.GENIUS_BROWSER_URL, config.GENIUS_BROWSER_TIMEOUT_MS) : null,
		now: Date.now
	});
}

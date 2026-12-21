import { readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';

vi.mock('../../db', () => ({ db: {} }));
vi.mock('./genius_ingest', () => ({ ingest_genius_server: vi.fn() }));

import type { AuthUser } from '../../core/auth/tokens';
import type { Genius } from '@origin/genius/genius';
import type { BrowserFetch, BrowserResponse } from './genius_browser';
import { GeniusOnDemand, pick_hit, RequestLimiter, server_genius_step } from './genius_server';
import type { OnDemandDeps } from './genius_server';
import type { LookupMap, TrackContext } from './store';
import type { LookupLike, LookupStatus, LyricsService } from './types';

const user: AuthUser = { id: 'user-1', role: 'USER', sid: 's' };
const ctx = { title: 'HUMBLE.', artists: [{ name: 'Kendrick Lamar' }] } as TrackContext;

/** A fake clock that `sleep` advances. */
function clock(start = 1_000_000) {
	const c = { t: start, now: () => c.t, sleep: async (ms: number) => { c.t += ms; } };
	return c;
}

function limiter(c = clock(), over: Partial<ConstructorParameters<typeof RequestLimiter>[0]> = {}) {
	return new RequestLimiter({ min_interval_ms: 5_000, max_per_hour: 60, cooldown_ms: 15 * 60_000, max_cooldown_ms: 6 * 3_600_000, now: c.now, sleep: c.sleep, ...over });
}

const ok = (body: string, status = 200): BrowserResponse => ({ status, body, headers: { 'content-type': null, 'cf-mitigated': null }, outcome: 'no_challenge', clicks: 0, ms: 1 });
const challenged: BrowserResponse = { status: 403, body: '<title>Just a moment...</title>', headers: { 'content-type': 'text/html', 'cf-mitigated': 'challenge' }, outcome: 'failed', clicks: 3, ms: 1 };
const SEARCH = JSON.stringify({ response: { sections: [{ type: 'song', hits: [{ index: 'song', result: { path: '/Kendrick-lamar-humble-lyrics', title: 'HUMBLE.', primary_artist: { name: 'Kendrick Lamar' }, artist_names: 'Kendrick Lamar' } }] }] } });
const STATE = { songPage: { song: 1 } };
const PAGE = `<script>window.__PRELOADED_STATE__ = JSON.parse('${JSON.stringify(STATE).replace(/"/gu, '\\"')}');</script>`;

/** Answers search and page requests from queues of responses. */
function sidecar(search: (BrowserResponse | Error)[], page: (BrowserResponse | Error)[] = [ok(PAGE)]) {
	return vi.fn<BrowserFetch>(async (_url, kind) => {
		const next = (kind === 'json' ? search : page).shift();
		if (!next) throw new Error(`unexpected ${kind} request`);
		if (next instanceof Error) throw next;
		return next;
	});
}

/** A runner whose only transport is the sidecar `browser` (pass `curl` in `over` for curl first). */
function runner(browser: BrowserFetch | null, over: Partial<OnDemandDeps> = {}) {
	const c = clock();
	const ingest = vi.fn<OnDemandDeps['ingest']>(async (_u, _t, result) => (result === 'NOT_FOUND' ? 'not_found' : 'stored'));
	const record_failure = vi.fn<OnDemandDeps['record_failure']>(async () => undefined);
	const deps: OnDemandDeps = { curl: null, browser, limiter: limiter(c), load_context: async () => ctx, ingest, record_failure, track_retry_ms: 6 * 3_600_000, now: c.now, ...over };
	return { r: new GeniusOnDemand(deps), ingest, record_failure, c, deps };
}

type CurlReply = { status: number; body: string; headers?: Record<string, string> } | Error;
/** A curl-impersonate transport answering from a queue; records each request's URL and header names. */
function curl(replies: CurlReply[]) {
	return vi.fn<Genius.GeniusFetch>(async () => {
		const next = replies.shift();
		if (!next) throw new Error('unexpected curl request');
		if (next instanceof Error) throw next;
		return new Response(next.body, { status: next.status, headers: next.headers });
	});
}
const CURL_CHALLENGE: CurlReply = { status: 403, body: '<title>Just a moment...</title>', headers: { 'cf-mitigated': 'challenge' } };

describe('RequestLimiter', () => {
	it('runs one request at a time, spaced by the minimum interval', async () => {
		const c = clock();
		const l = limiter(c);
		const starts: number[] = [];
		let running = 0;
		let max_running = 0;
		const task = async () => {
			running++;
			max_running = Math.max(max_running, running);
			starts.push(c.t);
			await Promise.resolve();
			running--;
			return 'done';
		};
		expect(await Promise.all([l.run(task), l.run(task), l.run(task)])).toEqual(['done', 'done', 'done']);
		expect(max_running).toBe(1);
		expect(starts.map(t => t - starts[0])).toEqual([0, 5_000, 10_000]);
	});

	it('refuses past the hourly cap until the oldest request is an hour old', async () => {
		const c = clock();
		const l = limiter(c, { max_per_hour: 2, min_interval_ms: 0 });
		const task = vi.fn(async () => 'ran');
		expect(await l.run(task)).toBe('ran');
		expect(await l.run(task)).toBe('ran');
		expect(await l.run(task)).toBeNull();
		expect(l.blocked_reason()).toMatch(/hourly/u);
		c.t += 3_600_001;
		expect(await l.run(task)).toBe('ran');
		expect(task).toHaveBeenCalledTimes(3);
	});

	it('cools down after failures, doubling, and a success resets the doubling', async () => {
		const c = clock();
		const l = limiter(c, { min_interval_ms: 0 });
		const task = vi.fn(async () => 'ran');
		l.failed();
		expect(await l.run(task)).toBeNull();
		c.t += 15 * 60_000;
		expect(await l.run(task)).toBe('ran');
		l.succeeded();
		l.failed();
		l.failed();
		c.t += 15 * 60_000 + 1;
		// The second failure in a row doubled the wait to 30 minutes.
		expect(await l.run(task)).toBeNull();
		c.t += 15 * 60_000;
		expect(await l.run(task)).toBe('ran');
		l.succeeded();
		l.failed();
		c.t += 15 * 60_000;
		expect(await l.run(task)).toBe('ran');
	});
});

describe('pick_hit', () => {
	const result = (title: string, artist: string, p = '/x') => ({ result: { path: p, title, primary_artist: { name: artist }, artist_names: artist } as never });

	it('takes the first hit whose title and artist look like the track', () => {
		const hits = [result('HUMBLE. (Deutsche Übersetzung)', 'Genius Deutsche Übersetzungen', '/de'), result('HUMBLE.', 'Kendrick Lamar', '/en')];
		expect(pick_hit(hits, ctx)?.path).toBe('/en');
	});

	it('is null when nothing looks like it', () => {
		expect(pick_hit([result('DNA.', 'Kendrick Lamar')], ctx)).toBeNull();
	});
});

describe('GeniusOnDemand', () => {
	it('searches, loads the matching page and ingests its page state', async () => {
		const fetch = sidecar([ok(SEARCH)]);
		const { r, ingest } = runner(fetch);
		expect(await r.run(user, 't1')).toBe('stored');
		expect(fetch.mock.calls.map(([url, kind]) => [url, kind])).toEqual([
			['https://genius.com/api/search/multi?per_page=5&q=Kendrick+Lamar+HUMBLE.', 'json'],
			['https://genius.com/Kendrick-lamar-humble-lyrics', 'html']
		]);
		expect(ingest).toHaveBeenCalledWith(user, 't1', STATE);
	});

	it('records NOT_FOUND when no hit matches', async () => {
		const { r, ingest } = runner(sidecar([ok(JSON.stringify({ response: { sections: [] } }))]));
		expect(await r.run(user, 't1')).toBe('not_found');
		expect(ingest).toHaveBeenCalledWith(user, 't1', 'NOT_FOUND');
	});

	it('shares one lookup between concurrent callers for the same track', async () => {
		const fetch = sidecar([ok(SEARCH)]);
		const { r } = runner(fetch);
		const [a, b] = [r.run(user, 't1'), r.run(user, 't1')];
		expect(r.is_running('t1')).toBe(true);
		expect(await a).toBe('stored');
		expect(await b).toBe('stored');
		expect(fetch).toHaveBeenCalledTimes(2);
		expect(r.is_running('t1')).toBe(false);
	});

	it('retries a challenge once, then pauses every Genius request', async () => {
		const fetch = sidecar([challenged, challenged]);
		const { r, deps, ingest } = runner(fetch);
		expect(await r.run(user, 't1')).toBe('failed');
		expect(fetch).toHaveBeenCalledTimes(2);
		expect(ingest).not.toHaveBeenCalled();
		expect(deps.limiter.blocked_reason()).toMatch(/cooling down/u);
		// Another track is refused without a request while cooling down.
		expect(r.may_try('t2')).toBe(false);
		expect(await r.run(user, 't2')).toBe('skipped');
		expect(fetch).toHaveBeenCalledTimes(2);
	});

	it('goes on when the retry after a challenge passes', async () => {
		const { r, deps } = runner(sidecar([challenged, ok(SEARCH)]));
		expect(await r.run(user, 't1')).toBe('stored');
		expect(deps.limiter.blocked_reason()).toBeNull();
	});

	it('pauses Genius when the sidecar is unreachable', async () => {
		const { r, deps } = runner(sidecar([new Error('connect ECONNREFUSED')]));
		expect(await r.run(user, 't1')).toBe('failed');
		expect(deps.limiter.blocked_reason()).toMatch(/cooling down/u);
	});

	it('fails without ingesting when the page has no state', async () => {
		const { r, ingest } = runner(sidecar([ok(SEARCH)], [ok('<html>changed layout</html>')]));
		expect(await r.run(user, 't1')).toBe('failed');
		expect(ingest).not.toHaveBeenCalled();
	});

	it('leaves a failed track alone for a while, unless forced', async () => {
		const fetch = sidecar([new Error('boom'), ok(SEARCH)]);
		const { r, c, deps } = runner(fetch, { limiter: limiter(clock(), { cooldown_ms: 0 }) });
		expect(await r.run(user, 't1')).toBe('failed');
		expect(r.may_try('t1')).toBe(false);
		expect(await r.run(user, 't1')).toBe('skipped');
		expect(fetch).toHaveBeenCalledTimes(1);
		expect(await r.run(user, 't1', true)).toBe('stored');
		c.t += deps.track_retry_ms;
		expect(r.may_try('t1')).toBe(true);
	});
});

describe('GeniusOnDemand with curl-impersonate', () => {
	it('makes both requests through curl with lib-origin\'s headers, without the sidecar', async () => {
		const c = curl([{ status: 200, body: SEARCH, headers: { 'content-type': 'application/json' } }, { status: 200, body: PAGE }]);
		const browser = sidecar([]);
		const { r, ingest } = runner(browser, { curl: c });
		expect(await r.run(user, 't1')).toBe('stored');
		expect(c.mock.calls.map(([url]) => url)).toEqual([
			'https://genius.com/api/search/multi?per_page=5&q=Kendrick+Lamar+HUMBLE.',
			'https://genius.com/Kendrick-lamar-humble-lyrics'
		]);
		const [search_headers, page_headers] = c.mock.calls.map(([, headers]) => Object.fromEntries(headers));
		expect(search_headers).toMatchObject({ 'accept': 'application/json, text/plain, */*', 'x-requested-with': 'XMLHttpRequest', 'sec-fetch-mode': 'cors' });
		expect(page_headers).toMatchObject({ 'sec-fetch-mode': 'navigate', 'referer': 'https://genius.com/search?q=Kendrick%20Lamar%20HUMBLE.' });
		expect(browser).not.toHaveBeenCalled();
		expect(ingest).toHaveBeenCalledWith(user, 't1', STATE);
	});

	it('falls back to the sidecar for a request curl was challenged on', async () => {
		const c = curl([CURL_CHALLENGE, { status: 200, body: PAGE }]);
		const browser = sidecar([ok(SEARCH)]);
		const { r, deps } = runner(browser, { curl: c });
		expect(await r.run(user, 't1')).toBe('stored');
		expect(browser).toHaveBeenCalledTimes(1);
		expect(c).toHaveBeenCalledTimes(2);
		expect(deps.limiter.blocked_reason()).toBeNull();
	});

	it('falls back to the sidecar when curl fails (a missing binary too)', async () => {
		const { r } = runner(sidecar([ok(SEARCH)]), { curl: curl([new Error('curl-impersonate binary not found'), { status: 200, body: PAGE }]) });
		expect(await r.run(user, 't1')).toBe('stored');
	});

	it('without a sidecar, a curl challenge isn\'t retried: it pauses Genius and records ERROR', async () => {
		const c = curl([CURL_CHALLENGE]);
		const { r, deps, record_failure, ingest } = runner(null, { curl: c });
		expect(await r.run(user, 't1')).toBe('failed');
		expect(c).toHaveBeenCalledTimes(1);
		expect(deps.limiter.blocked_reason()).toMatch(/cooling down/u);
		expect(record_failure).toHaveBeenCalledWith(user, 't1', 'ERROR');
		expect(ingest).not.toHaveBeenCalled();
	});

	it('a 404 search is NOT_FOUND; a broken page is ERROR', async () => {
		const a = runner(null, { curl: curl([{ status: 404, body: '' }]) });
		expect(await a.r.run(user, 't1')).toBe('not_found');
		expect(a.ingest).toHaveBeenCalledWith(user, 't1', 'NOT_FOUND');
		const b = runner(null, { curl: curl([{ status: 200, body: SEARCH }, { status: 200, body: '<html>changed layout</html>' }]) });
		expect(await b.r.run(user, 't1')).toBe('failed');
		expect(b.record_failure).toHaveBeenCalledWith(user, 't1', 'ERROR');
	});

	it('records SKIPPED when the hourly cap refuses the request', async () => {
		const c = curl([]);
		const { r, record_failure } = runner(null, { curl: c, limiter: limiter(clock(), { max_per_hour: 0 }) });
		expect(await r.run(user, 't1')).toBe('skipped');
		expect(c).not.toHaveBeenCalled();
		expect(record_failure).toHaveBeenCalledWith(user, 't1', 'SKIPPED');
	});
});

const lookup = (status: LookupStatus): LookupLike => ({ status, attempts: 1, attempted_at: new Date(0), retry_after: new Date(Date.now() + 86_400_000) });
const all_servers_not_found = (): LookupMap => new Map<LyricsService, LookupLike>(
	(['BINILYRICS', 'LRCRED', 'UNISON', 'QQMUSIC', 'KUGOU', 'LRCLIB'] as const).map(s => [s, lookup('NOT_FOUND')])
);

describe('server_genius_step (the on-demand trigger)', () => {
	const now = new Date();

	it('does nothing when server-side Genius is off', async () => {
		expect(await server_genius_step(null, user, 't1', all_servers_not_found(), false, now, 1000)).toBeNull();
	});

	it('runs only once every server service has a current NOT_FOUND and Genius is due', async () => {
		const { r } = runner(sidecar([ok(SEARCH)]));
		const pending_servers = all_servers_not_found();
		pending_servers.delete('LRCLIB');
		expect(await server_genius_step(r, user, 't1', pending_servers, false, now, 1000)).toBeNull();
		expect(await server_genius_step(r, user, 't1', all_servers_not_found(), true, now, 1000)).toBeNull();
		const genius_tried = all_servers_not_found().set('GENIUS', lookup('NOT_FOUND'));
		expect(await server_genius_step(r, user, 't1', genius_tried, false, now, 1000)).toBeNull();
		expect(await server_genius_step(r, user, 't1', all_servers_not_found(), false, now, 1000)).toBe('stored');
	});

	it('answers pending while a slow lookup is still running', async () => {
		let release: (r: BrowserResponse) => void = () => undefined;
		const fetch = vi.fn<BrowserFetch>(() => new Promise((resolve) => { release = resolve; }));
		const { r } = runner(fetch);
		expect(await server_genius_step(r, user, 't1', all_servers_not_found(), false, now, 5)).toBe('pending');
		release(ok('{}'));
	});

	it('is not called from background, sync or worker code', () => {
		// Only the lyrics route (GET /tracks/:id/lyrics) and the admin trigger may start a server Genius lookup.
		const src = path.resolve(__dirname, '../..');
		const users: string[] = [];
		const walk = (dir: string) => {
			for (const name of readdirSync(dir)) {
				const p = path.join(dir, name);
				if (statSync(p).isDirectory()) walk(p);
				else if (p.endsWith('.ts') && !p.endsWith('.test.ts') && /from '[./]+(?:lyrics\/)?genius_server'/u.test(readFileSync(p, 'utf8'))) users.push(path.relative(src, p));
			}
		};
		walk(src);
		expect(users.sort()).toEqual(['services/admin/index.ts', 'services/lyrics/index.ts']);
		const route = readFileSync(path.join(src, 'services/lyrics/index.ts'), 'utf8');
		expect(route.match(/genius_on_demand\(\)/gu)).toHaveLength(1);
		expect(route.slice(route.indexOf('async function get_track_lyrics'))).toContain('genius_on_demand()');
	});
});

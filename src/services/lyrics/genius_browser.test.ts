import { afterEach, describe, expect, it, vi } from 'vitest';
import { is_challenge, sidecar_fetch } from './genius_browser';

const res = (status: number, body = '', cf: string | null = null) => ({ status, body, headers: { 'content-type': 'text/html', 'cf-mitigated': cf } });

describe('is_challenge', () => {
	it('trusts cf-mitigated', () => {
		expect(is_challenge(res(403, '', 'challenge'))).toBe(true);
		expect(is_challenge(res(200, '', 'Challenge'))).toBe(true);
	});

	it('recognises a 403/503 challenge page by its markers', () => {
		expect(is_challenge(res(403, '<title>Just a moment...</title>'))).toBe(true);
		expect(is_challenge(res(503, '<script src="/cdn-cgi/challenge-platform/h/b/orchestrate"></script>'))).toBe(true);
	});

	it('is not fooled by a plain 403, or by markers on a 200 page', () => {
		expect(is_challenge(res(403, '{"meta":{"status":403}}'))).toBe(false);
		expect(is_challenge(res(200, 'lyrics mentioning just a moment and challenge-platform'))).toBe(false);
		expect(is_challenge(res(404, '<title>Just a moment...</title>'))).toBe(false);
	});
});

describe('sidecar_fetch', () => {
	afterEach(() => { vi.unstubAllGlobals(); });

	it('posts the url and kind and returns the sidecar response', async () => {
		const body = { status: 200, headers: { 'content-type': 'application/json', 'cf-mitigated': null }, body: '{}', outcome: 'no_challenge', clicks: 0, ms: 5 };
		const fetch = vi.fn(async () => new Response(JSON.stringify(body), { status: 200 }));
		vi.stubGlobal('fetch', fetch);
		const out = await sidecar_fetch('http://browser:8790/', 1000)('https://genius.com/api/search/multi?q=x', 'json');
		expect(out).toEqual(body);
		const [url, init] = fetch.mock.calls[0] as unknown as [string, RequestInit];
		expect(url).toBe('http://browser:8790/fetch');
		expect(JSON.parse(init.body as string)).toEqual({ url: 'https://genius.com/api/search/multi?q=x', kind: 'json', timeout_ms: 1000 });
	});

	it('throws on a sidecar error', async () => {
		vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ error: 'browser crashed' }), { status: 502 })));
		await expect(sidecar_fetch('http://browser:8790', 1000)('https://genius.com/', 'html')).rejects.toThrow('502: browser crashed');
	});
});

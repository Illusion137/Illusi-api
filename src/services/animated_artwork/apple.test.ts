import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { config } from '../../config';
import {
	AppleThrottledError, download_cover, lookup_album, parse_album, parse_master, parse_media_playlist, pick_variant, reset_apple_client, storefronts_for,
	token_expiry
} from './apple';
import type { Variant } from './apple';

const dir = mkdtempSync(path.join(tmpdir(), 'illusi-animated-artwork-'));
const saved = { ...config };
afterAll(() => { rmSync(dir, { recursive: true, force: true }); });
beforeEach(() => {
	reset_apple_client();
	config.ANIMATED_ARTWORK_REQUEST_INTERVAL_MS = 1000;
});
afterEach(() => {
	Object.assign(config, saved);
	vi.unstubAllGlobals();
	vi.useRealTimers();
});

const jwt = (payload: object) => `eyJhbGciOiJFUzI1NiJ9.${Buffer.from(JSON.stringify(payload)).toString('base64url')}.c2ln`;
const TOKEN = jwt({ iss: 'AMPWebPlay', exp: 1802212378 });

const MASTER = `#EXTM3U
#EXT-X-VERSION:7
#EXT-X-I-FRAME-STREAM-INF:BANDWIDTH=556195,CODECS="avc1.64001f",RESOLUTION=486x486,URI="trick.m3u8"
#EXT-X-STREAM-INF:AVERAGE-BANDWIDTH=2114569,BANDWIDTH=2251189,CODECS="avc1.64001f",FRAME-RATE=30.000,RESOLUTION=768x768
https://mvod.itunes.apple.com/a/v768.m3u8
#EXT-X-STREAM-INF:AVERAGE-BANDWIDTH=6685296,BANDWIDTH=7000000,CODECS="avc1.640020",RESOLUTION=1080x1080
https://mvod.itunes.apple.com/a/v1080_high.m3u8
#EXT-X-STREAM-INF:AVERAGE-BANDWIDTH=3783772,BANDWIDTH=4000000,CODECS="avc1.640020",RESOLUTION=1080x1080
v1080_low.m3u8
#EXT-X-STREAM-INF:AVERAGE-BANDWIDTH=3235608,BANDWIDTH=3500000,CODECS="hvc1.2.20000000.L123.B0",RESOLUTION=1080x1080
https://mvod.itunes.apple.com/a/h1080.m3u8
#EXT-X-STREAM-INF:AVERAGE-BANDWIDTH=13605802,BANDWIDTH=14000000,CODECS="hvc1.2.20000000.H150.B0",RESOLUTION=1920x1920
https://mvod.itunes.apple.com/a/h1920.m3u8
`;

const MEDIA = `#EXTM3U
#EXT-X-TARGETDURATION:3
#EXT-X-VERSION:7
#EXT-X-PLAYLIST-TYPE:VOD
#EXT-X-MAP:URI="cover.mp4",BYTERANGE="897@0"
#EXTINF:2.83333,
#EXT-X-BYTERANGE:1000@897
cover.mp4
#EXTINF:2.83333,
#EXT-X-BYTERANGE:500
cover.mp4
#EXT-X-ENDLIST
`;

describe('parsing', () => {
	it('lists video renditions with absolute URLs, skipping I-frame playlists', () => {
		const variants = parse_master(MASTER, 'https://mvod.itunes.apple.com/a/master.m3u8');
		expect(variants.map(v => [v.width, v.codecs.slice(0, 4), v.bandwidth])).toEqual([
			[768, 'avc1', 2114569], [1080, 'avc1', 6685296], [1080, 'avc1', 3783772], [1080, 'hvc1', 3235608], [1920, 'hvc1', 13605802]
		]);
		expect(variants[2].url).toBe('https://mvod.itunes.apple.com/a/v1080_low.m3u8');
	});

	it('picks the largest H.264 rendition within the limit, at its lowest bitrate', () => {
		const variants = parse_master(MASTER, 'https://mvod.itunes.apple.com/a/master.m3u8');
		expect(pick_variant(variants, 1080)?.url).toBe('https://mvod.itunes.apple.com/a/v1080_low.m3u8');
		expect(pick_variant(variants, 800)?.width).toBe(768);
		expect(pick_variant(variants, 500)?.width).toBe(768);
		expect(pick_variant(variants.filter(v => v.codecs.startsWith('hvc1')), 1080)).toBeNull();
	});

	it('keeps a tall rendition by its longer side', () => {
		const tall: Variant[] = [
			{ url: 'a', width: 810, height: 1080, bandwidth: 1, codecs: 'avc1.640020' },
			{ url: 'b', width: 1080, height: 1440, bandwidth: 1, codecs: 'avc1.640020' }
		];
		expect(pick_variant(tall, 1080)?.url).toBe('a');
	});

	it('finds the one byte-ranged file of a rendition and its length', () => {
		expect(parse_media_playlist(MEDIA, 'https://mvod.itunes.apple.com/a/v.m3u8')).toEqual({ url: 'https://mvod.itunes.apple.com/a/cover.mp4', bytes: 2397 });
		expect(() => parse_media_playlist('#EXTM3U\n#EXTINF:2,\nseg1.ts\n#EXTINF:2,\nseg2.ts\n', 'https://x/a.m3u8')).toThrow();
	});

	it('reads the square and tall covers of a catalog album, or none', () => {
		const video = (n: string) => ({ video: `https://mvod.itunes.apple.com/${n}.m3u8`, previewFrame: { bgColor: '03091E' } });
		expect(parse_album({ data: [{ attributes: { editorialVideo: { motionDetailSquare: video('s'), motionDetailTall: video('t') } } }] })).toEqual({
			kind: 'found',
			square: { master_url: 'https://mvod.itunes.apple.com/s.m3u8', bg_color: '03091e' },
			tall: { master_url: 'https://mvod.itunes.apple.com/t.m3u8', bg_color: '03091e' }
		});
		expect(parse_album({ data: [{ attributes: { name: 'x' } }] })).toEqual({ kind: 'none' });
		expect(parse_album({ data: [] })).toEqual({ kind: 'missing' });
	});

	it('maps an iTunes country to the storefronts to try', () => {
		expect(storefronts_for('USA')).toEqual(['us']);
		expect(storefronts_for('GBR')).toEqual(['us', 'gb']);
		expect(storefronts_for('jp')).toEqual(['us', 'jp']);
		expect(storefronts_for(null)).toEqual(['us']);
		expect(storefronts_for('XXX')).toEqual(['us']);
	});

	it('reads a token\'s expiry', () => {
		expect(token_expiry(TOKEN)).toBe(1802212378_000);
		expect(token_expiry('nope')).toBeNull();
	});
});

/** Answers Apple's URLs; records when each request started. */
function apple(routes: Record<string, () => Response>) {
	const started: { url: string; at: number }[] = [];
	const mock = vi.fn(async (input: string | URL, _init?: RequestInit) => {
		const url = String(input);
		started.push({ url, at: Date.now() });
		const route = Object.entries(routes).find(([prefix]) => url.startsWith(prefix));
		return route ? route[1]() : new Response('not found', { status: 404 });
	});
	vi.stubGlobal('fetch', mock);
	return { mock, started };
}

const web_player = {
	'https://music.apple.com/us/browse': () => new Response('<script src="/assets/vendor~1.js"></script><script src="/assets/index~abc.js"></script>'),
	'https://music.apple.com/assets/index~abc.js': () => new Response(`const t="${TOKEN}";`)
};

describe('lookup_album', () => {
	it('gets the token once, then asks the catalog API, one request per interval', async () => {
		const { started, mock } = apple({
			...web_player,
			'https://amp-api.music.apple.com/v1/catalog/us/albums/1649434004': () => Response.json({ data: [{ attributes: { editorialVideo: {} } }] })
		});
		expect(await lookup_album('us', '1649434004')).toEqual({ kind: 'none' });
		expect(await lookup_album('us', '1649434004')).toEqual({ kind: 'none' });
		expect(started.map(s => new URL(s.url).pathname)).toEqual(['/us/browse', '/assets/index~abc.js', '/v1/catalog/us/albums/1649434004', '/v1/catalog/us/albums/1649434004']);
		for (let i = 1; i < started.length; i++) expect(started[i].at - started[i - 1].at).toBeGreaterThanOrEqual(995);
		expect((mock.mock.calls[2][1]?.headers as Record<string, string>).authorization).toBe(`Bearer ${TOKEN}`);
	}, 10_000);

	it('treats a 404 as missing from the storefront and a 429 as throttling', async () => {
		config.ANIMATED_ARTWORK_REQUEST_INTERVAL_MS = 1000;
		apple({ ...web_player, 'https://amp-api.music.apple.com/v1/catalog/us/albums/1': () => new Response('', { status: 404 }), 'https://amp-api.music.apple.com/v1/catalog/us/albums/2': () => new Response('', { status: 429 }) });
		expect(await lookup_album('us', '1')).toEqual({ kind: 'missing' });
		await expect(lookup_album('us', '2')).rejects.toBeInstanceOf(AppleThrottledError);
	}, 10_000);

	it('refetches the token once on a 401', async () => {
		let amp_calls = 0;
		const { started } = apple({
			...web_player,
			'https://amp-api.music.apple.com/': () => (++amp_calls === 1 ? new Response('', { status: 401 }) : Response.json({ data: [] }))
		});
		expect(await lookup_album('us', '5')).toEqual({ kind: 'missing' });
		expect(started.filter(s => s.url.includes('/browse'))).toHaveLength(2);
	}, 15_000);
});

describe('download_cover', () => {
	it('fetches the master, the picked rendition and exactly the bytes it covers', async () => {
		const bytes = Buffer.alloc(2397, 7);
		const { mock } = apple({
			'https://mvod.itunes.apple.com/a/master.m3u8': () => new Response(MASTER),
			'https://mvod.itunes.apple.com/a/v1080_low.m3u8': () => new Response(MEDIA),
			'https://mvod.itunes.apple.com/a/cover.mp4': () => new Response(bytes, { status: 206 })
		});
		const dest = path.join(dir, 'cover.mp4');
		const variant = await download_cover('https://mvod.itunes.apple.com/a/master.m3u8', dest);
		expect([variant.width, variant.height]).toEqual([1080, 1080]);
		expect(readFileSync(dest)).toEqual(bytes);
		expect((mock.mock.calls[2][1]?.headers as Record<string, string>).range).toBe('bytes=0-2396');
	}, 10_000);
});

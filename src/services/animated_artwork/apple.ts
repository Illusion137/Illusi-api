/**
 * Apple Music's animated album covers, fetched the way music.apple.com's web player does: with the public bearer token
 * from the player's JavaScript bundle, the catalog API's `editorialVideo` extension names an HLS playlist for the
 * square (`motionDetailSquare`) and the portrait (`motionDetailTall`) cover. Each rendition is a single fragmented MP4
 * that its playlist addresses by byte ranges, so one cover costs three requests: the master playlist, the rendition's
 * playlist and the file.
 *
 * Every request to Apple goes through one gate and starts at least ANIMATED_ARTWORK_REQUEST_INTERVAL_MS (never under a
 * second) after the previous one finished. A 429 or 403 stops the job for an hour (AppleThrottledError).
 */
import { createWriteStream } from 'node:fs';
import { Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import type { ReadableStream as WebReadableStream } from 'node:stream/web';
import { config } from '../../config';

const UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Safari/605.1.15';
const WEB_PLAYER = 'https://music.apple.com';
const AMP_API = 'https://amp-api.music.apple.com';
const TIMEOUT_MS = 30_000;
/** Covers run about 20 seconds; anything far bigger isn't one. */
const MAX_VIDEO_BYTES = 100 * 1024 * 1024;
/** Refetch the token this long before it expires (it lives about ten weeks). */
const TOKEN_MARGIN_MS = 24 * 3_600_000;

/** Apple refused us (429 or 403): stop asking for a while. */
export class AppleThrottledError extends Error {
	constructor(public status: number, url: string) {
		super(`Apple answered ${status} for ${new URL(url).host}`);
	}
}

export class AppleError extends Error {}

let last_request_end = 0;
let gate: Promise<unknown> = Promise.resolve();

/** Runs `task` (one request to Apple) after the previous one has finished and the interval has passed. */
function gated<T>(task: () => Promise<T>): Promise<T> {
	const run = gate.then(async () => {
		const wait = last_request_end + config.ANIMATED_ARTWORK_REQUEST_INTERVAL_MS - Date.now();
		if (wait > 0) await new Promise(resolve => setTimeout(resolve, wait));
		try {
			return await task();
		} finally {
			last_request_end = Date.now();
		}
	});
	gate = run.catch(() => undefined);
	return run;
}

/** For tests: forget the previous request's time and the cached token. */
export function reset_apple_client() {
	last_request_end = 0;
	gate = Promise.resolve();
	token = null;
}

function check(res: Response, url: string) {
	if (res.status === 429 || res.status === 403) throw new AppleThrottledError(res.status, url);
}

async function get_text(url: string, headers: Record<string, string> = {}): Promise<Response & { body_text: string }> {
	return gated(async () => {
		const res = await fetch(url, { headers: { 'user-agent': UA, ...headers }, signal: AbortSignal.timeout(TIMEOUT_MS) });
		check(res, url);
		return Object.assign(res, { body_text: await res.text() });
	});
}

let token: { value: string; refresh_at: number } | null = null;

const TOKEN_RE = /["'](eyJ[\w-]+\.[\w-]+\.[\w-]+)["']/u;

/** The web player's bearer token, from the first of its script bundles that holds one. Cached until near expiry. */
async function bearer_token(): Promise<string> {
	if (token && Date.now() < token.refresh_at) return token.value;
	const page = await get_text(`${WEB_PLAYER}/us/browse`);
	if (!page.ok) throw new AppleError(`the web player page answered ${page.status}`);
	const scripts = [...new Set([...page.body_text.matchAll(/\/assets\/[^"'\s]+\.js/gu)].map(m => m[0]))]
		.filter(s => /index|web-client|apple-music/u.test(s));
	for (const script of scripts) {
		const js = await get_text(`${WEB_PLAYER}${script}`);
		const found = js.ok ? TOKEN_RE.exec(js.body_text)?.[1] : undefined;
		if (!found) continue;
		const exp = token_expiry(found);
		token = { value: found, refresh_at: exp ? exp - TOKEN_MARGIN_MS : Date.now() + TOKEN_MARGIN_MS };
		return found;
	}
	throw new AppleError('no bearer token in the web player scripts');
}

/** The JWT's `exp` in ms, or null. */
export function token_expiry(jwt: string): number | null {
	try {
		const payload = JSON.parse(Buffer.from(jwt.split('.')[1], 'base64url').toString('utf8')) as { exp?: unknown };
		return typeof payload.exp === 'number' ? payload.exp * 1000 : null;
	} catch {
		return null;
	}
}

export interface CoverVideo { master_url: string; bg_color: string | null }
/** `missing`: the album isn't in that storefront. */
export type Lookup = { kind: 'missing' } | { kind: 'none' } | { kind: 'found'; square: CoverVideo | null; tall: CoverVideo | null };

interface EditorialVideo { video?: unknown; previewFrame?: { bgColor?: unknown } }

function cover_video(v: EditorialVideo | undefined): CoverVideo | null {
	if (typeof v?.video !== 'string' || !v.video.startsWith('https://')) return null;
	const bg = v.previewFrame?.bgColor;
	return { master_url: v.video, bg_color: typeof bg === 'string' && /^[0-9a-f]{6}$/iu.test(bg) ? bg.toLowerCase() : null };
}

/** Reads an AMP catalog album response. */
export function parse_album(body: unknown): Lookup {
	const album = (body as { data?: { attributes?: { editorialVideo?: Record<string, EditorialVideo> } }[] } | null)?.data?.[0];
	if (!album) return { kind: 'missing' };
	const ev = album.attributes?.editorialVideo;
	const square = cover_video(ev?.motionDetailSquare ?? ev?.motionSquareVideo1x1);
	const tall = cover_video(ev?.motionDetailTall ?? ev?.motionTallVideo3x4);
	return square || tall ? { kind: 'found', square, tall } : { kind: 'none' };
}

/** The album's animated covers in one storefront (two-letter code). */
export async function lookup_album(storefront: string, applemusic_id: string): Promise<Lookup> {
	const url = `${AMP_API}/v1/catalog/${encodeURIComponent(storefront)}/albums/${encodeURIComponent(applemusic_id)}?extend=editorialVideo&platform=web`;
	for (let attempt = 0; ; attempt++) {
		const bearer = await bearer_token();
		const res = await get_text(url, { authorization: `Bearer ${bearer}`, origin: WEB_PLAYER, accept: 'application/json' });
		// A rotated token: fetch the new one once.
		if (res.status === 401 && attempt === 0) {
			token = null;
			continue;
		}
		if (res.status === 404) return { kind: 'missing' };
		if (!res.ok) throw new AppleError(`the catalog API answered ${res.status}`);
		return parse_album(JSON.parse(res.body_text));
	}
}

export interface Variant { url: string; width: number; height: number; bandwidth: number; codecs: string }

const attr = (line: string, name: string) => new RegExp(`(?:^|[:,])${name}=("[^"]*"|[^,]*)`, 'u').exec(line)?.[1]?.replace(/^"|"$/gu, '');

/** The video renditions a master playlist lists. */
export function parse_master(text: string, base_url: string): Variant[] {
	const lines = text.split(/\r?\n/u);
	const out: Variant[] = [];
	for (let i = 0; i < lines.length; i++) {
		if (!lines[i].startsWith('#EXT-X-STREAM-INF:')) continue;
		const uri = lines.slice(i + 1).find(l => l.trim() && !l.startsWith('#'));
		const res = /^(\d+)x(\d+)$/u.exec(attr(lines[i], 'RESOLUTION') ?? '');
		if (!uri || !res) continue;
		out.push({
			url: new URL(uri.trim(), base_url).toString(),
			width: Number(res[1]),
			height: Number(res[2]),
			bandwidth: Number(attr(lines[i], 'AVERAGE-BANDWIDTH') ?? attr(lines[i], 'BANDWIDTH') ?? 0),
			codecs: attr(lines[i], 'CODECS') ?? ''
		});
	}
	return out;
}

/**
 * The H.264 rendition to keep: the largest whose longer side is at most `max_px`, the leanest of those sizes (Apple
 * lists several bitrates per size); the smallest one when none fits. HEVC isn't played everywhere, so it's skipped.
 */
export function pick_variant(variants: readonly Variant[], max_px: number): Variant | null {
	const h264 = variants.filter(v => v.codecs.startsWith('avc1'));
	const fits = h264.filter(v => Math.max(v.width, v.height) <= max_px);
	const pool = fits.length > 0 ? fits : h264.sort((a, b) => a.width * a.height - b.width * b.height).slice(0, 1);
	return [...pool].sort((a, b) => b.width * b.height - a.width * a.height || a.bandwidth - b.bandwidth)[0] ?? null;
}

/**
 * The single file a rendition's playlist addresses by byte ranges (init section and every segment) and how many bytes
 * of it they cover. Renditions split over several files aren't supported.
 */
export function parse_media_playlist(text: string, base_url: string): { url: string; bytes: number } {
	const files = new Set<string>();
	let end = 0;
	let next_offset = 0;
	let pending_range: string | null = null;
	for (const raw of text.split(/\r?\n/u)) {
		const line = raw.trim();
		if (line.startsWith('#EXT-X-MAP:')) {
			const uri = attr(line, 'URI');
			if (!uri) continue;
			files.add(new URL(uri, base_url).toString());
			const range = attr(line, 'BYTERANGE');
			if (range) end = Math.max(end, range_end(range, 0));
		} else if (line.startsWith('#EXT-X-BYTERANGE:')) {
			pending_range = line.slice('#EXT-X-BYTERANGE:'.length);
		} else if (line && !line.startsWith('#')) {
			files.add(new URL(line, base_url).toString());
			if (pending_range === null) throw new AppleError('rendition segments are separate files');
			const segment_end = range_end(pending_range, next_offset);
			end = Math.max(end, segment_end);
			next_offset = segment_end;
			pending_range = null;
		}
	}
	if (files.size !== 1 || end === 0) throw new AppleError(`expected one byte-ranged file, found ${files.size}`);
	return { url: [...files][0], bytes: end };
}

/** `<length>[@<offset>]`: the end offset (exclusive); without an offset the range follows the previous one. */
function range_end(range: string, previous_end: number): number {
	const m = /^(\d+)(?:@(\d+))?$/u.exec(range.trim());
	if (!m) throw new AppleError(`bad byte range ${range}`);
	return (m[2] === undefined ? previous_end : Number(m[2])) + Number(m[1]);
}

/** Downloads one cover's rendition (master playlist, rendition playlist, file) to `dest`, an MP4. */
export async function download_cover(master_url: string, dest: string): Promise<Variant> {
	const master = await get_text(master_url);
	if (!master.ok) throw new AppleError(`the cover's playlist answered ${master.status}`);
	const variant = pick_variant(parse_master(master.body_text, master_url), config.ANIMATED_ARTWORK_MAX_PX);
	if (!variant) throw new AppleError('the cover has no H.264 rendition');
	const playlist = await get_text(variant.url);
	if (!playlist.ok) throw new AppleError(`the rendition's playlist answered ${playlist.status}`);
	const file = parse_media_playlist(playlist.body_text, variant.url);
	if (file.bytes > MAX_VIDEO_BYTES) throw new AppleError(`the rendition is ${file.bytes} bytes`);

	await gated(async () => {
		const res = await fetch(file.url, { headers: { 'user-agent': UA, 'range': `bytes=0-${file.bytes - 1}` }, signal: AbortSignal.timeout(5 * TIMEOUT_MS) });
		check(res, file.url);
		if (!res.ok || !res.body) throw new AppleError(`the cover's file answered ${res.status}`);
		let received = 0;
		const cap = new Transform({
			transform(chunk: Buffer, _enc, done) {
				received += chunk.length;
				done(received > MAX_VIDEO_BYTES ? new AppleError('the cover\'s file is too big') : null, chunk);
			}
		});
		await pipeline(Readable.fromWeb(res.body as WebReadableStream<Uint8Array>), cap, createWriteStream(dest));
	});
	return variant;
}

/** iTunes records a collection's country as ISO 3166 alpha-3; storefronts are alpha-2. The larger Apple Music markets. */
const STOREFRONTS: Record<string, string> = {
	USA: 'us', GBR: 'gb', CAN: 'ca', AUS: 'au', NZL: 'nz', IRL: 'ie', DEU: 'de', AUT: 'at', CHE: 'ch', FRA: 'fr', BEL: 'be',
	NLD: 'nl', LUX: 'lu', ITA: 'it', ESP: 'es', PRT: 'pt', SWE: 'se', NOR: 'no', DNK: 'dk', FIN: 'fi', ISL: 'is', POL: 'pl',
	CZE: 'cz', HUN: 'hu', GRC: 'gr', TUR: 'tr', RUS: 'ru', UKR: 'ua', ISR: 'il', ARE: 'ae', SAU: 'sa', EGY: 'eg', ZAF: 'za',
	NGA: 'ng', IND: 'in', JPN: 'jp', KOR: 'kr', CHN: 'cn', TWN: 'tw', HKG: 'hk', SGP: 'sg', MYS: 'my', THA: 'th', IDN: 'id',
	PHL: 'ph', VNM: 'vn', MEX: 'mx', BRA: 'br', ARG: 'ar', CHL: 'cl', COL: 'co', PER: 'pe'
};

/** The storefronts to try for an album: `us`, then the one its iTunes country names, if different. */
export function storefronts_for(country: string | null): string[] {
	const code = country?.length === 2 ? country.toLowerCase() : STOREFRONTS[country?.toUpperCase() ?? ''];
	return code && code !== 'us' ? ['us', code] : ['us'];
}

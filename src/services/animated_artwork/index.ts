/**
 * Re-hosts Apple Music's animated album covers (apple.ts), slowly, in the background: albums with an Apple Music id
 * and at least one played track, the ones in the most users' libraries first, one request to Apple at a time with ANIMATED_ARTWORK_REQUEST_INTERVAL_MS
 * between them. Each album is rechecked every ANIMATED_ARTWORK_RECHECK_FOUND_DAYS (with a cover; nothing is
 * downloaded again unless Apple's video changed) or ANIMATED_ARTWORK_RECHECK_NONE_DAYS (without). Failures are
 * retried with backoff and never drop a cover already stored. Album views carry the result as `animated_artwork`.
 */
import { randomUUID } from 'node:crypto';
import { mkdir, rename, rm } from 'node:fs/promises';
import path from 'node:path';
import { Router } from 'express';
import { config } from '../../config';
import { db } from '../../db';
import { free_bytes } from '../../core/disk';
import { HttpError } from '../../core/http';
import { job } from '../../core/jobs';
import { logger } from '../../core/log';
import { send_image_file } from '../playlists';
import { remux_video } from '../media/transcode';
import { AppleThrottledError, download_cover, lookup_album, storefronts_for } from './apple';
import type { CoverVideo, Lookup } from './apple';
import { ANIMATED_ARTWORK_SUBDIR, animated_artwork_path, due_albums, existing_row, is_stored_file, remove_animated_artwork_files, save_result } from './store';
import type { DueAlbum } from './store';

export { animated_artwork_counts, animated_artwork_of } from './store';
export type { AnimatedArtwork } from './store';

const log = logger('animated_artwork');

const DAY_MS = 86_400_000;
/** How long Apple's 429/403 pauses the job. */
const THROTTLE_PAUSE_MS = 3_600_000;
/** First retry after a failure; doubles per failure in a row, up to the "none" recheck interval. */
const RETRY_BASE_MS = 6 * 3_600_000;
/** Downloads stop while less than this is free (uploads stop at DISK_MIN_FREE_GB). */
const tracker = job('animated_artwork');

const MIN_FREE_BYTES = () => (config.DISK_WARN_FREE_GB * 1024 ** 3);

type Shape = 'square' | 'tall';
interface StoredShape { id: string; width: number | null; height: number | null; source: string }

/** Downloads one shape and moves it into place as `MEDIA_DIR/animated_artwork/<uuid>.mp4`; returns its id and size. */
async function store_cover(video: CoverVideo): Promise<StoredShape> {
	const incoming = path.join(config.MEDIA_DIR, '.incoming');
	const dir = path.join(config.MEDIA_DIR, ANIMATED_ARTWORK_SUBDIR);
	await mkdir(incoming, { recursive: true });
	await mkdir(dir, { recursive: true });
	const id = `${randomUUID()}.mp4`;
	const fragmented = path.join(incoming, `${id}.hls.part`);
	const remuxed = path.join(incoming, `${id}.part`);
	try {
		const variant = await download_cover(video.master_url, fragmented);
		await remux_video(fragmented, remuxed);
		await rename(remuxed, path.join(dir, id));
		return { id, width: variant.width, height: variant.height, source: video.master_url };
	} finally {
		await rm(fragmented, { force: true });
		await rm(remuxed, { force: true });
	}
}

/** The shape as stored before when Apple still serves the same video, else a fresh download (null without a video). */
async function shape_for(video: CoverVideo | null, old: StoredShape | null, created: string[]): Promise<StoredShape | null> {
	if (!video) return null;
	if (old?.source === video.master_url) return old;
	const stored = await store_cover(video);
	created.push(stored.id);
	return stored;
}

/** A row's columns without any cover. */
const NOTHING = {
	square_id: null, square_width: null, square_height: null, square_source: null,
	tall_id: null, tall_width: null, tall_height: null, tall_source: null, bg_color: null
};

function without_keys(row: NonNullable<Awaited<ReturnType<typeof existing_row>>>) {
	const { album_id: _album_id, created_at: _created_at, modified_at: _modified_at, ...values } = row;
	return values;
}

/** Looks one album up and stores the outcome. Throws only AppleThrottledError. */
export async function process_album(album: DueAlbum, now = new Date()): Promise<Lookup['kind'] | 'failed'> {
	const old = await existing_row(db, album.album_id);
	const old_shape = (shape: Shape): StoredShape | null => {
		const id = old?.status === 'found' ? old[`${shape}_id`] : null;
		const source = old?.[`${shape}_source`];
		return id && source && old.applemusic_id === album.applemusic_id ? { id, width: old[`${shape}_width`], height: old[`${shape}_height`], source } : null;
	};
	const created: string[] = [];
	try {
		let lookup: Lookup = { kind: 'missing' };
		for (const storefront of storefronts_for(album.country)) {
			lookup = await lookup_album(storefront, album.applemusic_id);
			if (lookup.kind !== 'missing') break;
		}
		if (lookup.kind !== 'found') {
			const orphans = await save_result(db, album.album_id, {
				...NOTHING, applemusic_id: album.applemusic_id, status: 'none', attempts: 0, error: null,
				checked_at: now, next_check_at: new Date(now.getTime() + config.ANIMATED_ARTWORK_RECHECK_NONE_DAYS * DAY_MS)
			});
			await remove_animated_artwork_files(orphans);
			return lookup.kind;
		}
		if (await free_bytes() < MIN_FREE_BYTES()) throw new Error('disk space is low');
		const square = await shape_for(lookup.square, old_shape('square'), created);
		const tall = await shape_for(lookup.tall, old_shape('tall'), created);
		const orphans = await save_result(db, album.album_id, {
			applemusic_id: album.applemusic_id, status: 'found',
			square_id: square?.id ?? null, square_width: square?.width ?? null, square_height: square?.height ?? null, square_source: square?.source ?? null,
			tall_id: tall?.id ?? null, tall_width: tall?.width ?? null, tall_height: tall?.height ?? null, tall_source: tall?.source ?? null,
			bg_color: lookup.square?.bg_color ?? lookup.tall?.bg_color ?? null, attempts: 0, error: null,
			checked_at: now, next_check_at: new Date(now.getTime() + config.ANIMATED_ARTWORK_RECHECK_FOUND_DAYS * DAY_MS)
		});
		await remove_animated_artwork_files(orphans);
		return 'found';
	} catch (err) {
		await remove_animated_artwork_files(created);
		if (err instanceof AppleThrottledError) throw err;
		const message = err instanceof Error ? err.message : String(err);
		tracker.fail(album.album_id, message);
		const attempts = (old?.attempts ?? 0) + 1;
		const retry_ms = Math.min(RETRY_BASE_MS * 2 ** (attempts - 1), config.ANIMATED_ARTWORK_RECHECK_NONE_DAYS * DAY_MS);
		log.warn(`animated artwork of album ${album.album_id} failed`, { applemusic_id: album.applemusic_id, attempts, error: message });
		const retry = { attempts, error: message.slice(0, 500), checked_at: now, next_check_at: new Date(now.getTime() + retry_ms) };
		// The last good result (a stored cover above all) stays as it is; only the retry is scheduled.
		const orphans = old?.applemusic_id === album.applemusic_id && old.status !== 'failed'
			? await save_result(db, album.album_id, { ...without_keys(old), ...retry })
			: await save_result(db, album.album_id, { ...NOTHING, applemusic_id: album.applemusic_id, status: 'failed', ...retry });
		await remove_animated_artwork_files(orphans);
		return 'failed';
	}
}

let running = false;
let loop: Promise<void> | null = null;
let wake: (() => void) | null = null;

function idle(ms: number) {
	return new Promise<void>((resolve) => {
		const timer = setTimeout(() => { wake = null; resolve(); }, ms);
		wake = () => { clearTimeout(timer); wake = null; resolve(); };
	});
}

/** One batch of due albums; returns how many were looked up. */
export async function run_batch(now = new Date()): Promise<number> {
	// Paused before the batch is picked: settings changed meanwhile apply to it.
	await tracker.gate();
	const albums = await due_albums(db, tracker.setting('batch', config.ANIMATED_ARTWORK_BATCH), now);
	const counts: Partial<Record<string, number>> = {};
	let done = 0;
	for (const [i, album] of albums.entries()) {
		await tracker.gate();
		if (!running) break;
		tracker.set_queue(albums.length - i);
		tracker.begin(`album ${album.album_id}`);
		const kind = await process_album(album);
		if (kind !== 'failed') tracker.succeed();
		counts[kind] = (counts[kind] ?? 0) + 1;
		done++;
	}
	if (done > 0) log.info(`looked up ${done} album(s)`, counts);
	return done;
}

/** Starts the background loop; ANIMATED_ARTWORK_BATCH=0 keeps it off. */
export async function start(): Promise<void> {
	if (running || config.ANIMATED_ARTWORK_BATCH <= 0) return;
	running = true;
	await tracker.started();
	tracker.on_run_now(() => wake?.());
	loop = (async () => {
		while (running) {
			let pause_ms = 0;
			try {
				if (await run_batch() === 0) {
					pause_ms = tracker.setting('idle_min', config.ANIMATED_ARTWORK_IDLE_MIN) * 60_000;
					tracker.set_queue(0);
					tracker.waiting(new Date(Date.now() + pause_ms));
				}
			} catch (err) {
				pause_ms = err instanceof AppleThrottledError ? THROTTLE_PAUSE_MS : 5 * 60_000;
				if (err instanceof AppleThrottledError) log.warn(`${err.message}; pausing for an hour`);
				else log.error('animated artwork batch failed', err);
				tracker.error(err, new Date(Date.now() + pause_ms));
			}
			if (running && pause_ms > 0) await idle(pause_ms);
		}
		await tracker.stopped();
	})();
}

export async function stop(): Promise<void> {
	running = false;
	tracker.halt();
	wake?.();
	await loop;
	loop = null;
}

/** Mounted before `require_auth`: `GET /animated_artwork/:file_id`, an MP4 (H.264, no audio) of a stored cover. */
export const animated_artwork_router = Router();

animated_artwork_router.get('/animated_artwork/:file_id', async (req, res) => {
	const file_id = req.params.file_id;
	const file = animated_artwork_path(file_id);
	if (file === null) throw new HttpError(400, 'invalid file id');
	if (!(await is_stored_file(db, file_id))) throw new HttpError(404, 'animated artwork not found');
	await send_image_file(req, res, { id: file_id, file, subdir: ANIMATED_ARTWORK_SUBDIR, type: 'video/mp4' });
});

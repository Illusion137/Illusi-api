/**
 * A track's own animated artwork, uploaded from the dashboard (track_animated_artwork_table). It shares the album
 * covers' folder and public route; track views carry it as `animated_artwork`, and clients prefer it over the album's.
 */
import { randomUUID } from 'node:crypto';
import { mkdir, rename, rm } from 'node:fs/promises';
import path from 'node:path';
import { eq, inArray } from 'drizzle-orm';
import { config } from '../../config';
import { db } from '../../db';
import type { Executor } from '../../db';
import { track_animated_artwork_table, tracks_table } from '../../db/schema';
import { write_audit } from '../../core/audit';
import { HttpError } from '../../core/http';
import { encode_artwork_video } from '../media/transcode';
import { ANIMATED_ARTWORK_SUBDIR, remove_animated_artwork_files } from './store';

export interface TrackAnimatedArtwork {
	/** `GET /animated_artwork/:file_id` serves it. */
	file_id: string;
	width: number | null;
	height: number | null;
	duration_ms: number;
}

/** The uploaded covers of the tracks that have one. */
export async function track_animated_artwork_of(ex: Executor, track_ids: readonly string[]): Promise<Map<string, TrackAnimatedArtwork>> {
	const out = new Map<string, TrackAnimatedArtwork>();
	if (track_ids.length === 0) return out;
	const rows = await ex.select().from(track_animated_artwork_table).where(inArray(track_animated_artwork_table.track_id, [...new Set(track_ids)]));
	for (const r of rows) out.set(r.track_id, { file_id: r.file_id, width: r.width, height: r.height, duration_ms: r.duration_ms });
	return out;
}

/**
 * Encodes an accepted upload into `MEDIA_DIR/animated_artwork/<uuid>.mp4` and makes it the track's animated artwork,
 * replacing (and removing) any earlier one. The track's `modified_at` is bumped so clients pull it again.
 */
export async function set_track_animated_artwork(admin_id: string, track_id: string, temp_path: string): Promise<TrackAnimatedArtwork> {
	const incoming = path.join(config.MEDIA_DIR, '.incoming');
	const dir = path.join(config.MEDIA_DIR, ANIMATED_ARTWORK_SUBDIR);
	await mkdir(incoming, { recursive: true });
	await mkdir(dir, { recursive: true });
	const file_id = `${randomUUID()}.mp4`;
	const part = path.join(incoming, `${file_id}.part`);
	let stored = false;
	try {
		const info = await encode_artwork_video(temp_path, part, config.ANIMATED_ARTWORK_MAX_PX);
		await rename(part, path.join(dir, file_id));
		stored = true;
		const art: TrackAnimatedArtwork = { file_id, width: info.width, height: info.height, duration_ms: info.duration_ms };
		const old = await db.transaction(async (tx) => {
			const [track] = await tx.select({ id: tracks_table.id }).from(tracks_table).where(eq(tracks_table.id, track_id)).for('update');
			if (!track) throw new HttpError(404, 'track not found');
			const [prev] = await tx.select().from(track_animated_artwork_table).where(eq(track_animated_artwork_table.track_id, track_id));
			await tx.insert(track_animated_artwork_table).values({ track_id, ...art, uploaded_by: admin_id })
				.onConflictDoUpdate({ target: track_animated_artwork_table.track_id, set: { ...art, uploaded_by: admin_id, created_at: new Date() } });
			await tx.update(tracks_table).set({ modified_at: new Date() }).where(eq(tracks_table.id, track_id));
			await write_audit(tx, {
				action: 'admin_animated_artwork_upload', actor: 'admin', actor_user_id: admin_id, entity_table: 'tracks_table', entity_id: track_id,
				details: { ...art, replaced: prev?.file_id ?? null }
			});
			return prev?.file_id ?? null;
		});
		await remove_animated_artwork_files([old]);
		return art;
	} catch (err) {
		if (stored) await remove_animated_artwork_files([file_id]);
		throw err;
	} finally {
		await rm(part, { force: true });
	}
}

/** Removes the track's uploaded animated artwork (and its file); the album's cover shows again. */
export async function clear_track_animated_artwork(admin_id: string, track_id: string): Promise<{ removed: boolean }> {
	const old = await db.transaction(async (tx) => {
		const [prev] = await tx.delete(track_animated_artwork_table).where(eq(track_animated_artwork_table.track_id, track_id)).returning();
		if (!prev) return null;
		await tx.update(tracks_table).set({ modified_at: new Date() }).where(eq(tracks_table.id, track_id));
		await write_audit(tx, {
			action: 'admin_animated_artwork_remove', actor: 'admin', actor_user_id: admin_id, entity_table: 'tracks_table', entity_id: track_id,
			details: { file_id: prev.file_id, duration_ms: prev.duration_ms }
		});
		return prev.file_id;
	});
	await remove_animated_artwork_files([old]);
	return { removed: old !== null };
}

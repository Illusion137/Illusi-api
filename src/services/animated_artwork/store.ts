import { rm } from 'node:fs/promises';
import path from 'node:path';
import { eq, inArray, sql } from 'drizzle-orm';
import { config } from '../../config';
import type { Executor } from '../../db';
import { album_animated_artwork_table, track_animated_artwork_table } from '../../db/schema';
import { delete_remote_media } from '../media/remote';
import { logger } from '../../core/log';

const log = logger('animated_artwork');

/** Folder under MEDIA_DIR (and in the media bucket). */
export const ANIMATED_ARTWORK_SUBDIR = 'animated_artwork';
const FILE_ID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.mp4$/u;

export function animated_artwork_path(file_id: string): string | null {
	return FILE_ID_RE.test(file_id) ? path.join(config.MEDIA_DIR, ANIMATED_ARTWORK_SUBDIR, file_id) : null;
}

/** Deletes files no row points at any more, here and in the media bucket; a missing file is fine. */
export async function remove_animated_artwork_files(file_ids: readonly (string | null)[]) {
	const removed: string[] = [];
	for (const id of file_ids) {
		const file = id ? animated_artwork_path(id) : null;
		if (!file) continue;
		await rm(file, { force: true }).catch((err: unknown) => log.warn('could not remove animated artwork file', { file_id: id, err }));
		removed.push(`${ANIMATED_ARTWORK_SUBDIR}/${id}`);
	}
	await delete_remote_media(removed);
}

export interface DueAlbum { album_id: string; applemusic_id: string; country: string | null }

/**
 * Albums with an Apple Music id and at least one played track that were never looked up, are due again, or whose id
 * changed since: the ones in the most users' libraries first, then the most played, then the longest unchecked.
 * Nobody has played anything on the rest, so their covers aren't worth asking Apple for.
 */
export async function due_albums(ex: Executor, limit: number, now = new Date()): Promise<DueAlbum[]> {
	return ex.execute<DueAlbum>(sql`
		select a.id as album_id, s.applemusic_id, c.country
		from albums_table a
		join service_ids_table s on s.illusi_id = a.id
		left join itunes_collections_table c on c.id = (case when s.applemusic_id ~ '^[0-9]{1,18}$' then s.applemusic_id::bigint end)
		left join album_animated_artwork_table w on w.album_id = a.id
		join lateral (
			select coalesce(sum(p.plays), 0) as plays from tracks_table t
			join track_play_counts_table p on p.track_id = t.id
			where t.album_id = a.id
		) played on played.plays > 0
		left join lateral (
			select count(distinct u.user_id) as users from tracks_table t
			join user_tracks_table u on u.track_id = t.id and not u.deleted
			where t.album_id = a.id
		) d on true
		where s.applemusic_id ~ '^[0-9]{1,18}$'
			and (w.album_id is null or w.next_check_at <= ${now} or w.applemusic_id <> s.applemusic_id)
		order by d.users desc, played.plays desc, w.checked_at asc nulls first, a.id
		limit ${limit}
	`, 'objects');
}

export async function existing_row(ex: Executor, album_id: string) {
	const [row] = await ex.select().from(album_animated_artwork_table).where(eq(album_animated_artwork_table.album_id, album_id));
	return row ?? null;
}

type Values = Omit<typeof album_animated_artwork_table.$inferInsert, 'album_id' | 'created_at' | 'modified_at'>;

/** Writes the album's result; returns the file ids the row no longer points at. Skips albums deleted meanwhile. */
export async function save_result(ex: Executor, album_id: string, values: Values): Promise<string[]> {
	return ex.transaction(async (tx) => {
		const [album] = await tx.execute<{ id: string }>(sql`select id from albums_table where id = ${album_id} for share`, 'objects');
		if (!album) return [values.square_id ?? null, values.tall_id ?? null].filter((id): id is string => !!id);
		const [old] = await tx.select({ square_id: album_animated_artwork_table.square_id, tall_id: album_animated_artwork_table.tall_id })
			.from(album_animated_artwork_table).where(eq(album_animated_artwork_table.album_id, album_id)).for('update');
		await tx.insert(album_animated_artwork_table).values({ album_id, ...values })
			.onConflictDoUpdate({ target: album_animated_artwork_table.album_id, set: values });
		const kept = new Set([values.square_id, values.tall_id]);
		return [old?.square_id ?? null, old?.tall_id ?? null].filter((id): id is string => !!id && !kept.has(id));
	});
}

export interface AnimatedArtwork {
	/** `GET /animated_artwork/:file_id` serves each; null when Apple has no such shape for the album. */
	square: { file_id: string; width: number | null; height: number | null } | null;
	tall: { file_id: string; width: number | null; height: number | null } | null;
	bg_color: string | null;
}

/** The stored covers of the albums that have one. */
export async function animated_artwork_of(ex: Executor, album_ids: readonly string[]): Promise<Map<string, AnimatedArtwork>> {
	const out = new Map<string, AnimatedArtwork>();
	if (album_ids.length === 0) return out;
	const rows = await ex.select().from(album_animated_artwork_table)
		.where(inArray(album_animated_artwork_table.album_id, [...new Set(album_ids)]));
	for (const r of rows) {
		if (r.status !== 'found' || (!r.square_id && !r.tall_id)) continue;
		out.set(r.album_id, {
			square: r.square_id ? { file_id: r.square_id, width: r.square_width, height: r.square_height } : null,
			tall: r.tall_id ? { file_id: r.tall_id, width: r.tall_width, height: r.tall_height } : null,
			bg_color: r.bg_color
		});
	}
	return out;
}

/** For the admin status page. */
export async function animated_artwork_counts(ex: Executor) {
	const rows = await ex.select({ status: album_animated_artwork_table.status, n: sql<number>`count(*)::int` })
		.from(album_animated_artwork_table).groupBy(album_animated_artwork_table.status);
	return Object.fromEntries(rows.map(r => [r.status, r.n])) as Partial<Record<typeof rows[number]['status'], number>>;
}

/** Is `file_id` one of a stored cover's files, an album's or a track's own? */
export async function is_stored_file(ex: Executor, file_id: string): Promise<boolean> {
	const [row] = await ex.select({ album_id: album_animated_artwork_table.album_id }).from(album_animated_artwork_table)
		.where(sql`${album_animated_artwork_table.square_id} = ${file_id} or ${album_animated_artwork_table.tall_id} = ${file_id}`).limit(1);
	if (row) return true;
	const [track] = await ex.select({ track_id: track_animated_artwork_table.track_id }).from(track_animated_artwork_table)
		.where(eq(track_animated_artwork_table.file_id, file_id)).limit(1);
	return track !== undefined;
}

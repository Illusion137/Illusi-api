/**
 * Albums an admin makes from the dashboard's artist page: a plain catalog album (service ids row, album, artist
 * links, track listings) marked in custom_albums_table, so it shows on the artist's page in every client like any
 * other. Its cover is an uploaded image listed among the album's thumbnails.
 */
import { randomUUID } from 'node:crypto';
import { and, asc, eq, inArray, isNull } from 'drizzle-orm';
import { z } from 'zod';
import { config } from '../../config';
import { db } from '../../db';
import type { Tx } from '../../db';
import {
	album_tracks_table, album_type, albums_table, artist_albums_table, artists_table, custom_albums_table, service_ids_table, thumbnails_table,
	tracks_artists_table, tracks_table
} from '../../db/schema';
import { write_audit } from '../../core/audit';
import { PendingEvents } from '../../core/events';
import { HttpError } from '../../core/http';
import { resolve_redirect, resolve_redirects } from '../../core/redirects';
import { upsert_thumbnails } from '../../core/thumbnails';
import { video_info } from '../media/transcode';
import { artwork_path, is_valid_artwork_id, remove_artwork_files, store_artwork_file } from '../playlists/artwork';

/** Public URL of a custom album's cover, as stored in its thumbnails. */
export function album_artwork_url(artwork_id: string): string {
	return `${config.PUBLIC_API_URL.replace(/\/$/u, '')}/api/v1/album_artwork/${encodeURIComponent(artwork_id)}`;
}

/** Is `artwork_id` a custom album's cover? (The public route serves nothing else.) */
export async function is_album_artwork(artwork_id: string): Promise<boolean> {
	if (!is_valid_artwork_id(artwork_id)) return false;
	const [row] = await db.select({ album_id: custom_albums_table.album_id }).from(custom_albums_table).where(eq(custom_albums_table.artwork_id, artwork_id)).limit(1);
	return row !== undefined;
}

export const create_album_schema = z.object({
	name: z.string().trim().min(1).max(256),
	album_type: z.enum(album_type.enumValues),
	/** The first is the album's artist; the rest are linked too. */
	artist_ids: z.array(z.uuid()).min(1).max(20),
	release_date: z.iso.date().nullable().default(null),
	explicit: z.boolean().nullable().default(null),
	/** In track order. */
	track_ids: z.array(z.uuid()).max(500).default([]),
	/** Make it every listed track's primary album; otherwise only tracks without one get it. */
	set_primary: z.boolean().default(false)
});

export async function create_custom_album(admin_id: string, body: z.infer<typeof create_album_schema>): Promise<{ album_id: string }> {
	const events = new PendingEvents();
	const album_id = await db.transaction(async (tx) => {
		const resolved = await resolve_redirects(tx, [...body.artist_ids, ...body.track_ids]);
		const artist_ids = [...new Set(body.artist_ids.map(id => resolved.get(id)!))];
		const track_ids = [...new Set(body.track_ids.map(id => resolved.get(id)!))];
		const artists = await tx.select({ id: artists_table.id }).from(artists_table).where(inArray(artists_table.id, artist_ids));
		const missing_artists = artist_ids.filter(id => !artists.some(a => a.id === id));
		if (missing_artists.length > 0) throw new HttpError(404, 'artist not found', { ids: missing_artists });
		const tracks = track_ids.length === 0 ? [] : await tx.select({ id: tracks_table.id }).from(tracks_table).where(inArray(tracks_table.id, track_ids));
		const missing_tracks = track_ids.filter(id => !tracks.some(t => t.id === id));
		if (missing_tracks.length > 0) throw new HttpError(404, 'track not found', { ids: missing_tracks });

		const id = randomUUID();
		const explicit = body.explicit ?? (track_ids.length === 0 ? null : await any_explicit(tx, track_ids));
		await tx.insert(service_ids_table).values({ illusi_id: id });
		await tx.insert(albums_table).values({
			id, name: body.name, artist_id: artist_ids[0], album_type: body.album_type, explicit,
			release_date: body.release_date ? new Date(`${body.release_date}T00:00:00Z`) : null,
			track_count: track_ids.length === 0 ? null : track_ids.length
		});
		await tx.insert(artist_albums_table).values(artist_ids.map(artist_id => ({ artist_id, album_id: id, position: null }))).onConflictDoNothing();
		if (track_ids.length > 0) {
			await tx.insert(album_tracks_table).values(track_ids.map((track_id, i) => ({ album_id: id, track_id, track_number: i + 1 })));
			await tx.update(tracks_table).set({ album_id: id, modified_at: new Date() })
				.where(and(inArray(tracks_table.id, track_ids), body.set_primary ? undefined : isNull(tracks_table.album_id)));
		}
		await tx.insert(custom_albums_table).values({ album_id: id, created_by: admin_id });
		await write_audit(tx, {
			action: 'admin_album_create', actor: 'admin', actor_user_id: admin_id, entity_table: 'albums_table', entity_id: id,
			details: { name: body.name, album_type: body.album_type, artist_ids, track_ids, set_primary: body.set_primary }
		});
		events.push('entity_created', { illusi_id: id, entity_type: 'album', imported: false });
		return id;
	});
	events.flush();
	return { album_id };
}

async function any_explicit(tx: Tx, track_ids: string[]): Promise<boolean | null> {
	const rows = await tx.select({ explicit: tracks_table.explicit }).from(tracks_table).where(inArray(tracks_table.id, track_ids));
	if (rows.some(r => r.explicit === true)) return true;
	return rows.every(r => r.explicit === false) ? false : null;
}

/**
 * Normalizes an uploaded image into the custom album's cover, replacing (and removing) the previous one, and lists
 * it as the album's thumbnail. Only albums made here take one.
 */
export async function set_custom_album_artwork(admin_id: string, raw_id: string, temp_path: string) {
	const album_id = await resolve_redirect(db, raw_id);
	const [custom] = await db.select().from(custom_albums_table).where(eq(custom_albums_table.album_id, album_id));
	if (!custom) throw new HttpError(409, 'only albums made in the dashboard take an uploaded cover', { code: 'NOT_CUSTOM' });
	const artwork_id = await store_artwork_file(temp_path);
	try {
		const { width, height } = await video_info(artwork_path(artwork_id)!).catch(() => ({ width: null, height: null }));
		const old = await db.transaction(async (tx) => {
			const [row] = await tx.select().from(custom_albums_table).where(eq(custom_albums_table.album_id, album_id)).for('update');
			if (!row) throw new HttpError(404, 'album not found');
			await tx.update(custom_albums_table).set({ artwork_id }).where(eq(custom_albums_table.album_id, album_id));
			if (row.artwork_id) await tx.delete(thumbnails_table).where(eq(thumbnails_table.url, album_artwork_url(row.artwork_id)));
			await upsert_thumbnails(tx, album_id, [{ url: album_artwork_url(artwork_id), width, height }]);
			await tx.update(albums_table).set({ modified_at: new Date() }).where(eq(albums_table.id, album_id));
			await write_audit(tx, {
				action: 'admin_album_artwork', actor: 'admin', actor_user_id: admin_id, entity_table: 'albums_table', entity_id: album_id,
				details: { artwork_id, replaced: row.artwork_id }
			});
			return row.artwork_id;
		});
		await remove_artwork_files([old]);
		return { album_id, artwork_id, url: album_artwork_url(artwork_id), width, height };
	} catch (err) {
		await remove_artwork_files([artwork_id]);
		throw err;
	}
}

/** Every track credited to the artist, for picking an album's tracks: title, length and current album. */
export async function artist_track_choices(raw_id: string) {
	const artist_id = await resolve_redirect(db, raw_id);
	const items = await db.select({
		id: tracks_table.id, title: tracks_table.title, duration_ms: tracks_table.duration_ms, explicit: tracks_table.explicit,
		album_id: tracks_table.album_id, album: albums_table.name
	}).from(tracks_artists_table)
		.innerJoin(tracks_table, eq(tracks_table.id, tracks_artists_table.track_id))
		.leftJoin(albums_table, eq(albums_table.id, tracks_table.album_id))
		.where(eq(tracks_artists_table.artist_id, artist_id))
		.orderBy(asc(tracks_table.title), asc(tracks_table.id))
		.limit(1000);
	return { artist_id, items };
}

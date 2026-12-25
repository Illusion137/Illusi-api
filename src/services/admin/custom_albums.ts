/**
 * Albums an admin makes from the dashboard (its Albums tab and artist pages): a plain catalog album (service ids row,
 * album, artist links, track listings) marked in custom_albums_table, so it shows on the artist's page in every client
 * like any other. Its cover is an uploaded image listed among the album's thumbnails, and its tracks can be uploaded
 * audio files: catalog tracks with stored media, credited to the album's artists.
 */
import { randomUUID } from 'node:crypto';
import { rm } from 'node:fs/promises';
import { and, asc, desc, eq, ilike, inArray, isNull, notInArray, sql } from 'drizzle-orm';
import { z } from 'zod';
import { config } from '../../config';
import { db } from '../../db';
import type { Tx } from '../../db';
import {
	album_tracks_table, album_type, albums_table, artist_albums_table, artists_table, custom_albums_table, service_ids_table, thumbnails_table,
	tracks_artists_table, tracks_table
} from '../../db/schema';
import { write_audit } from '../../core/audit';
import type { AuthUser } from '../../core/auth/tokens';
import { PendingEvents } from '../../core/events';
import { HttpError } from '../../core/http';
import { resolve_redirect, resolve_redirects } from '../../core/redirects';
import { upsert_thumbnails } from '../../core/thumbnails';
import { album_views, in_order } from '../catalog/views';
import { store_upload } from '../media/store';
import { audio_tags, M4A_KIND, transcode_to_m4a, video_info } from '../media/transcode';
import type { ReceivedUpload } from '../media/upload';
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
	/** In order: the first is the album's artist, the rest are linked too. `{ name }` makes a new artist. */
	artists: z.array(z.union([z.object({ id: z.uuid() }), z.object({ name: z.string().trim().min(1).max(256) })])).min(1).max(20),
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
		const existing_ids = body.artists.flatMap(a => ('id' in a ? [a.id] : []));
		const resolved = await resolve_redirects(tx, [...existing_ids, ...body.track_ids]);
		const track_ids = [...new Set(body.track_ids.map(id => resolved.get(id)!))];
		const found = existing_ids.length === 0 ? [] : await tx.select({ id: artists_table.id }).from(artists_table).where(inArray(artists_table.id, existing_ids.map(id => resolved.get(id)!)));
		const missing_artists = existing_ids.filter(id => !found.some(a => a.id === resolved.get(id)));
		if (missing_artists.length > 0) throw new HttpError(404, 'artist not found', { ids: missing_artists });
		const artist_ids: string[] = [];
		for (const a of body.artists) {
			if ('id' in a) {
				artist_ids.push(resolved.get(a.id)!);
				continue;
			}
			const artist_id = randomUUID();
			await tx.insert(service_ids_table).values({ illusi_id: artist_id });
			await tx.insert(artists_table).values({ id: artist_id, name: a.name });
			events.push('entity_created', { illusi_id: artist_id, entity_type: 'artist', imported: false });
			artist_ids.push(artist_id);
		}
		const unique_artists = [...new Set(artist_ids)];
		artist_ids.splice(0, artist_ids.length, ...unique_artists);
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
			// Its tracks without artwork of their own show the cover (track_views), so clients holding them pull them again.
			await tx.update(tracks_table).set({ modified_at: new Date() }).where(eq(tracks_table.album_id, album_id));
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

/** The album, when it was made here; 404 or 409 otherwise. */
async function custom_album_row(ex: Tx | typeof db, album_id: string, lock = false) {
	const q = ex.select({ id: albums_table.id, artist_id: albums_table.artist_id, name: albums_table.name, custom: custom_albums_table.album_id })
		.from(albums_table).leftJoin(custom_albums_table, eq(custom_albums_table.album_id, albums_table.id)).where(eq(albums_table.id, album_id));
	const [row] = lock ? await q.for('update', { of: albums_table }) : await q;
	if (!row) throw new HttpError(404, 'album not found');
	if (!row.custom) throw new HttpError(409, 'only albums made in the dashboard can be edited here', { code: 'NOT_CUSTOM' });
	return row;
}

/** The album's artists in order: its own artist first, then the linked ones. */
async function album_artist_ids(ex: Tx, album_id: string, own: string | null): Promise<string[]> {
	const linked = await ex.select({ artist_id: artist_albums_table.artist_id }).from(artist_albums_table)
		.where(eq(artist_albums_table.album_id, album_id)).orderBy(asc(artist_albums_table.created_at), asc(artist_albums_table.artist_id));
	return [...new Set([...(own ? [own] : []), ...linked.map(l => l.artist_id)])];
}

async function sync_track_count(tx: Tx, album_id: string) {
	const [{ n }] = await tx.select({ n: sql<number>`count(*)::int` }).from(album_tracks_table).where(eq(album_tracks_table.album_id, album_id));
	await tx.update(albums_table).set({ track_count: n === 0 ? null : n, modified_at: new Date() }).where(eq(albums_table.id, album_id));
}

/** `title` and `track_number` override the file's tags; without either, the title is the file name. */
export const album_track_fields_schema = z.object({
	title: z.string().trim().min(1).max(256).optional(),
	track_number: z.coerce.number().int().min(1).max(9999).optional(),
	explicit: z.enum(['true', 'false']).transform(v => v === 'true').optional(),
	filename: z.string().max(512).optional()
});

/**
 * An uploaded audio file as a new track on the custom album: a catalog track credited to the album's artists, with
 * the album as its own, at `track_number` (default: after the last), and the file encoded and stored as its media
 * like an app upload. The caller owns `upload.temp_path`.
 */
export async function upload_album_track(admin: AuthUser, raw_id: string, upload: ReceivedUpload, fields: z.infer<typeof album_track_fields_schema>, incoming_dir: string) {
	const album_id = await resolve_redirect(db, raw_id);
	await custom_album_row(db, album_id);
	const tags = await audio_tags(upload.temp_path).catch(() => ({ title: null, duration_ms: null }));
	const from_name = fields.filename?.replace(/\.[a-z0-9]{2,5}$/iu, '').replace(/^\d{1,3}\s*[-._]\s*/u, '').trim().slice(0, 256);
	const title = fields.title ?? tags.title ?? (from_name || 'Untitled');
	const encoded = await transcode_to_m4a(upload.temp_path, incoming_dir, upload.size > config.MEDIA_MAX_BYTES);
	try {
		const events = new PendingEvents();
		const track_id = randomUUID();
		const track_number = await db.transaction(async (tx) => {
			const album = await custom_album_row(tx, album_id, true);
			const artist_ids = await album_artist_ids(tx, album_id, album.artist_id);
			const [{ last }] = await tx.select({ last: sql<number>`coalesce(max(${album_tracks_table.track_number}), 0)::int` }).from(album_tracks_table).where(eq(album_tracks_table.album_id, album_id));
			const number = fields.track_number ?? (last + 1);
			await tx.insert(service_ids_table).values({ illusi_id: track_id });
			await tx.insert(tracks_table).values({ id: track_id, title, album_id, duration_ms: tags.duration_ms, explicit: fields.explicit ?? null, imported: false });
			if (artist_ids.length > 0) await tx.insert(tracks_artists_table).values(artist_ids.map(artist_id => ({ artist_id, track_id })));
			await tx.insert(album_tracks_table).values({ album_id, track_id, track_number: number });
			await sync_track_count(tx, album_id);
			await write_audit(tx, {
				action: 'admin_album_track_upload', actor: 'admin', actor_user_id: admin.id, entity_table: 'tracks_table', entity_id: track_id,
				details: { album_id, title, track_number: number, duration_ms: tags.duration_ms, bytes: upload.size, source: upload.kind.ext }
			});
			events.push('entity_created', { illusi_id: track_id, entity_type: 'track', imported: false });
			return number;
		});
		events.flush();
		try {
			const { media } = await store_upload({ user: admin, requested_id: track_id, track_id, upload: { ...upload, temp_path: encoded, kind: M4A_KIND }, quality: null, token: null });
			return { album_id, track_id, title, track_number, duration_ms: tags.duration_ms, resource_id: media.resource_id };
		} catch (err) {
			// No media: the track goes again rather than sit on the album silent.
			await db.transaction(async (tx) => {
				await tx.delete(tracks_table).where(eq(tracks_table.id, track_id));
				await tx.delete(service_ids_table).where(eq(service_ids_table.illusi_id, track_id));
				await sync_track_count(tx, album_id);
			});
			throw err;
		}
	} finally {
		await rm(encoded, { force: true });
	}
}

export const tracklist_schema = z.object({
	/** The whole tracklist in order: listed tracks are numbered 1..n, others leave the album. */
	track_ids: z.array(z.uuid()).max(500)
});

/**
 * Sets the custom album's tracklist: numbers the listed tracks in order (adding the ones not on it yet; tracks
 * without an album get this one), and takes the rest off (a track whose own album it was is left without one).
 */
export async function set_album_tracklist(admin_id: string, raw_id: string, body: z.infer<typeof tracklist_schema>) {
	const album_id = await resolve_redirect(db, raw_id);
	return db.transaction(async (tx) => {
		await custom_album_row(tx, album_id, true);
		const resolved = await resolve_redirects(tx, body.track_ids);
		const track_ids = [...new Set(body.track_ids.map(id => resolved.get(id)!))];
		const found = track_ids.length === 0 ? [] : await tx.select({ id: tracks_table.id }).from(tracks_table).where(inArray(tracks_table.id, track_ids));
		const missing = track_ids.filter(id => !found.some(t => t.id === id));
		if (missing.length > 0) throw new HttpError(404, 'track not found', { ids: missing });
		const removed = await tx.delete(album_tracks_table)
			.where(and(eq(album_tracks_table.album_id, album_id), track_ids.length === 0 ? undefined : notInArray(album_tracks_table.track_id, track_ids)))
			.returning({ track_id: album_tracks_table.track_id });
		if (removed.length > 0) {
			await tx.update(tracks_table).set({ album_id: null, modified_at: new Date() })
				.where(and(inArray(tracks_table.id, removed.map(r => r.track_id)), eq(tracks_table.album_id, album_id)));
		}
		for (const [i, track_id] of track_ids.entries()) {
			await tx.insert(album_tracks_table).values({ album_id, track_id, track_number: i + 1 })
				.onConflictDoUpdate({ target: [album_tracks_table.album_id, album_tracks_table.track_id], set: { track_number: i + 1, modified_at: new Date() } });
		}
		if (track_ids.length > 0) {
			await tx.update(tracks_table).set({ album_id, modified_at: new Date() }).where(and(inArray(tracks_table.id, track_ids), isNull(tracks_table.album_id)));
		}
		await sync_track_count(tx, album_id);
		await write_audit(tx, {
			action: 'admin_album_tracklist', actor: 'admin', actor_user_id: admin_id, entity_table: 'albums_table', entity_id: album_id,
			details: { track_ids, removed: removed.map(r => r.track_id) }
		});
		return { album_id, track_ids, removed: removed.map(r => r.track_id) };
	});
}

/** Tracks uploaded to the album from the dashboard that no other album lists: what deleting it `with_tracks` removes. */
export async function uploaded_track_ids(ex: Tx | typeof db, album_id: string): Promise<string[]> {
	const rows = await ex.execute<{ id: string }>(sql`
		select t.id from tracks_table t
		join album_tracks_table at on at.track_id = t.id and at.album_id = ${album_id}
		where not t.imported
			and exists (select 1 from audit_log_table l where l.action = 'admin_album_track_upload' and l.entity_id = t.id::text)
			and not exists (select 1 from album_tracks_table o where o.track_id = t.id and o.album_id <> ${album_id})
	`, 'objects');
	return rows.map(r => r.id);
}

/**
 * Deletes a custom album and its cover. Its tracks stay in the catalog (tracks it was the album of are left without
 * one) unless `with_tracks`, which also deletes the tracks uploaded to it that no other album lists.
 */
export async function delete_custom_album(admin_id: string, raw_id: string, with_tracks: boolean) {
	const album_id = await resolve_redirect(db, raw_id);
	const { artwork_id, deleted_tracks } = await db.transaction(async (tx) => {
		const album = await custom_album_row(tx, album_id, true);
		const [custom] = await tx.select().from(custom_albums_table).where(eq(custom_albums_table.album_id, album_id));
		const uploaded = with_tracks ? await uploaded_track_ids(tx, album_id) : [];
		await tx.delete(thumbnails_table).where(eq(thumbnails_table.id, album_id));
		await tx.delete(albums_table).where(eq(albums_table.id, album_id));
		for (const id of [album_id, ...uploaded]) {
			if (id !== album_id) await tx.delete(tracks_table).where(eq(tracks_table.id, id));
			// Kept when something else still names the id.
			await tx.transaction(async sp => sp.delete(service_ids_table).where(eq(service_ids_table.illusi_id, id))).catch(() => undefined);
		}
		await write_audit(tx, {
			action: 'admin_album_delete', actor: 'admin', actor_user_id: admin_id, entity_table: 'albums_table', entity_id: album_id,
			details: { name: album.name, deleted_tracks: uploaded }
		});
		return { artwork_id: custom?.artwork_id ?? null, deleted_tracks: uploaded };
	});
	await remove_artwork_files([artwork_id]);
	return { album_id, deleted: true, deleted_tracks };
}

export const custom_albums_query_schema = z.object({
	q: z.string().trim().max(200).default(''),
	limit: z.coerce.number().int().min(1).max(200).default(100)
});

const escape_like = (s: string) => s.replace(/[\\%_]/gu, m => `\\${m}`);

/** The albums made here, newest first, as album views with who made them. */
export async function list_custom_albums(query: z.infer<typeof custom_albums_query_schema>) {
	const rows = await db.select({ id: custom_albums_table.album_id, created_at: custom_albums_table.created_at, created_by: custom_albums_table.created_by })
		.from(custom_albums_table).innerJoin(albums_table, eq(albums_table.id, custom_albums_table.album_id))
		.where(query.q ? ilike(albums_table.search_name, `%${escape_like(query.q.toLowerCase())}%`) : undefined)
		.orderBy(desc(custom_albums_table.created_at), asc(custom_albums_table.album_id))
		.limit(query.limit);
	const views = await album_views(db, rows.map(r => r.id));
	const made = new Map(rows.map(r => [r.id, r]));
	return { items: in_order(rows.map(r => r.id), views).map(a => ({ ...a, made_at: made.get(a.id)!.created_at, made_by: made.get(a.id)!.created_by })) };
}

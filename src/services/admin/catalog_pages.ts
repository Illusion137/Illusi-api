import { and, asc, desc, eq, inArray, or, sql } from 'drizzle-orm';
import { db } from '../../db';
import {
	album_animated_artwork_table, album_tracks_table, albums_table, artist_albums_table, artist_release_checks_table, audit_log_table,
	service_ids_table, similar_artists_table, track_lyrics_table, track_play_counts_table, tracks_artists_table, tracks_table, user_tracks_table, users_table
} from '../../db/schema';
import { HttpError } from '../../core/http';
import { resolve_redirect } from '../../core/redirects';
import { album_views, artist_views, in_order, track_views } from '../catalog/views';
import { process_album } from '../animated_artwork';
import { AppleThrottledError } from '../animated_artwork/apple';

// Spelled out: drizzle leaves columns unqualified in single-table selects, where `id` would bind to the subquery's table.
const track_id_ref = sql.raw('"tracks_table"."id"');

/** Per track of a list: what the catalog holds for it beyond the view. */
async function track_facts(ids: readonly string[]) {
	if (ids.length === 0) return new Map<string, { plays: number; listeners: number; lyrics: number }>();
	const facts = await db.select({
		id: tracks_table.id,
		plays: sql<number>`coalesce((select p.plays from ${track_play_counts_table} p where p.track_id = ${track_id_ref}), 0)::int`,
		listeners: sql<number>`(select count(*) from ${user_tracks_table} u where u.track_id = ${track_id_ref} and not u.deleted)::int`,
		lyrics: sql<number>`(select count(*) from ${track_lyrics_table} l where l.track_id = ${track_id_ref})::int`
	}).from(tracks_table).where(inArray(tracks_table.id, [...ids]));
	return new Map(facts.map(f => [f.id, f]));
}

async function recent_audit(entity_ids: readonly string[], limit = 30) {
	return db.select({
		id: audit_log_table.id, action: audit_log_table.action, actor: audit_log_table.actor, actor_user_id: audit_log_table.actor_user_id,
		actor_username: users_table.username, entity_table: audit_log_table.entity_table, entity_id: audit_log_table.entity_id,
		details: audit_log_table.details, created_at: audit_log_table.created_at
	}).from(audit_log_table).leftJoin(users_table, eq(users_table.id, audit_log_table.actor_user_id))
		.where(inArray(audit_log_table.entity_id, [...entity_ids])).orderBy(desc(audit_log_table.id)).limit(limit);
}

/** An album as the dashboard shows it: the view, its tracks with their status, the animated cover's lookup state, history. */
export async function album_page(raw_id: string, admin_id: string) {
	const id = await resolve_redirect(db, raw_id);
	const album = (await album_views(db, [id])).get(id);
	if (!album) throw new HttpError(404, 'album not found');
	const rows = await db.select({ id: tracks_table.id })
		.from(tracks_table)
		.leftJoin(album_tracks_table, and(eq(album_tracks_table.track_id, tracks_table.id), eq(album_tracks_table.album_id, id)))
		.where(or(eq(tracks_table.album_id, id), eq(album_tracks_table.album_id, id)))
		.orderBy(sql`${album_tracks_table.track_number} asc nulls last`, asc(tracks_table.title), asc(tracks_table.id));
	const ids = [...new Set(rows.map(r => r.id))];
	const [views, facts, [animated], audit] = await Promise.all([
		track_views(db, admin_id, ids),
		track_facts(ids),
		db.select().from(album_animated_artwork_table).where(eq(album_animated_artwork_table.album_id, id)),
		recent_audit([id])
	]);
	return {
		album,
		redirected_from: id === raw_id ? null : raw_id,
		tracks: in_order(ids, views).map(t => ({ ...t, user: undefined, ...facts.get(t.id) })),
		animated_artwork_lookup: animated ?? null,
		audit
	};
}

/** Looks the album's animated cover up now (through the same request gate as the background job). */
export async function check_album_animated_artwork(raw_id: string) {
	const id = await resolve_redirect(db, raw_id);
	const [row] = await db.execute<{ applemusic_id: string | null; country: string | null }>(sql`
		select s.applemusic_id, c.country from ${service_ids_table} s
		left join itunes_collections_table c on c.id = (case when s.applemusic_id ~ '^[0-9]{1,18}$' then s.applemusic_id::bigint end)
		where s.illusi_id = ${id}
	`, 'objects');
	if (!row?.applemusic_id || !/^\d{1,18}$/u.test(row.applemusic_id)) throw new HttpError(409, 'the album has no Apple Music id');
	try {
		return { result: await process_album({ album_id: id, applemusic_id: row.applemusic_id, country: row.country }) };
	} catch (err) {
		if (err instanceof AppleThrottledError) throw new HttpError(503, 'Apple is throttling requests; try again later');
		throw err;
	}
}

/** An artist as the dashboard shows it: the view, discography, most played tracks, similar artists, release checks, history. */
export async function artist_page(raw_id: string, admin_id: string) {
	const id = await resolve_redirect(db, raw_id);
	const artist = (await artist_views(db, admin_id, [id])).get(id);
	if (!artist) throw new HttpError(404, 'artist not found');
	const [album_rows, top_rows, similar_rows, checks, audit] = await Promise.all([
		db.selectDistinct({ id: albums_table.id, release_date: albums_table.release_date, own: sql<boolean>`${albums_table.artist_id} = ${id}` })
			.from(albums_table)
			.leftJoin(artist_albums_table, and(eq(artist_albums_table.album_id, albums_table.id), eq(artist_albums_table.artist_id, id)))
			.where(or(eq(albums_table.artist_id, id), eq(artist_albums_table.artist_id, id)))
			.orderBy(sql`${albums_table.release_date} desc nulls last`, albums_table.id)
			.limit(200),
		db.select({ id: tracks_table.id })
			.from(tracks_artists_table)
			.innerJoin(tracks_table, eq(tracks_table.id, tracks_artists_table.track_id))
			.leftJoin(track_play_counts_table, eq(track_play_counts_table.track_id, tracks_table.id))
			.where(eq(tracks_artists_table.artist_id, id))
			.orderBy(sql`coalesce(${track_play_counts_table.plays}, 0) desc`, asc(tracks_table.title))
			.limit(25),
		db.select({ id: similar_artists_table.similar_artist_id }).from(similar_artists_table).where(eq(similar_artists_table.artist_id, id)).limit(40),
		db.select().from(artist_release_checks_table).where(eq(artist_release_checks_table.artist_id, id)),
		recent_audit([id])
	]);
	const album_ids = album_rows.map(r => r.id);
	const top_ids = top_rows.map(r => r.id);
	const similar_ids = similar_rows.map(r => r.id);
	const [albums, tracks, facts, similar] = await Promise.all([
		album_views(db, album_ids),
		track_views(db, admin_id, top_ids),
		track_facts(top_ids),
		artist_views(db, admin_id, similar_ids)
	]);
	const own = new Set(album_rows.filter(r => r.own).map(r => r.id));
	return {
		artist,
		redirected_from: id === raw_id ? null : raw_id,
		albums: in_order(album_ids, albums).map(a => ({ ...a, own: own.has(a.id) })),
		top_tracks: in_order(top_ids, tracks).map(t => ({ ...t, user: undefined, ...facts.get(t.id) })),
		similar: in_order(similar_ids, similar).map(a => ({ id: a.id, name: a.name, thumbnails: a.thumbnails, track_count: a.track_count })),
		release_checks: checks,
		audit
	};
}

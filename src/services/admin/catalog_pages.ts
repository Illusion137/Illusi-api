import { and, asc, desc, eq, inArray, or, sql } from 'drizzle-orm';
import { db } from '../../db';
import {
	album_animated_artwork_table, album_tracks_table, albums_table, custom_albums_table, artist_albums_table, artist_release_checks_table, audit_log_table,
	service_ids_table, similar_artists_table, track_alignment_table, track_lyrics_lookups_table, track_lyrics_table, track_play_counts_table,
	track_sample_lookups_table, track_vocals_table, tracks_artists_table, tracks_table, user_tracks_table, users_table
} from '../../db/schema';
import { HttpError } from '../../core/http';
import { resolve_redirect } from '../../core/redirects';
import { album_views, artist_views, in_order, track_views } from '../catalog/views';
import { process_album } from '../animated_artwork';
import { uploaded_track_ids } from './custom_albums';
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
	const [views, facts, [animated], [custom], audit] = await Promise.all([
		track_views(db, admin_id, ids),
		track_facts(ids),
		db.select().from(album_animated_artwork_table).where(eq(album_animated_artwork_table.album_id, id)),
		db.select().from(custom_albums_table).where(eq(custom_albums_table.album_id, id)),
		recent_audit([id])
	]);
	return {
		album,
		redirected_from: id === raw_id ? null : raw_id,
		tracks: in_order(ids, views).map(t => ({ ...t, user: undefined, ...facts.get(t.id) })),
		animated_artwork_lookup: animated ?? null,
		/** Made in the dashboard: takes an uploaded cover, and its tracks can be uploaded audio (`uploaded_track_ids`) */
		custom: custom ? { ...custom, uploaded_track_ids: await uploaded_track_ids(db, id) } : null,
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

/** At most `n` points of a curve, each the max of the values it covers (peaks survive). */
export function downsample(values: readonly number[] | null, n: number): number[] | null {
	if (!values || values.length === 0) return values ? [] : null;
	if (values.length <= n) return [...values];
	const out: number[] = [];
	const step = values.length / n;
	for (let i = 0; i < n; i++) {
		let max = 0;
		for (let j = Math.floor(i * step); j < Math.min(values.length, Math.floor((i + 1) * step)); j++) max = Math.max(max, values[j]);
		out.push(max);
	}
	return out;
}

const CURVE_POINTS = 600;

/** What the catalog knows about a track beyond its row: the view, analysis, every lyrics version, who plays it. */
export async function track_insight(raw_id: string, admin_id: string) {
	const id = await resolve_redirect(db, raw_id);
	const view = (await track_views(db, admin_id, [id])).get(id);
	if (!view) throw new HttpError(404, 'track not found');
	const [[vocals], [alignment], lyrics, lyrics_lookups, sample_lookups, [usage]] = await Promise.all([
		db.select().from(track_vocals_table).where(eq(track_vocals_table.track_id, id)),
		db.select({
			resource_id: track_alignment_table.resource_id, status: track_alignment_table.status, attempts: track_alignment_table.attempts,
			attempted_at: track_alignment_table.attempted_at, model: track_alignment_table.model, duration_ms: track_alignment_table.duration_ms,
			words: track_alignment_table.words, word_times: track_alignment_table.word_times, repeats: track_alignment_table.repeats
		}).from(track_alignment_table).where(eq(track_alignment_table.track_id, id)),
		db.select({
			id: track_lyrics_table.id, service: track_lyrics_table.service, sync_type: track_lyrics_table.sync_type, format: track_lyrics_table.format,
			raw_content: track_lyrics_table.raw_content, parser_version: track_lyrics_table.parser_version, source_user_id: track_lyrics_table.source_user_id,
			source_username: users_table.username, created_at: track_lyrics_table.created_at, modified_at: track_lyrics_table.modified_at
		}).from(track_lyrics_table).leftJoin(users_table, eq(users_table.id, track_lyrics_table.source_user_id))
			.where(eq(track_lyrics_table.track_id, id)).orderBy(desc(track_lyrics_table.modified_at)),
		db.select().from(track_lyrics_lookups_table).where(eq(track_lyrics_lookups_table.track_id, id)),
		db.select().from(track_sample_lookups_table).where(eq(track_sample_lookups_table.track_id, id)),
		db.select({
			plays: sql<number>`coalesce((select p.plays from ${track_play_counts_table} p where p.track_id = ${id}), 0)::int`,
			listeners: sql<number>`(select count(*) from ${user_tracks_table} u where u.track_id = ${id} and not u.deleted)::int`
		}).from(sql`(select 1) as one`)
	]);
	return {
		view: { ...view, user: undefined },
		usage: usage ?? { plays: 0, listeners: 0 },
		analysis: vocals
			? {
					resource_id: vocals.resource_id, status: vocals.status, attempts: vocals.attempts, attempted_at: vocals.attempted_at, model: vocals.model,
					duration_ms: vocals.duration_ms, voice: downsample(vocals.voice, CURVE_POINTS), segments: vocals.segments,
					rhythm_bpm: vocals.rhythm_bpm, rhythm_confidence: vocals.rhythm_confidence, beats: vocals.beats,
					grid_beats: vocals.grid_beats, downbeats: vocals.downbeats, words: vocals.words, word_times: vocals.word_times,
					speech: downsample(vocals.speech, CURVE_POINTS), models: { vocals: vocals.model, rhythm: vocals.rhythm_model, words: vocals.words_model, speech: vocals.speech_model, beat_grid: vocals.beat_grid_model }
				}
			: null,
		alignment: alignment ?? null,
		lyrics,
		lyrics_lookups,
		sample_lookups
	};
}

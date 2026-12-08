import { sql } from 'drizzle-orm';
import type { SQL } from 'drizzle-orm';
import { z } from 'zod';
import { db } from '../../db';

/** A gap in what the catalog holds: tracks or albums missing something, most played first. */
const GAPS = {
	track_media: { kind: 'track', label: 'Tracks without stored media', missing: sql`not exists (select 1 from media_table m where m.track_id = t.id)` },
	track_lyrics: { kind: 'track', label: 'Tracks without lyrics', missing: sql`not exists (select 1 from track_lyrics_table l where l.track_id = t.id)` },
	track_analysis: { kind: 'track', label: 'Tracks without analysis', missing: sql`not exists (select 1 from track_sample_data_table d where d.id = t.id)` },
	track_applemusic: { kind: 'track', label: 'Tracks without an Apple Music id', missing: sql`not exists (select 1 from service_ids_table s where s.illusi_id = t.id and s.applemusic_id is not null)` },
	track_art: { kind: 'track', label: 'Tracks without artwork', missing: sql`not exists (select 1 from thumbnails_table th where th.id = t.id) and (t.album_id is null or not exists (select 1 from thumbnails_table th where th.id = t.album_id))` },
	album_art: { kind: 'album', label: 'Albums without artwork', missing: sql`not exists (select 1 from thumbnails_table th where th.id = a.id)` },
	album_animated: {
		kind: 'album',
		label: 'Albums with an Apple Music id, not looked up for an animated cover',
		missing: sql`exists (select 1 from service_ids_table s where s.illusi_id = a.id and s.applemusic_id ~ '^[0-9]{1,18}$') and not exists (select 1 from album_animated_artwork_table w where w.album_id = a.id)`
	}
} as const satisfies Record<string, { kind: 'track' | 'album'; label: string; missing: SQL }>;
export type Gap = keyof typeof GAPS;

export const coverage_query_schema = z.object({
	/** Only what's in this user's library. */
	user_id: z.uuid().optional(),
	page: z.coerce.number().int().min(1).default(1),
	limit: z.coerce.number().int().min(1).max(200).default(50)
});

/** Tracks in some library (or `user_id`'s), with their total plays. */
function library_tracks(user_id: string | undefined) {
	return sql`(
		select t.*, coalesce(p.plays, 0)::int as plays
		from tracks_table t
		left join track_play_counts_table p on p.track_id = t.id
		where exists (select 1 from user_tracks_table u where u.track_id = t.id and not u.deleted ${user_id ? sql`and u.user_id = ${user_id}` : sql``})
	)`;
}

function library_albums(user_id: string | undefined) {
	return sql`(
		select a.*, sum(lt.plays)::int as plays
		from albums_table a join ${library_tracks(user_id)} lt on lt.album_id = a.id
		group by a.id
	)`;
}

/** Per gap: how many of the tracks (or albums) in libraries miss it, out of how many. */
export async function coverage_summary(user_id: string | undefined) {
	const [counts] = await db.execute<Record<string, number>>(sql`
		select
			(select count(*) from ${library_tracks(user_id)} t)::int as tracks,
			(select count(*) from ${library_albums(user_id)} a)::int as albums,
			${sql.join(Object.entries(GAPS).map(([name, g]) => sql`(select count(*) from ${g.kind === 'track' ? library_tracks(user_id) : library_albums(user_id)} ${sql.raw(g.kind === 'track' ? 't' : 'a')} where ${g.missing})::int as ${sql.raw(name)}`), sql`, `)}
	`, 'objects');
	return {
		tracks: counts.tracks,
		albums: counts.albums,
		gaps: Object.entries(GAPS).map(([name, g]) => ({ gap: name, kind: g.kind, label: g.label, missing: counts[name], of: g.kind === 'track' ? counts.tracks : counts.albums }))
	};
}

export async function coverage_list(gap: string, q: z.infer<typeof coverage_query_schema>) {
	const g = (GAPS as Record<string, (typeof GAPS)[Gap]>)[gap];
	if (!g) return null;
	const offset = (q.page - 1) * q.limit;
	const rows = g.kind === 'track'
		? await db.execute<{ id: string; title: string; plays: number; artists: string | null; album: string | null; album_id: string | null }>(sql`
			select t.id, t.title, t.plays, t.album_id,
				(select string_agg(ar.name, ', ') from tracks_artists_table ta join artists_table ar on ar.id = ta.artist_id where ta.track_id = t.id) as artists,
				(select al.name from albums_table al where al.id = t.album_id) as album
			from ${library_tracks(q.user_id)} t where ${g.missing}
			order by t.plays desc, t.title, t.id limit ${q.limit + 1} offset ${offset}`, 'objects')
		: await db.execute<{ id: string; title: string; plays: number; artists: string | null; album: null; album_id: null }>(sql`
			select a.id, a.name as title, a.plays, null as album, null as album_id,
				(select ar.name from artists_table ar where ar.id = a.artist_id) as artists
			from ${library_albums(q.user_id)} a where ${g.missing}
			order by a.plays desc nulls last, a.name, a.id limit ${q.limit + 1} offset ${offset}`, 'objects');
	return { gap, kind: g.kind, label: g.label, items: rows.slice(0, q.limit), page: q.page, has_more: rows.length > q.limit };
}

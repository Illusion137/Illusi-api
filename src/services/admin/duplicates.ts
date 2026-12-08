import { sql } from 'drizzle-orm';
import { z } from 'zod';
import { db } from '../../db';
import { track_summaries } from './catalog';

/** Lengths within this are one recording (the catalog review's rule). */
const SAME_LENGTH_MS = 1500;

export const duplicates_query_schema = z.object({
	kind: z.enum(['track', 'album', 'artist']).default('track'),
	page: z.coerce.number().int().min(1).default(1),
	limit: z.coerce.number().int().min(1).max(100).default(30)
});

export interface DuplicateGroup { reason: string; key: string; ids: string[]; plays: number }

/**
 * Candidates for merging that reconciliation left apart: tracks sharing an ISRC, or a folded title and an artist with
 * lengths within 1.5 s (or both unknown); albums with the same folded name and artist; artists with the same folded name. Most played
 * (or largest) groups first.
 */
export async function find_duplicates(q: z.infer<typeof duplicates_query_schema>) {
	const offset = (q.page - 1) * q.limit;
	let rows: DuplicateGroup[];
	if (q.kind === 'track') {
		rows = await db.execute<DuplicateGroup>(sql`
			with keyed as (
				select t.id, illusi_name_key(t.title) as k, t.duration_ms, ta.artist_id, coalesce(p.plays, 0) as plays
				from tracks_table t
				join tracks_artists_table ta on ta.track_id = t.id
				left join track_play_counts_table p on p.track_id = t.id
			),
			pairs as (
				select least(a.id, b.id) as x, greatest(a.id, b.id) as y, a.k
				from keyed a join keyed b on a.k = b.k and a.artist_id = b.artist_id and a.id < b.id
				-- An unknown length only matches another unknown one: matching any length would chain different recordings together.
				where (a.duration_ms is null and b.duration_ms is null) or abs(a.duration_ms - b.duration_ms) <= ${SAME_LENGTH_MS}
			),
			by_name as (
				select 'same title, artist and length' as reason, k as key, array_agg(distinct id) as ids
				from (select x as id, k from pairs union select y, k from pairs) u group by k
			),
			by_isrc as (
				select 'same ISRC' as reason, s.isrc as key, array_agg(s.illusi_id) as ids
				from service_ids_table s join tracks_table t on t.id = s.illusi_id
				where s.isrc is not null group by s.isrc having count(*) > 1
			)
			select g.reason, g.key, g.ids, coalesce((select sum(plays) from track_play_counts_table p where p.track_id = any(g.ids)), 0)::int as plays
			from (select * from by_isrc union all select * from by_name) g
			order by plays desc, g.key limit ${q.limit + 1} offset ${offset}`, 'objects');
	} else if (q.kind === 'album') {
		rows = await db.execute<DuplicateGroup>(sql`
			select 'same name and artist' as reason, illusi_name_key(a.name) as key, array_agg(a.id order by a.created_at) as ids,
				coalesce(sum((select sum(p.plays) from tracks_table t join track_play_counts_table p on p.track_id = t.id where t.album_id = a.id)), 0)::int as plays
			from albums_table a where a.artist_id is not null
			group by illusi_name_key(a.name), a.artist_id, a.album_type having count(*) > 1
			order by plays desc, key limit ${q.limit + 1} offset ${offset}`, 'objects');
	} else {
		rows = await db.execute<DuplicateGroup>(sql`
			select 'same name' as reason, illusi_name_key(ar.name) as key, array_agg(ar.id order by ar.created_at) as ids,
				sum((select count(*) from tracks_artists_table ta where ta.artist_id = ar.id))::int as plays
			from artists_table ar group by illusi_name_key(ar.name) having count(*) > 1
			order by plays desc, key limit ${q.limit + 1} offset ${offset}`, 'objects');
	}
	const items = rows.slice(0, q.limit);
	const ids = [...new Set(items.flatMap(g => g.ids))];
	const members = new Map<string, object>((q.kind === 'track' ? await track_members(ids) : await entity_members(q.kind, ids)).map(m => [m.id, m]));
	return {
		kind: q.kind,
		items: items.map(g => ({ ...g, members: g.ids.map(id => members.get(id)).filter(m => m !== undefined) })),
		page: q.page,
		has_more: rows.length > q.limit
	};
}

async function track_members(ids: string[]) {
	const [tracks, plays] = await Promise.all([
		track_summaries(ids),
		ids.length ? db.execute<{ track_id: string; plays: number }>(sql`select track_id, plays::int from track_play_counts_table where track_id in ${sql`(${sql.join(ids.map(id => sql`${id}::uuid`), sql`, `)})`}`, 'objects') : []
	]);
	const by_id = new Map(plays.map(p => [p.track_id, p.plays]));
	return tracks.map(t => ({ ...t, plays: by_id.get(t.id) ?? 0 }));
}

/** An album's or artist's name, owner, size, plays and filled service ids, for comparing copies. */
async function entity_members(kind: 'album' | 'artist', ids: string[]) {
	if (ids.length === 0) return [];
	const list = sql.join(ids.map(id => sql`${id}::uuid`), sql`, `);
	const ids_of = (col: string) => sql`(select coalesce(jsonb_object_agg(k, v), '{}') from jsonb_each_text(to_jsonb(s) - 'illusi_id' - 'created_at' - 'modified_at') as e(k, v) where v is not null) as service_ids from service_ids_table s where s.illusi_id = ${sql.raw(col)}`;
	return kind === 'album'
		? db.execute<{ id: string }>(sql`
			select a.id, a.name, a.album_type, a.artist_id, ar.name as artist, a.created_at,
				(select count(*) from tracks_table t where t.album_id = a.id)::int as tracks,
				(select coalesce(sum(p.plays), 0) from tracks_table t join track_play_counts_table p on p.track_id = t.id where t.album_id = a.id)::int as plays,
				(select ${ids_of('a.id')})
			from albums_table a left join artists_table ar on ar.id = a.artist_id where a.id in (${list})`, 'objects')
		: db.execute<{ id: string }>(sql`
			select ar.id, ar.name, ar.created_at,
				(select count(*) from tracks_artists_table ta where ta.artist_id = ar.id)::int as tracks,
				(select count(*) from albums_table a where a.artist_id = ar.id)::int as albums,
				(select coalesce(sum(p.plays), 0) from tracks_artists_table ta join track_play_counts_table p on p.track_id = ta.track_id where ta.artist_id = ar.id)::int as plays,
				(select ${ids_of('ar.id')})
			from artists_table ar where ar.id in (${list})`, 'objects');
}

import { inArray, sql } from 'drizzle-orm';
import type { Tx } from '../../db';
import { tracks_table } from '../../db/schema';
import { normalize_name } from '../../core/normalize';
import { SERVICE_ID_COLUMNS } from '../../core/service_ids';

/**
 * One name credited twice on a track (`637iso, 637iso`): two copies of a song merged whose artists could not be (their
 * ids on a service differ), or a source crediting another account of the artist. Keeps the credit of the artist with
 * more service ids, then more credits, at the earliest credit's position (so the primary artist stays first), and drops
 * the others from the track; the artists themselves stay. Bumps the changed tracks' `modified_at` and returns them.
 */
export async function drop_same_name_credits(tx: Tx, track_ids: readonly string[]): Promise<string[]> {
	if (track_ids.length === 0) return [];
	const ids = sql.join([...new Set(track_ids)].map(id => sql`${id}::uuid`), sql`, `);
	const id_count = sql.join(SERVICE_ID_COLUMNS.map(c => sql`(s.${sql.identifier(c)} is not null)::int`), sql` + `);
	const credited = await tx.execute<{ track_id: string; artist_id: string; name: string; created_at: Date; ids: number; credits: number }>(sql`
		select ta.track_id, ta.artist_id, a.name, ta.created_at, ${id_count} as ids,
			(select count(*)::int from tracks_artists_table x where x.artist_id = a.id) as credits
		from tracks_artists_table ta join artists_table a on a.id = ta.artist_id left join service_ids_table s on s.illusi_id = a.id
		where ta.track_id in (${ids})`, 'objects');
	const groups = new Map<string, typeof credited>();
	for (const c of credited) {
		const name = normalize_name(c.name);
		if (!name) continue;
		const key = `${c.track_id}:${name}`;
		groups.set(key, [...groups.get(key) ?? [], c]);
	}
	const changed = new Set<string>();
	for (const group of groups.values()) {
		if (group.length < 2) continue;
		group.sort((a, b) => b.ids - a.ids || b.credits - a.credits || a.artist_id.localeCompare(b.artist_id));
		const [keep, ...drop] = group;
		const first = new Date(Math.min(...group.map(c => new Date(c.created_at).getTime())));
		await tx.execute(sql`delete from tracks_artists_table where track_id = ${keep.track_id}
			and artist_id in (${sql.join(drop.map(c => sql`${c.artist_id}::uuid`), sql`, `)})`, 'objects');
		await tx.execute(sql`update tracks_artists_table set created_at = ${first}, modified_at = now()
			where track_id = ${keep.track_id} and artist_id = ${keep.artist_id}`, 'objects');
		changed.add(keep.track_id);
	}
	if (changed.size > 0) await tx.update(tracks_table).set({ modified_at: new Date() }).where(inArray(tracks_table.id, [...changed]));
	return [...changed];
}

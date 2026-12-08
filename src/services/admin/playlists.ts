import { sql } from 'drizzle-orm';
import { z } from 'zod';
import { db } from '../../db';
import { write_audit } from '../../core/audit';
import { emit } from '../../core/events';
import { HttpError } from '../../core/http';
import { resolve_playlist } from '../playlists/resolve';

type Row = Record<string, unknown>;
const q = <T extends Row>(query: ReturnType<typeof sql>) => db.execute<T>(query, 'objects');

export const playlists_query_schema = z.object({
	q: z.string().trim().max(256).optional(),
	user_id: z.uuid().optional(),
	page: z.coerce.number().int().min(1).default(1),
	limit: z.coerce.number().int().min(1).max(100).default(50)
});

const escape_like = (s: string) => s.replace(/[\\%_]/gu, m => `\\${m}`);

/** Every user's playlists, newest change first; `q` matches the title, the id or the owner's name or email. */
export async function list_playlists(p: z.infer<typeof playlists_query_schema>) {
	const like = p.q ? `%${escape_like(p.q)}%` : null;
	const where = sql`true
		${like ? sql`and (pl.title ilike ${like} or pl.id::text = ${p.q} or u.username ilike ${like} or u.email ilike ${like})` : sql``}
		${p.user_id ? sql`and pl.user_id = ${p.user_id}` : sql``}`;
	const rows = await q(sql`
		select pl.id, pl.title, pl.user_id, u.username, pl.public, pl.archived, pl.deleted, to_json(pl.modified_at) #>> '{}' as modified_at,
			(select count(*)::int from playlist_tracks_table t where t.playlist_id = pl.id and not t.deleted) as own_tracks,
			(select count(*)::int from playlist_inherited_playlists_table r where r.playlist_id = pl.id and not r.deleted)
				+ (select count(*)::int from playlist_inherited_searches_table r where r.playlist_id = pl.id and not r.deleted) as rules
		from playlists_table pl join users_table u on u.id = pl.user_id
		where ${where} order by pl.modified_at desc, pl.id limit ${p.limit + 1} offset ${(p.page - 1) * p.limit}`);
	return { items: rows.slice(0, p.limit), has_more: rows.length > p.limit, page: p.page, limit: p.limit };
}

/** What can be wrong with a playlist's rules. Another user's playlist can't be inherited (a trigger refuses it), so it's only checked in passing. */
function problems_of(rules: Row[], own_deleted: number) {
	const out: { kind: string; message: string; repair: string | null }[] = [];
	const dead = rules.filter(r => r.kind === 'playlist' && !r.deleted && (r.ref_deleted || r.ref_owner_differs));
	if (dead.length) out.push({ kind: 'dead_rules', message: `${dead.length} rule${dead.length === 1 ? ' inherits' : 's inherit'} a deleted playlist`, repair: 'drop_dead_rules' });
	const empty = rules.filter(r => r.kind === 'search' && !r.deleted && !(typeof r.query === 'string' && r.query.trim()));
	if (empty.length) out.push({ kind: 'empty_searches', message: `${empty.length} search rule${empty.length === 1 ? '' : 's'} with an empty query (matches the whole library)`, repair: null });
	if (own_deleted > 0) out.push({ kind: 'deleted_tracks', message: `${own_deleted} removed track row${own_deleted === 1 ? '' : 's'} kept for sync (normal)`, repair: null });
	return out;
}

/**
 * One playlist as its owner sees it: the playlist, its rules (and what they point at), its own tracks, the resolved
 * track list (the app's resolver, run as the owner), the playlists that inherit it, and problems with repairs.
 */
export async function playlist_detail(playlist_id: string) {
	const [playlist] = await q<{ id: string; user_id: string; username: string; title: string; deleted: boolean } & Row>(sql`
		select pl.*, u.username, u.email from playlists_table pl join users_table u on u.id = pl.user_id where pl.id = ${playlist_id}`);
	if (!playlist) throw new HttpError(404, 'playlist not found');
	const [rules, own, inherited_by, [{ own_deleted }]] = await Promise.all([
		q(sql`
			select 'playlist' as kind, r.id, r.ref_id, ref.title as ref_title, coalesce(ref.deleted, true) as ref_deleted,
				ref.user_id is distinct from ${playlist.user_id} as ref_owner_differs, null as query, r.mode, r.deleted, r.modified_at
			from playlist_inherited_playlists_table r left join playlists_table ref on ref.id = r.ref_id where r.playlist_id = ${playlist_id}
			union all
			select 'search', r.id, null, null, false, false, r.query, r.mode, r.deleted, r.modified_at
			from playlist_inherited_searches_table r where r.playlist_id = ${playlist_id}
			order by deleted, kind, id`),
		q(sql`
			select t.id, t.title, pt.created_at as added_at,
				(select string_agg(a.name, ', ' order by ta.created_at) from tracks_artists_table ta join artists_table a on a.id = ta.artist_id where ta.track_id = t.id) as artists
			from playlist_tracks_table pt join tracks_table t on t.id = pt.track_id
			where pt.playlist_id = ${playlist_id} and not pt.deleted order by pt.created_at limit 500`),
		q(sql`
			select pl.id, pl.title, r.deleted from playlist_inherited_playlists_table r join playlists_table pl on pl.id = r.playlist_id
			where r.ref_id = ${playlist_id} and not pl.deleted order by pl.title`),
		q<{ own_deleted: number }>(sql`select count(*)::int as own_deleted from playlist_tracks_table where playlist_id = ${playlist_id} and deleted`)
	]);
	let resolved: { id: string; title: string; artists: string; from_rules: boolean }[] | null = null;
	let resolve_error: string | null = null;
	if (!playlist.deleted) {
		try {
			const own_ids = new Set(own.map(t => String(t.id)));
			const tracks = await resolve_playlist(db, playlist.user_id, playlist_id);
			resolved = tracks.map(t => ({ id: t.illusi_id ?? t.uid, title: t.title, artists: t.artists.map(a => a.name).join(', '), from_rules: !own_ids.has(t.illusi_id ?? t.uid) }));
		} catch (err) {
			resolve_error = err instanceof Error ? err.message : String(err);
		}
	}
	return {
		playlist, rules, own_tracks: own, inherited_by, resolved: resolved?.slice(0, 1000) ?? null, resolved_total: resolved?.length ?? null, resolve_error,
		problems: problems_of(rules, own_deleted)
	};
}

/**
 * Repairs. `drop_dead_rules` removes (soft-deletes, as the app does) rules that inherit a deleted playlist or another
 * user's; each is an undoable table edit. `resync` makes the owner's devices and the resolver cache load it again.
 */
export async function repair_playlist(playlist_id: string, repair: 'drop_dead_rules' | 'resync', admin_id: string) {
	const [playlist] = await q<{ user_id: string }>(sql`select user_id from playlists_table where id = ${playlist_id}`);
	if (!playlist) throw new HttpError(404, 'playlist not found');
	let changed = 0;
	await db.transaction(async (tx) => {
		if (repair === 'drop_dead_rules') {
			const rows = await tx.execute<{ id: number }>(sql`
				update playlist_inherited_playlists_table r set deleted = true, edited_at = now(), modified_at = now()
				where r.playlist_id = ${playlist_id} and not r.deleted and not exists (
					select 1 from playlists_table ref where ref.id = r.ref_id and not ref.deleted and ref.user_id = ${playlist.user_id})
				returning r.id`, 'objects');
			for (const r of rows) {
				await write_audit(tx, {
					action: 'admin_table_edit', actor: 'admin', actor_user_id: admin_id, entity_table: 'playlist_inherited_playlists_table', entity_id: String(r.id),
					details: { key: { id: r.id }, changes: { deleted: true }, reason: 'dead inheritance rule' },
					undo: { table: 'playlist_inherited_playlists_table', key: { id: r.id }, values: { deleted: false } }
				});
			}
			changed = rows.length;
		} else {
			await tx.execute(sql`update playlists_table set modified_at = now() where id = ${playlist_id}`, 'objects');
			await write_audit(tx, { action: 'admin_playlist_resync', actor: 'admin', actor_user_id: admin_id, entity_table: 'playlists_table', entity_id: playlist_id, details: {} });
		}
	});
	emit('user_library_changed', { user_id: playlist.user_id });
	return { changed };
}

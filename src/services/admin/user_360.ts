import { and, desc, eq, isNull, sql } from 'drizzle-orm';
import { db } from '../../db';
import { export_jobs_table, sessions_table, users_table } from '../../db/schema';
import { write_audit } from '../../core/audit';
import { send_verification_email } from '../../core/auth/email_verification';
import { forget_user } from '../../core/auth/middleware';
import { send_password_reset } from '../../core/auth/password_reset';
import { revoke_family } from '../../core/auth/sessions';
import { emit } from '../../core/events';
import { HttpError } from '../../core/http';
import { job_view } from '../account/export';
import { user_requests } from './log_insights';

type Row = Record<string, unknown>;
const q = <T extends Row>(query: ReturnType<typeof sql>) => db.execute<T>(query, 'objects');

async function user_or_404(user_id: string) {
	const [user] = await db.select({
		id: users_table.id, username: users_table.username, email: users_table.email, role: users_table.role,
		email_verified_at: users_table.email_verified_at, created_at: users_table.created_at, modified_at: users_table.modified_at,
		avatar_id: users_table.avatar_id, public_imports: users_table.public_imports, signup_ip_prefix: users_table.signup_ip_prefix
	}).from(users_table).where(eq(users_table.id, user_id));
	if (!user) throw new HttpError(404, 'user not found');
	return user;
}

/** What deleting the account takes with it (shown before the admin confirms). */
async function footprint(user_id: string) {
	const [row] = await q<{ library: number; deleted_library: number; playlists: number; plays: number; uploads: number; sessions: number; contributions: number; searches: number }>(sql`
		select
			(select count(*)::int from user_tracks_table where user_id = ${user_id} and not deleted) as library,
			(select count(*)::int from user_tracks_table where user_id = ${user_id} and deleted) as deleted_library,
			(select count(*)::int from playlists_table where user_id = ${user_id} and not deleted) as playlists,
			(select count(*)::int from track_plays_table where user_id = ${user_id}) as plays,
			(select count(*)::int from media_table where uploaded_by = ${user_id}) as uploads,
			(select count(*)::int from sessions_table where user_id = ${user_id} and revoked_at is null and expires_at > now()) as sessions,
			(select count(*)::int from contributions_log_table where user_id = ${user_id}) as contributions,
			(select count(*)::int from user_recent_searches where user_id = ${user_id}) as searches`);
	return row;
}

/**
 * Everything about one account on one page: profile, devices, library size and growth, plays per day and their top
 * tracks, playlists, uploads, exports, contributions, and their requests from the last two days of access logs.
 */
export async function user_overview(user_id: string) {
	const user = await user_or_404(user_id);
	const [counts, sessions, library_weeks, plays_days, top_tracks, playlists, uploads, exports, contributions, requests] = await Promise.all([
		footprint(user_id),
		db.select({
			id: sessions_table.id, family_id: sessions_table.family_id, device_name: sessions_table.device_name, created_at: sessions_table.created_at,
			last_used_at: sessions_table.last_used_at, expires_at: sessions_table.expires_at, revoked_at: sessions_table.revoked_at,
			active: sql<boolean>`${sessions_table.revoked_at} is null and ${sessions_table.expires_at} > now()`
		}).from(sessions_table).where(and(eq(sessions_table.user_id, user_id), isNull(sessions_table.replaced_by)))
			.orderBy(sql`${sessions_table.revoked_at} is null and ${sessions_table.expires_at} > now() desc`, desc(sessions_table.last_used_at)).limit(30),
		q<{ week: string; added: number }>(sql`
			select to_char(date_trunc('week', created_at), 'YYYY-MM-DD') as week, count(*)::int as added
			from user_tracks_table where user_id = ${user_id} and created_at > now() - interval '26 weeks' group by 1 order by 1`),
		q<{ day: string; plays: number }>(sql`
			select to_char(created_at at time zone 'UTC', 'YYYY-MM-DD') as day, count(*)::int as plays
			from track_plays_table where user_id = ${user_id} and created_at > now() - interval '60 days' group by 1 order by 1`),
		q<{ id: string; title: string; artists: string | null; plays: number }>(sql`
			select t.id, t.title, (select string_agg(a.name, ', ' order by ta.created_at) from tracks_artists_table ta join artists_table a on a.id = ta.artist_id where ta.track_id = t.id) as artists,
				count(*)::int as plays
			from track_plays_table p join tracks_table t on t.id = p.track_id
			where p.user_id = ${user_id} and p.created_at > now() - interval '30 days' group by t.id order by plays desc limit 10`),
		q(sql`
			select p.id, p.title, p.pinned, p.archived, p.public, p.deleted, to_json(p.modified_at) #>> '{}' as modified_at,
				(select count(*)::int from playlist_tracks_table t where t.playlist_id = p.id and not t.deleted) as own_tracks,
				(select count(*)::int from playlist_inherited_playlists_table r where r.playlist_id = p.id and not r.deleted) as inherits_playlists,
				(select count(*)::int from playlist_inherited_searches_table r where r.playlist_id = p.id and not r.deleted) as inherits_searches
			from playlists_table p where p.user_id = ${user_id} order by p.deleted, p.pinned desc, p.modified_at desc limit 200`),
		q(sql`
			select m.id, m.track_id, t.title, m.quality, m.resource_id, m.created_at
			from media_table m join tracks_table t on t.id = m.track_id where m.uploaded_by = ${user_id} order by m.created_at desc limit 20`),
		db.select().from(export_jobs_table).where(eq(export_jobs_table.user_id, user_id)).orderBy(desc(export_jobs_table.created_at)).limit(10),
		q(sql`
			select id, source, received_at, jsonb_array_length(case when jsonb_typeof(entities) = 'array' then entities else '[]'::jsonb end) as entities
			from contributions_log_table where user_id = ${user_id} order by received_at desc limit 10`),
		user_requests(user_id).catch((err: unknown) => {
			// No file logging here: the page shows no requests rather than failing.
			if (err instanceof HttpError) return null;
			throw err;
		})
	]);
	return {
		user, counts, sessions, library_weeks, plays_days, top_tracks, playlists, uploads,
		exports: exports.map(job_view), contributions, requests
	};
}

/** Account actions that aren't edits: emails and single-device sign-outs. Each is audited. */
export async function user_action(user_id: string, action: 'send_verification' | 'send_reset' | 'revoke_session' | 'start_export', admin_id: string, session_family?: string) {
	const user = await user_or_404(user_id);
	let details: Row = {};
	switch (action) {
		case 'send_verification':
			if (user.email_verified_at) throw new HttpError(409, 'the email is already verified');
			await send_verification_email(user);
			break;
		case 'send_reset':
			await send_password_reset(user);
			break;
		case 'revoke_session': {
			if (!session_family) throw new HttpError(400, 'which session?');
			const [s] = await db.select({ family_id: sessions_table.family_id, device_name: sessions_table.device_name }).from(sessions_table)
				.where(and(eq(sessions_table.user_id, user_id), eq(sessions_table.family_id, session_family))).limit(1);
			if (!s) throw new HttpError(404, 'session not found');
			await revoke_family(s.family_id);
			forget_user(user_id);
			details = { family_id: s.family_id, device_name: s.device_name };
			break;
		}
		case 'start_export': {
			// Same rule as the app: one export pending or running at a time.
			const created = await db.transaction(async (tx) => {
				const [busy] = await tx.select({ id: export_jobs_table.id }).from(export_jobs_table)
					.where(and(eq(export_jobs_table.user_id, user_id), sql`${export_jobs_table.status} in ('PENDING', 'RUNNING')`)).limit(1);
				if (busy) throw new HttpError(409, 'an export is already in progress');
				const [job] = await tx.insert(export_jobs_table).values({ user_id }).returning();
				return job;
			});
			emit('export_requested', { id: created.id });
			details = { export_id: created.id };
			break;
		}
	}
	await db.transaction(tx => write_audit(tx, { action: `admin_${action}`, actor: 'admin', actor_user_id: admin_id, entity_table: 'users_table', entity_id: user_id, details }));
	return { ok: true, ...details };
}

/** Counts shown in the delete confirmation. */
export async function delete_preview(user_id: string) {
	const user = await user_or_404(user_id);
	return { user: { id: user.id, username: user.username, email: user.email, role: user.role }, counts: await footprint(user_id) };
}

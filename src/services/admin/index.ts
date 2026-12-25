import { rm } from 'node:fs/promises';
import path from 'node:path';
import { eq } from 'drizzle-orm';
import { Router } from 'express';
import { z } from 'zod';
import { config } from '../../config';
import { db } from '../../db';
import { require_disk_space } from '../../core/disk';
import { PendingEvents } from '../../core/events';
import { HttpError, json_body, parse_body, require_user } from '../../core/http';
import { resolve_redirect } from '../../core/redirects';
import { tracks_table } from '../../db/schema';
import { detect_version } from '../lyrics/formats';
import { upsert_user_lyrics } from '../lyrics/user_lyrics';
import { genius_on_demand, with_deadline } from '../lyrics/genius_server';
import { clear_track_animated_artwork, set_track_animated_artwork } from '../animated_artwork/track';
import { ARTWORK_SUBDIR, artwork_path, receive_image, receive_video } from '../playlists/artwork';
import {
	album_track_fields_schema, artist_track_choices, create_album_schema, create_custom_album, custom_albums_query_schema, delete_custom_album, list_custom_albums,
	set_album_tracklist, set_custom_album_artwork, tracklist_schema, upload_album_track
} from './custom_albums';
import { receive_upload } from '../media/upload';
import { send_image_file } from '../playlists';
import {
	audit_query_schema, backpack_overview, backpack_query_schema, list_audit, remove_media, search_tracks, service_ids_batch, service_ids_batch_schema, service_ids_detail, track_detail,
	tracks_query_schema
} from './catalog';
import { coverage_list, coverage_query_schema, coverage_summary } from './coverage';
import { duplicates_query_schema, find_duplicates } from './duplicates';
import { credits_body_schema, entity_search_schema, search_albums, search_artists, update_track_credits } from './credits';
import { backups_overview } from './backups';
import { admin_events } from './events';
import { write_audit } from '../../core/audit';
import { album_page, artist_page, check_album_animated_artwork, track_insight } from './catalog_pages';
import { resolve, resolve_query_schema } from './resolve';
import { admin_update_entity, parse_entity_patch, resolve_table } from './entities';
import { list_log_files, logs_query_schema, read_logs } from './logs';
import { access_metrics, metrics_query_schema, trace_id_schema, trace_request } from './log_insights';
import { merge_entities, merge_entities_schema, merge_tracks, merge_tracks_schema } from './merge';
import { apply_body_schema, apply_review, dismiss_review, list_query_schema, list_review } from './review';
import { dismiss_failures, failure_group_schema, failures_query_schema, job_name, job_patch_schema, list_failures, list_jobs, retry_failures, run_job_now, update_job } from './jobs';
import { system_status } from './status';
import { catalog_growth, client_health, health_query_schema, top_charts, top_query_schema, usage, usage_query_schema } from './analytics';
import { list_playlists, playlist_detail, playlists_query_schema, repair_playlist } from './playlists';
import { delete_preview, user_action, user_overview } from './user_360';
import { activity, database_overview, reset_statements, signal_backend, slow_statements, vacuum_table } from './database';
import { console_query_schema, delete_saved_query, list_saved_queries, run_console_query, save_query, saved_query_schema } from './sql_console';
import { delete_orphan_files, fix_missing, is_storage_kind, storage_orphans, storage_summary } from './storage';
import type { StorageKind } from './storage';
import { undo_entry, undo_preview } from './undo';
import { delete_row, get_row, insert_row, list_rows, list_tables, preview_delete, preview_row, row_insert_schema, row_patch_schema, rows_query_schema, update_row } from './tables';
import { admin_delete_user, list_users, revoke_user_sessions, update_user, user_patch_schema, users_query_schema } from './users';

/** Mounted at `/admin` after `require_auth` and `require_admin`. */
export const admin_router = Router();

const lyrics_upload_schema = z.object({ raw_content: z.string().trim().min(1).max(512_000) });

/**
 * Lyrics uploaded from the track page (TTML, LRC or plain text, told apart by their content), stored as the admin's
 * own `USER` version: replaces their previous upload on the track and ranks like any user's edit. Before the
 * router's body parser, since word-synced TTML can run past its limit.
 */
admin_router.put('/tracks/:id/lyrics', json_body('1mb'), async (req, res) => {
	const admin = require_user(req);
	const track_id = await resolve_redirect(db, entity_id(req.params.id));
	const version = detect_version(parse_body(lyrics_upload_schema, req.body).raw_content);
	const [track] = await db.select({ id: tracks_table.id }).from(tracks_table).where(eq(tracks_table.id, track_id));
	if (!track) throw new HttpError(404, 'track not found');
	const events = new PendingEvents();
	await db.transaction(async (tx) => {
		await upsert_user_lyrics(tx, admin.id, track_id, version, events);
		await write_audit(tx, { action: 'admin_lyrics_upload', actor: 'admin', actor_user_id: admin.id, entity_table: 'tracks_table', entity_id: track_id, details: { format: version.format, sync_type: version.sync_type, bytes: version.raw_content.length } });
	});
	events.flush();
	res.json({ track_id, format: version.format, sync_type: version.sync_type });
});

const ADMIN_GENIUS_WAIT_MS = 50_000;

/**
 * Looks the track up on Genius now (the dashboard's track page), through curl-impersonate or the browser sidecar. Ignores the track's
 * wait after an earlier failure, never the global Genius rate limits. Stored like a client's `POST /ingest/genius`,
 * as the admin's contribution.
 */
admin_router.post('/tracks/:id/lyrics/genius', async (req, res) => {
	const admin = require_user(req);
	const runner = genius_on_demand();
	if (!runner) throw new HttpError(409, 'server-side Genius is off (GENIUS_SERVER, GENIUS_CURL_BIN, GENIUS_BROWSER_URL)');
	const track_id = await resolve_redirect(db, entity_id(req.params.id));
	const [track] = await db.select({ id: tracks_table.id }).from(tracks_table).where(eq(tracks_table.id, track_id));
	if (!track) throw new HttpError(404, 'track not found');
	// Under the dashboard proxy's 60 s; a slower lookup (a sidecar's browser launch, a challenge) answers 'pending' and stores later.
	const outcome = await with_deadline(runner.run(admin, track_id, true), ADMIN_GENIUS_WAIT_MS);
	res.json({ track_id, outcome });
});

/**
 * The track's own animated artwork: multipart with a `file` part (MP4, MOV, WebM or GIF), encoded to H.264 and shown
 * instead of the album's cover. Before the body parser, like lyrics.
 */
admin_router.put('/tracks/:id/animated_artwork', require_disk_space, async (req, res) => {
	const admin = require_user(req);
	let track_id: string;
	let upload;
	try {
		track_id = await resolve_redirect(db, entity_id(String(req.params.id)));
		upload = await receive_video(req, path.join(config.MEDIA_DIR, '.incoming'), config.ANIMATED_ARTWORK_UPLOAD_MAX_BYTES);
	} catch (err) {
		// The body may not have been read; don't let the client keep sending it.
		res.setHeader('Connection', 'close');
		throw err;
	}
	try {
		res.json({ track_id, animated_artwork: await set_track_animated_artwork(admin.id, track_id, upload.temp_path) });
	} finally {
		await rm(upload.temp_path, { force: true });
	}
});

admin_router.delete('/tracks/:id/animated_artwork', async (req, res) => {
	const admin = require_user(req);
	const track_id = await resolve_redirect(db, entity_id(req.params.id));
	res.json({ track_id, ...await clear_track_animated_artwork(admin.id, track_id) });
});

/** A custom album's cover: multipart with a `file` part (JPEG, PNG or WebP), stored as JPEG. */
admin_router.put('/albums/:id/artwork', require_disk_space, async (req, res) => {
	const admin = require_user(req);
	let album_id: string;
	let upload;
	try {
		album_id = entity_id(String(req.params.id));
		upload = await receive_image(req, path.join(config.MEDIA_DIR, '.incoming'), config.ARTWORK_MAX_BYTES);
	} catch (err) {
		res.setHeader('Connection', 'close');
		throw err;
	}
	try {
		res.json(await set_custom_album_artwork(admin.id, album_id, upload.temp_path));
	} finally {
		await rm(upload.temp_path, { force: true });
	}
});

/**
 * An audio file as a new track on a custom album: multipart with a `file` part and optional `title`, `track_number`,
 * `explicit` and `filename` fields. Encoded and stored like an app upload.
 */
admin_router.post('/albums/:id/tracks', require_disk_space, async (req, res) => {
	const admin = require_user(req);
	const incoming = path.join(config.MEDIA_DIR, '.incoming');
	let album_id: string;
	let upload;
	try {
		album_id = entity_id(String(req.params.id));
		upload = await receive_upload(req, incoming, Math.max(config.MEDIA_MAX_BYTES, config.MEDIA_COMPRESSIBLE_MAX_BYTES));
	} catch (err) {
		res.setHeader('Connection', 'close');
		throw err;
	}
	try {
		const fields = parse_body(album_track_fields_schema, upload.fields);
		res.status(201).json(await upload_album_track(admin, album_id, upload, fields, incoming));
	} finally {
		await rm(upload.temp_path, { force: true });
	}
});

admin_router.use(json_body('256kb'));

admin_router.get('/custom_albums', async (req, res) => {
	res.json(await list_custom_albums(parse_query(custom_albums_query_schema, req.query)));
});

admin_router.put('/albums/:id/tracklist', async (req, res) => {
	res.json(await set_album_tracklist(require_user(req).id, entity_id(req.params.id), parse_body(tracklist_schema, req.body)));
});

admin_router.delete('/albums/:id', async (req, res) => {
	res.json(await delete_custom_album(require_user(req).id, entity_id(req.params.id), req.query.with_tracks === 'true'));
});

/** A new album an admin makes (see custom_albums). */
admin_router.post('/albums', async (req, res) => {
	const admin = require_user(req);
	res.status(201).json(await create_custom_album(admin.id, parse_body(create_album_schema, req.body)));
});

admin_router.get('/artists/:id/track_choices', async (req, res) => {
	res.json(await artist_track_choices(entity_id(req.params.id)));
});

const id_param = z.coerce.number().int().positive();

function review_id(raw: string): number {
	const r = id_param.safeParse(raw);
	if (!r.success) throw new HttpError(400, 'invalid review item id');
	return r.data;
}

function audit_id(raw: string): number {
	const r = id_param.safeParse(raw);
	if (!r.success) throw new HttpError(400, 'invalid audit entry id');
	return r.data;
}

function entity_id(raw: string): string {
	const r = z.uuid().safeParse(raw);
	if (!r.success) throw new HttpError(400, 'invalid id');
	return r.data;
}

function parse_query<T extends z.ZodType>(schema: T, query: unknown): z.infer<T> {
	const q = schema.safeParse(query);
	if (!q.success) throw new HttpError(400, 'invalid query', { issues: q.error.issues });
	return q.data;
}

function user_id(raw: string): string {
	if (!z.uuid().safeParse(raw).success) throw new HttpError(400, 'invalid user id');
	return raw;
}

admin_router.get('/status', async (_req, res) => {
	res.set('Cache-Control', 'no-store').json(await system_status());
});

admin_router.get('/events', admin_events);

admin_router.get('/tracks/:id/insight', async (req, res) => {
	res.json(await track_insight(entity_id(req.params.id), require_user(req).id));
});

admin_router.get('/albums/:id', async (req, res) => {
	res.json(await album_page(entity_id(req.params.id), require_user(req).id));
});

admin_router.post('/albums/:id/animated_artwork/check', async (req, res) => {
	const admin = require_user(req);
	const result = await check_album_animated_artwork(entity_id(req.params.id));
	await db.transaction(tx => write_audit(tx, { action: 'admin_animated_artwork_check', actor: 'admin', actor_user_id: admin.id, entity_table: 'albums_table', entity_id: req.params.id, details: result }));
	res.json(result);
});

admin_router.get('/artists/:id', async (req, res) => {
	res.json(await artist_page(entity_id(req.params.id), require_user(req).id));
});

admin_router.get('/coverage', async (req, res) => {
	res.json(await coverage_summary(parse_query(coverage_query_schema, req.query).user_id));
});

admin_router.get('/coverage/:gap', async (req, res) => {
	const list = await coverage_list(req.params.gap, parse_query(coverage_query_schema, req.query));
	if (!list) throw new HttpError(404, 'unknown gap');
	res.json(list);
});

admin_router.get('/duplicates', async (req, res) => {
	res.json(await find_duplicates(parse_query(duplicates_query_schema, req.query)));
});

admin_router.get('/resolve', async (req, res) => {
	res.json(await resolve(parse_query(resolve_query_schema, req.query).q));
});

admin_router.get('/backups', async (_req, res) => {
	res.set('Cache-Control', 'no-store').json(await backups_overview());
});

admin_router.get('/logs/files', async (_req, res) => {
	res.json({ files: await list_log_files() });
});

admin_router.get('/logs/trace/:request_id', async (req, res) => {
	const id = trace_id_schema.safeParse(req.params.request_id);
	if (!id.success) throw new HttpError(400, 'invalid request id');
	res.set('Cache-Control', 'no-store').json(await trace_request(id.data));
});

admin_router.get('/metrics', async (req, res) => {
	res.set('Cache-Control', 'no-store').json(await access_metrics(parse_query(metrics_query_schema, req.query)));
});

admin_router.get('/logs', async (req, res) => {
	res.set('Cache-Control', 'no-store').json(await read_logs(parse_query(logs_query_schema, req.query)));
});

admin_router.get('/review', async (req, res) => {
	res.json(await list_review(parse_query(list_query_schema, req.query)));
});

admin_router.post('/review/:id/apply', async (req, res) => {
	const admin = require_user(req);
	const body = parse_body(apply_body_schema, req.body ?? {});
	res.json(await apply_review(review_id(req.params.id), body, admin.id));
});

admin_router.post('/review/:id/dismiss', async (req, res) => {
	const admin = require_user(req);
	res.json(await dismiss_review(review_id(req.params.id), admin.id));
});

admin_router.patch('/entities/:table/:id', async (req, res) => {
	const admin = require_user(req);
	const table = resolve_table(req.params.table);
	if (!table) throw new HttpError(404, 'unknown or non-editable table');
	if (!z.uuid().safeParse(req.params.id).success) throw new HttpError(400, 'invalid id');
	const values = parse_entity_patch(table, req.body);
	const events = new PendingEvents();
	const result = await db.transaction(async (tx) => {
		const entity_id = await resolve_redirect(tx, req.params.id);
		const change = await admin_update_entity(tx, table, entity_id, values, { admin_id: admin.id, events });
		return { table, id: entity_id, redirected_from: entity_id === req.params.id ? null : req.params.id, ...change };
	});
	events.flush();
	res.json(result);
});

admin_router.get('/users', async (req, res) => {
	res.json(await list_users(parse_query(users_query_schema, req.query)));
});

admin_router.patch('/users/:id', async (req, res) => {
	const admin = require_user(req);
	res.json(await update_user(user_id(req.params.id), parse_body(user_patch_schema, req.body), admin.id));
});

admin_router.post('/users/:id/revoke_sessions', async (req, res) => {
	const admin = require_user(req);
	await revoke_user_sessions(user_id(req.params.id), admin.id);
	res.status(204).end();
});

admin_router.delete('/users/:id', async (req, res) => {
	const admin = require_user(req);
	await admin_delete_user(user_id(req.params.id), admin.id);
	res.status(204).end();
});

admin_router.get('/tracks', async (req, res) => {
	res.json(await search_tracks(parse_query(tracks_query_schema, req.query)));
});

admin_router.post('/tracks/merge', async (req, res) => {
	const admin = require_user(req);
	res.json(await merge_tracks(parse_body(merge_tracks_schema, req.body), admin.id));
});

admin_router.post('/entities/merge', async (req, res) => {
	const admin = require_user(req);
	res.json(await merge_entities(parse_body(merge_entities_schema, req.body), admin.id));
});

admin_router.get('/tracks/:id', async (req, res) => {
	res.json(await track_detail(req.params.id));
});

/** Any uploaded artwork file, a track's or a playlist's (private ones included), for the dashboard's pages. */
admin_router.get('/artwork/:artwork_id', async (req, res) => {
	const file = artwork_path(req.params.artwork_id);
	if (file === null) throw new HttpError(400, 'invalid artwork id');
	await send_image_file(req, res, { id: req.params.artwork_id, file, subdir: ARTWORK_SUBDIR, type: 'image/jpeg' });
});

admin_router.get('/service_ids/:id', async (req, res) => {
	res.json(await service_ids_detail(req.params.id));
});

admin_router.post('/service_ids/batch', async (req, res) => {
	res.json(await service_ids_batch(parse_body(service_ids_batch_schema, req.body).ids));
});

admin_router.put('/tracks/:id/credits', async (req, res) => {
	const admin = require_user(req);
	res.json(await update_track_credits(req.params.id, parse_body(credits_body_schema, req.body), admin.id));
});

admin_router.get('/search/artists', async (req, res) => {
	res.json(await search_artists(parse_query(entity_search_schema, req.query)));
});

admin_router.get('/search/albums', async (req, res) => {
	res.json(await search_albums(parse_query(entity_search_schema, req.query)));
});

admin_router.delete('/media/:id', async (req, res) => {
	const admin = require_user(req);
	const id = id_param.safeParse(req.params.id);
	if (!id.success) throw new HttpError(400, 'invalid media id');
	res.json(await remove_media(id.data, admin.id));
});

admin_router.get('/backpack', async (req, res) => {
	res.json(await backpack_overview(parse_query(backpack_query_schema, req.query)));
});

admin_router.get('/tables', async (_req, res) => {
	res.json(await list_tables());
});

admin_router.get('/tables/:table/rows', async (req, res) => {
	res.set('Cache-Control', 'no-store').json(await list_rows(req.params.table, parse_query(rows_query_schema, req.query)));
});

// POST: a composite key doesn't fit a path, and a query string would put key values in access logs.
admin_router.post('/tables/:table/row', async (req, res) => {
	res.set('Cache-Control', 'no-store').json(await get_row(req.params.table, (req.body as { key?: unknown } | undefined)?.key));
});

admin_router.post('/tables/:table/preview', async (req, res) => {
	res.set('Cache-Control', 'no-store').json(await preview_row(req.params.table, (req.body as { key?: unknown } | undefined)?.key));
});

admin_router.patch('/tables/:table/rows', async (req, res) => {
	const admin = require_user(req);
	res.json(await update_row(req.params.table, parse_body(row_patch_schema, req.body), admin.id));
});

admin_router.post('/tables/:table/rows', async (req, res) => {
	const admin = require_user(req);
	res.status(201).json(await insert_row(req.params.table, parse_body(row_insert_schema, req.body), admin.id));
});

admin_router.post('/tables/:table/delete_preview', async (req, res) => {
	res.set('Cache-Control', 'no-store').json(await preview_delete(req.params.table, (req.body as { key?: unknown } | undefined)?.key));
});

admin_router.delete('/tables/:table/rows', async (req, res) => {
	const admin = require_user(req);
	await delete_row(req.params.table, (req.body as { key?: unknown } | undefined)?.key, admin.id);
	res.status(204).end();
});

admin_router.get('/audit', async (req, res) => {
	res.json(await list_audit(parse_query(audit_query_schema, req.query)));
});

admin_router.get('/audit/:id/undo', async (req, res) => {
	res.set('Cache-Control', 'no-store').json(await undo_preview(audit_id(req.params.id)));
});

admin_router.post('/audit/:id/undo', async (req, res) => {
	const admin = require_user(req);
	res.json(await undo_entry(audit_id(req.params.id), admin.id));
});

admin_router.get('/jobs', async (_req, res) => {
	res.set('Cache-Control', 'no-store').json({ jobs: await list_jobs() });
});

admin_router.patch('/jobs/:name', async (req, res) => {
	const admin = require_user(req);
	await update_job(job_name(req.params.name), parse_body(job_patch_schema, req.body), admin.id);
	res.status(204).end();
});

admin_router.post('/jobs/:name/run', async (req, res) => {
	const admin = require_user(req);
	await run_job_now(job_name(req.params.name), admin.id);
	res.status(202).end();
});

admin_router.get('/job_failures', async (req, res) => {
	res.set('Cache-Control', 'no-store').json({ groups: await list_failures(parse_query(failures_query_schema, req.query)) });
});

admin_router.post('/job_failures/dismiss', async (req, res) => {
	const admin = require_user(req);
	res.json(await dismiss_failures(parse_body(failure_group_schema, req.body), admin.id));
});

admin_router.post('/job_failures/retry', async (req, res) => {
	const admin = require_user(req);
	res.json(await retry_failures(parse_body(failure_group_schema, req.body), admin.id));
});

const host_audit_schema = z.object({
	op: z.string().regex(/^[a-z-]{1,32}$/u),
	args: z.record(z.string(), z.unknown()).default({}),
	run_id: z.string().regex(/^[0-9a-f]{16}$/u).nullable(),
	/** What the agent answered: accepted, or the refusal. */
	outcome: z.string().max(300)
});

/** The dashboard records every host operation it asked the host agent for (the agent logs them too, to journald). */
admin_router.post('/audit/host', async (req, res) => {
	const admin = require_user(req);
	const body = parse_body(host_audit_schema, req.body);
	await db.transaction(tx => write_audit(tx, { action: `host_${body.op.replace(/-/gu, '_')}`.slice(0, 32), actor: 'admin', actor_user_id: admin.id, entity_table: null, entity_id: body.run_id, details: body }));
	res.status(204).end();
});

function storage_kind(raw: string): StorageKind {
	if (!is_storage_kind(raw)) throw new HttpError(404, 'unknown storage kind');
	return raw;
}
const storage_files_schema = z.object({ files: z.array(z.string().max(80)).min(1).max(1000) });

/** Disk, folders, bucket and orphan counts (a scan is reused for 10 minutes; `?refresh=1` rescans). */
admin_router.get('/storage', async (req, res) => {
	res.json(await storage_summary(req.query.refresh === '1'));
});

admin_router.get('/storage/:kind/orphans', async (req, res) => {
	const q = parse_query(z.object({ page: z.coerce.number().int().min(1).default(1), limit: z.coerce.number().int().min(1).max(500).default(100) }), req.query);
	res.json(await storage_orphans(storage_kind(req.params.kind), q));
});

admin_router.post('/storage/:kind/orphans/delete', async (req, res) => {
	const admin = require_user(req);
	res.json(await delete_orphan_files(storage_kind(req.params.kind), parse_body(storage_files_schema, req.body).files, admin.id));
});

admin_router.post('/storage/:kind/missing/fix', async (req, res) => {
	const admin = require_user(req);
	res.json(await fix_missing(storage_kind(req.params.kind), parse_body(storage_files_schema, req.body).files, admin.id));
});

admin_router.get('/database', async (_req, res) => {
	res.json(await database_overview());
});

admin_router.get('/database/statements', async (req, res) => {
	const { order } = parse_query(z.object({ order: z.enum(['total', 'mean', 'calls']).default('total') }), req.query);
	res.json(await slow_statements(order));
});

admin_router.post('/database/statements/reset', async (req, res) => {
	await reset_statements(require_user(req).id);
	res.status(204).end();
});

admin_router.get('/database/activity', async (_req, res) => {
	res.json({ sessions: await activity() });
});

admin_router.post('/database/sessions/:pid/:mode', async (req, res) => {
	const pid = Number(req.params.pid);
	if (!Number.isInteger(pid) || pid <= 0) throw new HttpError(400, 'invalid pid');
	if (req.params.mode !== 'cancel' && req.params.mode !== 'terminate') throw new HttpError(404, 'unknown action');
	res.json(await signal_backend(pid, req.params.mode, require_user(req).id));
});

admin_router.post('/database/tables/:table/vacuum', async (req, res) => {
	res.json(await vacuum_table(req.params.table, require_user(req).id));
});

/** The SQL console: one read-only statement as the console role (secret columns withheld), audited. */
admin_router.post('/sql', async (req, res) => {
	res.json(await run_console_query(parse_body(console_query_schema, req.body), require_user(req).id));
});

admin_router.get('/sql/saved', async (_req, res) => {
	res.json({ queries: await list_saved_queries() });
});

admin_router.post('/sql/saved', async (req, res) => {
	res.status(201).json(await save_query(parse_body(saved_query_schema, req.body), require_user(req).id));
});

function saved_id(raw: string): number {
	const id = Number(raw);
	if (!Number.isInteger(id) || id <= 0) throw new HttpError(400, 'invalid id');
	return id;
}

admin_router.put('/sql/saved/:id', async (req, res) => {
	res.json(await save_query(parse_body(saved_query_schema, req.body), require_user(req).id, saved_id(req.params.id)));
});

admin_router.delete('/sql/saved/:id', async (req, res) => {
	await delete_saved_query(saved_id(req.params.id));
	res.status(204).end();
});

function user_id_param(raw: string): string {
	if (!z.uuid().safeParse(raw).success) throw new HttpError(400, 'invalid user id');
	return raw;
}

admin_router.get('/users/:id/overview', async (req, res) => {
	res.json(await user_overview(user_id_param(req.params.id)));
});

admin_router.get('/users/:id/delete_preview', async (req, res) => {
	res.json(await delete_preview(user_id_param(req.params.id)));
});

const user_action_schema = z.object({
	action: z.enum(['send_verification', 'send_reset', 'revoke_session', 'start_export']),
	session_family: z.uuid().optional()
});

admin_router.post('/users/:id/actions', async (req, res) => {
	const body = parse_body(user_action_schema, req.body);
	res.json(await user_action(user_id_param(req.params.id), body.action, require_user(req).id, body.session_family));
});

admin_router.get('/playlists', async (req, res) => {
	res.json(await list_playlists(parse_query(playlists_query_schema, req.query)));
});

admin_router.get('/playlists/:id', async (req, res) => {
	if (!z.uuid().safeParse(req.params.id).success) throw new HttpError(400, 'invalid playlist id');
	res.json(await playlist_detail(req.params.id));
});

admin_router.post('/playlists/:id/repair', async (req, res) => {
	if (!z.uuid().safeParse(req.params.id).success) throw new HttpError(400, 'invalid playlist id');
	const { repair } = parse_body(z.object({ repair: z.enum(['drop_dead_rules', 'resync']) }), req.body);
	res.json(await repair_playlist(req.params.id, repair, require_user(req).id));
});

admin_router.get('/analytics/usage', async (req, res) => {
	const { days } = parse_query(usage_query_schema, req.query);
	res.json(await usage(days));
});

admin_router.get('/analytics/catalog', async (req, res) => {
	const { days } = parse_query(usage_query_schema, req.query);
	res.json(await catalog_growth(days));
});

admin_router.get('/analytics/top', async (req, res) => {
	const { period, limit } = parse_query(top_query_schema, req.query);
	res.json(await top_charts(period, limit));
});

admin_router.get('/analytics/clients', async (req, res) => {
	res.json(await client_health(parse_query(health_query_schema, req.query).day));
});

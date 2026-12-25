import { readdir, rm, stat, statfs } from 'node:fs/promises';
import path from 'node:path';
import { sql } from 'drizzle-orm';
import { config } from '../../config';
import { db } from '../../db';
import type { Tx } from '../../db';
import { write_audit } from '../../core/audit';
import { HttpError } from '../../core/http';
import { logger } from '../../core/log';
import { delete_remote_media, list_remote_media } from '../media/remote';
import type { RemoteObject } from '../media/remote';

const log = logger('storage');

const DAY_MS = 86_400_000;
/** Files and rows younger than this are left out of the orphan lists: an upload writes its file before its row. */
const GRACE_MS = DAY_MS;
const CACHE_MS = 10 * 60_000;
const GROWTH_DAYS = 30;

/**
 * Every kind of file the API keeps under MEDIA_DIR (and mirrors in the media bucket at the same keys), with the rows
 * that point at it. `refs` selects every referenced file name; `missing` fixes a row whose file is gone.
 */
export const STORAGE_KINDS = {
	audio: {
		label: 'Audio',
		dir: '',
		file_re: /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.[a-z0-9]{2,5}$/u,
		refs: sql`select resource_id as file, min(created_at) as created_at from media_table group by resource_id`,
		fix: 'delete the media rows (clients fall back to other sources)'
	},
	artwork: {
		label: 'Artwork',
		dir: 'artwork',
		file_re: /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.jpg$/u,
		refs: sql`select artwork_id as file, min(created_at) as created_at from (
			select artwork_id, created_at from tracks_table where artwork_id is not null
			union all select artwork_id, created_at from playlists_table where artwork_id is not null
			union all select artwork_id, created_at from custom_albums_table where artwork_id is not null) a group by artwork_id`,
		fix: 'clear the artwork'
	},
	avatars: {
		label: 'Avatars',
		dir: 'avatars',
		file_re: /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.webp$/u,
		refs: sql`select avatar_id as file, min(created_at) as created_at from users_table where avatar_id is not null group by avatar_id`,
		fix: 'clear the avatar'
	},
	animated: {
		label: 'Animated covers',
		dir: 'animated_artwork',
		file_re: /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.mp4$/u,
		refs: sql`select file, min(created_at) as created_at from (
			select square_id as file, modified_at as created_at from album_animated_artwork_table where square_id is not null
			union all select tall_id, modified_at from album_animated_artwork_table where tall_id is not null
			union all select file_id, created_at from track_animated_artwork_table) a group by file`,
		fix: 'look the cover up again (a track\'s uploaded one is removed)'
	}
} as const;
export type StorageKind = keyof typeof STORAGE_KINDS;

export function is_storage_kind(v: string): v is StorageKind {
	return Object.hasOwn(STORAGE_KINDS, v);
}

interface FileInfo { size: number; modified_at: number }

interface KindScan {
	local: Map<string, FileInfo>;
	remote: Map<string, FileInfo>;
	refs: Map<string, number>;
}

interface Scan {
	at: number;
	kinds: Record<StorageKind, KindScan>;
	/** Bucket objects under no known kind (scripts, stray uploads). */
	remote_other: { key: string; size: number }[];
	remote_error: string | null;
	remote_configured: boolean;
}

let cached: Scan | null = null;
let scanning: Promise<Scan> | null = null;

async function list_dir(dir: string, file_re: RegExp): Promise<Map<string, FileInfo>> {
	const out = new Map<string, FileInfo>();
	let names: string[];
	try {
		names = (await readdir(dir, { withFileTypes: true })).filter(d => d.isFile() && file_re.test(d.name)).map(d => d.name);
	} catch (err) {
		if ((err as NodeJS.ErrnoException).code === 'ENOENT') return out;
		throw err;
	}
	for (let i = 0; i < names.length; i += 64) {
		await Promise.all(names.slice(i, i + 64).map(async (name) => {
			try {
				const s = await stat(path.join(dir, name));
				out.set(name, { size: s.size, modified_at: s.mtimeMs });
			} catch {
				// Removed while listing.
			}
		}));
	}
	return out;
}

/** The kind and file name of a bucket key, or null when it's no file of ours. */
function kind_of_key(key: string): [StorageKind, string] | null {
	const slash = key.indexOf('/');
	const dir = slash === -1 ? '' : key.slice(0, slash);
	const name = slash === -1 ? key : key.slice(slash + 1);
	for (const [kind, spec] of Object.entries(STORAGE_KINDS) as [StorageKind, typeof STORAGE_KINDS[StorageKind]][]) {
		if (spec.dir === dir && spec.file_re.test(name)) return [kind, name];
	}
	return null;
}

async function run_scan(): Promise<Scan> {
	const started = Date.now();
	let remote: RemoteObject[] | null = null;
	let remote_error: string | null = null;
	try {
		remote = await list_remote_media();
	} catch (err) {
		remote_error = err instanceof Error ? err.message : String(err);
		log.warn('could not list the media bucket', { error: remote_error });
	}
	const kinds = {} as Record<StorageKind, KindScan>;
	for (const [kind, spec] of Object.entries(STORAGE_KINDS) as [StorageKind, typeof STORAGE_KINDS[StorageKind]][]) {
		const rows = await db.execute<{ file: string; created_at: Date | string }>(spec.refs, 'objects');
		kinds[kind] = {
			local: await list_dir(path.join(config.MEDIA_DIR, spec.dir), spec.file_re),
			remote: new Map(),
			refs: new Map(rows.map(r => [r.file, new Date(r.created_at).getTime()]))
		};
	}
	const remote_other: Scan['remote_other'] = [];
	for (const o of remote ?? []) {
		const k = kind_of_key(o.key);
		if (k) kinds[k[0]].remote.set(k[1], { size: o.size, modified_at: o.modified_at.getTime() });
		else remote_other.push({ key: o.key, size: o.size });
	}
	log.info('storage scan', { ms: Date.now() - started, remote_objects: remote?.length ?? null });
	return { at: Date.now(), kinds, remote_other, remote_error, remote_configured: remote !== null || remote_error !== null };
}

/** The last scan when it's under 10 minutes old (or `refresh`); one scan runs at a time. */
async function scan(refresh = false): Promise<Scan> {
	if (!refresh && cached && Date.now() - cached.at < CACHE_MS) return cached;
	scanning ??= run_scan().then((s) => {
		cached = s;
		return s;
	}).finally(() => {
		scanning = null;
	});
	return scanning;
}

async function dir_bytes(dir: string, depth = 2): Promise<{ bytes: number; files: number }> {
	let bytes = 0;
	let files = 0;
	let entries;
	try {
		entries = await readdir(dir, { withFileTypes: true });
	} catch {
		return { bytes, files };
	}
	for (const e of entries) {
		const full = path.join(dir, e.name);
		if (e.isDirectory() && depth > 0) {
			const sub = await dir_bytes(full, depth - 1);
			bytes += sub.bytes;
			files += sub.files;
		} else if (e.isFile()) {
			try {
				bytes += (await stat(full)).size;
				files++;
			} catch {
				// Gone.
			}
		}
	}
	return { bytes, files };
}

const sum = (m: Map<string, FileInfo>) => [...m.values()].reduce((a, f) => a + f.size, 0);

/** Orphans of one kind: files (here or in the bucket) no row names, and rows whose file is in neither place. */
function orphans_of(s: Scan, kind: StorageKind, now = Date.now()) {
	const k = s.kinds[kind];
	const files: { file: string; where: ('local' | 'remote')[]; size: number; modified_at: number }[] = [];
	for (const name of new Set([...k.local.keys(), ...k.remote.keys()])) {
		if (k.refs.has(name)) continue;
		const l = k.local.get(name);
		const r = k.remote.get(name);
		const modified_at = Math.max(l?.modified_at ?? 0, r?.modified_at ?? 0);
		if (now - modified_at < GRACE_MS) continue;
		files.push({ file: name, where: [...(l ? ['local' as const] : []), ...(r ? ['remote' as const] : [])], size: Math.max(l?.size ?? 0, r?.size ?? 0), modified_at });
	}
	// Without a readable bucket, a file that isn't here may well be there: no row counts as missing then. That includes
	// a bucket that serves media (MEDIA_PUBLIC_URL) but has no credentials here to list it.
	const can_tell_missing = !s.remote_error && (s.remote_configured || !config.MEDIA_PUBLIC_URL);
	const missing = can_tell_missing
		? [...k.refs].filter(([name, created]) => !k.local.has(name) && !k.remote.has(name) && now - created >= GRACE_MS).map(([file, created_at]) => ({ file, created_at }))
		: [];
	files.sort((a, b) => b.size - a.size);
	return { files, missing, can_tell_missing };
}

export async function storage_summary(refresh = false) {
	const s = await scan(refresh);
	const now = Date.now();
	const growth_from = now - GROWTH_DAYS * DAY_MS;
	const days = new Map<string, Record<StorageKind, number>>();
	const kinds = (Object.keys(STORAGE_KINDS) as StorageKind[]).map((kind) => {
		const k = s.kinds[kind];
		// Where each file is: a moved file is only in the bucket; one not moved yet only here.
		const both = [...k.local.keys()].filter(n => k.remote.has(n)).length;
		const all = new Map([...k.remote, ...k.local]);
		for (const f of all.values()) {
			if (f.modified_at < growth_from) continue;
			const day = new Date(f.modified_at).toISOString().slice(0, 10);
			const row = days.get(day) ?? Object.fromEntries(Object.keys(STORAGE_KINDS).map(x => [x, 0])) as Record<StorageKind, number>;
			row[kind] += f.size;
			days.set(day, row);
		}
		const o = orphans_of(s, kind, now);
		return {
			kind, label: STORAGE_KINDS[kind].label, fix: STORAGE_KINDS[kind].fix,
			local: { files: k.local.size, bytes: sum(k.local) },
			remote: { files: k.remote.size, bytes: sum(k.remote) },
			both, referenced: k.refs.size,
			orphan_files: o.files.length, orphan_bytes: o.files.reduce((a, f) => a + f.size, 0), missing: o.missing.length, can_tell_missing: o.can_tell_missing
		};
	});
	const growth = [];
	for (let t = now - (GROWTH_DAYS - 1) * DAY_MS; t <= now; t += DAY_MS) {
		const day = new Date(t).toISOString().slice(0, 10);
		growth.push({ day, ...(days.get(day) ?? Object.fromEntries(Object.keys(STORAGE_KINDS).map(x => [x, 0])) as Record<StorageKind, number>) });
	}
	const [fs, folders, db_size] = await Promise.all([
		statfs(config.MEDIA_DIR).then(f => ({ total: f.blocks * f.bsize, free: f.bavail * f.bsize })).catch(() => null),
		Promise.all([
			['media', config.MEDIA_DIR], ['incoming uploads', path.join(config.MEDIA_DIR, '.incoming')], ['data exports', path.join(config.MEDIA_DIR, '.exports')],
			['analyzer temp', config.ANALYZER_TMP_DIR], ['logs', config.LOG_DIR], ['backups', config.BACKUP_DIR]
		].filter(([, dir]) => dir).map(async ([name, dir]) => ({ name, path: dir, ...await dir_bytes(dir) }))),
		db.execute<{ bytes: string }>(sql`select pg_database_size(current_database())::text as bytes`, 'objects').then(r => Number(r[0]?.bytes ?? 0))
	]);
	return {
		scanned_at: new Date(s.at).toISOString(), scan_age_s: Math.round((now - s.at) / 1000),
		disk: fs, folders, database_bytes: db_size, kinds, growth,
		remote: { configured: s.remote_configured, error: s.remote_error, other: { files: s.remote_other.length, bytes: s.remote_other.reduce((a, o) => a + o.size, 0) } }
	};
}

export async function storage_orphans(kind: StorageKind, { page = 1, limit = 100 }: { page?: number; limit?: number } = {}) {
	const s = await scan();
	const o = orphans_of(s, kind);
	const offset = (page - 1) * limit;
	return {
		kind, scanned_at: new Date(s.at).toISOString(), can_tell_missing: o.can_tell_missing, remote_error: s.remote_error,
		files: { total: o.files.length, bytes: o.files.reduce((a, f) => a + f.size, 0), items: o.files.slice(offset, offset + limit) },
		missing: { total: o.missing.length, items: o.missing.slice(offset, offset + limit) },
		fix: STORAGE_KINDS[kind].fix
	};
}

/** Is `file` still named by a row? Asked again right before deleting, so a file adopted since the scan stays. */
async function referenced(tx: Tx, kind: StorageKind, file: string): Promise<boolean> {
	const rows = await tx.execute<{ n: number }>(sql`select count(*)::int as n from (${STORAGE_KINDS[kind].refs}) r where r.file = ${file}`, 'objects');
	return (rows[0]?.n ?? 0) > 0;
}

/**
 * Deletes orphan files (here and in the bucket). Each must be an orphan in the last scan and still unreferenced now,
 * and older than a day. Not undoable: the audit entry lists what went.
 */
export async function delete_orphan_files(kind: StorageKind, files: string[], admin_id: string) {
	const spec = STORAGE_KINDS[kind];
	if (files.length === 0 || files.length > 1000) throw new HttpError(400, 'pass 1 to 1000 files');
	if (files.some(f => !spec.file_re.test(f))) throw new HttpError(400, 'invalid file name');
	const s = await scan();
	const orphans = new Map(orphans_of(s, kind).files.map(f => [f.file, f]));
	const deleted: { file: string; size: number }[] = [];
	const skipped: string[] = [];
	await db.transaction(async (tx) => {
		// Uploads lock nothing we could take; this serializes concurrent cleanups.
		await tx.execute(sql`select pg_advisory_xact_lock(hashtext('storage_cleanup'))`, 'objects');
		for (const file of files) {
			const o = orphans.get(file);
			if (!o || await referenced(tx, kind, file)) {
				skipped.push(file);
				continue;
			}
			deleted.push({ file, size: o.size });
		}
		await write_audit(tx, {
			action: 'storage_cleanup', actor: 'admin', actor_user_id: admin_id, entity_table: null, entity_id: kind,
			details: { kind, files: deleted.map(d => d.file), bytes: deleted.reduce((a, d) => a + d.size, 0), skipped }
		});
	});
	const keys = deleted.map(d => (spec.dir ? `${spec.dir}/${d.file}` : d.file));
	for (const d of deleted) await rm(path.join(config.MEDIA_DIR, spec.dir, d.file), { force: true }).catch((err: unknown) => log.warn('could not remove orphan file', { file: d.file, err }));
	await delete_remote_media(keys);
	for (const d of deleted) {
		s.kinds[kind].local.delete(d.file);
		s.kinds[kind].remote.delete(d.file);
	}
	return { deleted: deleted.length, bytes: deleted.reduce((a, d) => a + d.size, 0), skipped };
}

/**
 * Fixes rows whose file is gone everywhere: media rows are deleted, artwork and avatars cleared, animated covers looked
 * up again. Each change is audited like a table edit or delete, so it can be undone from the audit log.
 */
export async function fix_missing(kind: StorageKind, files: string[], admin_id: string) {
	const spec = STORAGE_KINDS[kind];
	if (files.length === 0 || files.length > 1000) throw new HttpError(400, 'pass 1 to 1000 files');
	if (files.some(f => !spec.file_re.test(f))) throw new HttpError(400, 'invalid file name');
	const s = await scan();
	const o = orphans_of(s, kind);
	if (!o.can_tell_missing) throw new HttpError(409, 'the media bucket could not be listed, so missing files can\'t be told apart from moved ones');
	const missing = new Set(o.missing.map(m => m.file));
	const wanted = files.filter(f => missing.has(f));
	let changed = 0;
	await db.transaction(async (tx) => {
		const audit = (action: 'admin_table_edit' | 'admin_table_delete', table: string, key: Record<string, unknown>, undo: Record<string, unknown>, details: Record<string, unknown>) =>
			write_audit(tx, { action, actor: 'admin', actor_user_id: admin_id, entity_table: table, entity_id: Object.values(key).map(String).join(','), details: { ...details, key, reason: 'file missing' }, undo: { table, key, ...undo } });
		for (const file of wanted) {
			// Present again since the scan (a restore, a slow move)? Leave it.
			const back = await stat(path.join(config.MEDIA_DIR, spec.dir, file)).then(() => true, () => false);
			if (back) continue;
			if (kind === 'audio') {
				const rows = await tx.execute(sql`delete from media_table where resource_id = ${file} returning *`, 'objects');
				for (const row of rows) {
					await audit('admin_table_delete', 'media_table', { id: row.id }, { row: JSON.parse(JSON.stringify(row)) as unknown }, {});
					changed++;
				}
			} else if (kind === 'animated') {
				// The job reuses a stored file while its source is unchanged: forgetting the source makes it download again.
				const rows = await tx.execute<{ album_id: string; next_check_at: Date | null; square_source: string | null; tall_source: string | null }>(sql`
					update album_animated_artwork_table w set next_check_at = now(), modified_at = now(),
						square_source = case when w.square_id = ${file} then null else w.square_source end,
						tall_source = case when w.tall_id = ${file} then null else w.tall_source end
					from (select album_id, next_check_at, square_source, tall_source from album_animated_artwork_table where square_id = ${file} or tall_id = ${file} for update) old
					where w.album_id = old.album_id returning w.album_id, old.next_check_at, old.square_source, old.tall_source`, 'objects');
				for (const r of rows) {
					const { album_id, ...before } = r;
					await audit('admin_table_edit', 'album_animated_artwork_table', { album_id }, { values: before }, { changes: { next_check_at: 'now', source: null } });
					changed++;
				}
				// A track's upload can't be fetched again: its row goes, so the album's cover shows.
				const uploads = await tx.execute(sql`delete from track_animated_artwork_table where file_id = ${file} returning *`, 'objects');
				for (const row of uploads) {
					await audit('admin_table_delete', 'track_animated_artwork_table', { track_id: row.track_id }, { row: JSON.parse(JSON.stringify(row)) as unknown }, {});
					changed++;
				}
			} else {
				const tables = kind === 'avatars' ? [['users_table', 'avatar_id']] : [['tracks_table', 'artwork_id'], ['playlists_table', 'artwork_id']];
				if (kind === 'artwork') {
					// A custom album's cover is also one of its thumbnails.
					const albums = await tx.execute<{ album_id: string }>(sql`update custom_albums_table set artwork_id = null, modified_at = now()
						where artwork_id = ${file} returning album_id`, 'objects');
					for (const r of albums) {
						await tx.execute(sql`delete from thumbnails_table where id = ${r.album_id} and url like ${`%/album_artwork/${file}`}`);
						await audit('admin_table_edit', 'custom_albums_table', { album_id: r.album_id }, { values: { artwork_id: file } }, { changes: { artwork_id: null } });
						changed++;
					}
				}
				for (const [table, column] of tables) {
					const rows = await tx.execute<{ id: string }>(sql`update ${sql.identifier(table)} set ${sql.identifier(column)} = null, modified_at = now()
						where ${sql.identifier(column)} = ${file} returning id`, 'objects');
					for (const r of rows) {
						await audit('admin_table_edit', table, { id: r.id }, { values: { [column]: file } }, { changes: { [column]: null } });
						changed++;
					}
				}
			}
		}
	});
	for (const f of wanted) s.kinds[kind].refs.delete(f);
	return { changed, skipped: files.length - wanted.length };
}

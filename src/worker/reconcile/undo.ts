import { sql } from 'drizzle-orm';
import type { Tx } from '../../db';
import { HttpError } from '../../core/http';
import { REF_TABLES } from './composite';
import type { RefTableSpec, Row } from './composite';
import { ENTITY_TABLES } from './apply';

/** What `apply_merge` records in the audit log's `undo`. */
export interface MergeUndo {
	loser_service_ids: Row;
	survivor_service_ids_filled: string[];
	survivor_youtube_id_before?: string | null;
	loser_entity: Row | null;
	survivor_entity_before: Row | null;
	redirects_rewritten: string[];
	redirect_added: string;
	tables: Record<string, { repointed: Row[]; deleted: Row[]; updated: { key: Row; before: Row }[] }[]>;
	credit_overrides: { user_id: string; track_id: string; artist_ids: string[] }[];
}

export interface MergeDetails { survivor: string; loser: string; kind: 'track' | 'album' | 'artist' | 'unknown'; dropped?: Record<string, string> }

const id = (name: string) => sql.identifier(name);

/** JSON-safe values: Buffers (bytea) as Postgres hex strings, so `jsonb_populate_record` reads them back. */
function plain(row: Row): Row {
	return Object.fromEntries(Object.entries(row).map(([k, v]) => {
		if (Buffer.isBuffer(v)) return [k, `\\x${v.toString('hex')}`];
		if (v && typeof v === 'object' && (v as { type?: unknown }).type === 'Buffer' && Array.isArray((v as { data?: unknown }).data)) {
			return [k, `\\x${Buffer.from((v as { data: number[] }).data).toString('hex')}`];
		}
		return [k, v];
	}));
}

const columns_cache = new Map<string, string[]>();
/** The table's writable columns (generated ones can't be inserted). */
async function writable_columns(tx: Tx, table: string): Promise<string[]> {
	const cached = columns_cache.get(table);
	if (cached) return cached;
	const rows = await tx.execute<{ column_name: string }>(sql`
		select column_name from information_schema.columns
		where table_schema = current_schema() and table_name = ${table} and is_generated = 'NEVER'
		order by ordinal_position`, 'objects');
	const cols = rows.map(r => r.column_name);
	columns_cache.set(table, cols);
	return cols;
}

/** Inserts a row as it was, each value cast to its column's type by Postgres. */
export async function insert_row(tx: Tx, table: string, row: Row) {
	const cols = (await writable_columns(tx, table)).filter(c => Object.hasOwn(row, c));
	const list = sql.join(cols.map(id), sql`, `);
	await tx.execute(sql`insert into ${id(table)} (${list}) overriding system value
		select ${list} from jsonb_populate_record(null::${id(table)}, ${JSON.stringify(plain(row))}::jsonb)`, 'objects');
}

/** Sets `values` on the row matching `key`, typed the same way. */
export async function update_row(tx: Tx, table: string, key: Row, values: Row) {
	const cols = Object.keys(values);
	if (cols.length === 0) return;
	const list = sql.join(cols.map(id), sql`, `);
	const where = sql.join(Object.entries(key).map(([k, v]) => sql`${id(k)} = ${v}`), sql` and `);
	await tx.execute(sql`update ${id(table)} set (${list}) = (
		select ${list} from jsonb_populate_record(null::${id(table)}, ${JSON.stringify(plain(values))}::jsonb)) where ${where}`, 'objects');
}

/** Which spec of `table` a recorded row belongs to: the one whose reference column held the loser. */
function spec_for(specs: RefTableSpec[], row: Row, loser: string): RefTableSpec {
	if (specs.length === 1) return specs[0];
	const match = specs.filter(s => row[s.ref_col] === loser);
	if (match.length !== 1) throw new HttpError(409, `cannot tell which column of ${specs[0].table} pointed at the merged entity`);
	return match[0];
}

/**
 * Reverts `apply_merge`: the loser's service ids and row come back, the survivor's filled columns are emptied, rows
 * moved to the survivor point at the loser again, rows dropped on collision are restored, redirects are rewound.
 * Conflict records that followed the loser stay with the survivor.
 */
export async function undo_merge(tx: Tx, details: MergeDetails, undo: MergeUndo) {
	const { survivor, loser, kind } = details;
	const now = new Date();

	// 1. The survivor gives back what it took, so the loser's unique ids are free again.
	const cleared: Row = Object.fromEntries(undo.survivor_service_ids_filled.map(c => [c, null]));
	if (undo.survivor_youtube_id_before !== undefined) cleared.youtube_id = undo.survivor_youtube_id_before;
	if (Object.keys(cleared).length > 0) await update_row(tx, 'service_ids_table', { illusi_id: survivor }, { ...cleared, modified_at: now });
	if (kind === 'track') {
		const kept = undo.survivor_youtube_id_before ?? details.dropped?.youtube_id;
		const repointed = new Set((undo.tables.track_youtube_ids_table ?? []).flatMap(t => t.repointed.map(r => r.youtube_id)));
		if (kept && !repointed.has(kept)) await tx.execute(sql`delete from track_youtube_ids_table where track_id = ${survivor} and youtube_id = ${kept}`, 'objects');
	}

	// 2. The loser exists again, before anything points at it.
	await insert_row(tx, 'service_ids_table', { ...undo.loser_service_ids, modified_at: now });
	if (kind !== 'unknown' && undo.loser_entity) {
		await insert_row(tx, ENTITY_TABLES[kind], { ...undo.loser_entity, modified_at: now });
		if (undo.survivor_entity_before) await update_row(tx, ENTITY_TABLES[kind], { id: survivor }, { ...undo.survivor_entity_before, modified_at: now });
	}

	// 3. References.
	if (kind !== 'unknown') {
		for (const [table, entries] of Object.entries(undo.tables)) {
			const specs = REF_TABLES[kind].filter(s => s.table === table);
			if (specs.length === 0) throw new HttpError(409, `unexpected table in undo data: ${table}`);
			for (const entry of entries) {
				for (const u of entry.updated) await update_row(tx, table, u.key, u.before);
				for (const key of entry.repointed) {
					const spec = spec_for(specs, key, loser);
					// The key as it is now: a reference column in the key moved to the survivor with the row.
					const now_key = Object.fromEntries(Object.entries(key).map(([k, v]) => [k, k === spec.ref_col ? survivor : v]));
					const set: Row = spec.has_modified_at ? { [spec.ref_col]: loser, modified_at: now } : { [spec.ref_col]: loser };
					await update_row(tx, table, now_key, set);
				}
				for (const row of entry.deleted) await insert_row(tx, table, row);
			}
		}
	}

	// 4. Users' own credits, then redirects.
	for (const o of undo.credit_overrides) {
		await tx.execute(sql`update user_tracks_table set artist_ids = ${sql`${`{${o.artist_ids.join(',')}}`}::uuid[]`}, modified_at = ${now}
			where user_id = ${o.user_id} and track_id = ${o.track_id}`, 'objects');
	}
	await tx.execute(sql`delete from illusi_id_redirects_table where old_id = ${undo.redirect_added}`, 'objects');
	if (undo.redirects_rewritten.length > 0) {
		await tx.execute(sql`update illusi_id_redirects_table set new_id = ${loser}
			where old_id in (${sql.join(undo.redirects_rewritten.map(r => sql`${r}`), sql`, `)})`, 'objects');
	}
}

import { readdir } from 'node:fs/promises';
import path from 'node:path';
import { sql } from 'drizzle-orm';
import { create_pool, db } from '../../db';
import { write_audit } from '../../core/audit';
import { HttpError } from '../../core/http';

type Row = Record<string, unknown>;
const q = <T extends Row>(query: ReturnType<typeof sql>) => db.execute<T>(query, 'objects');

/** Is pg_stat_statements loaded (shared_preload_libraries) and created here? */
async function statements_available(): Promise<boolean> {
	try {
		await q(sql`select 1 from pg_stat_statements limit 1`);
		return true;
	} catch {
		return false;
	}
}

/**
 * The database at a glance: size, cache hit rate, transaction id age, connections by state, every table with its
 * sizes, dead rows and maintenance times, indexes no query uses, and the migrations applied against those shipped.
 */
export async function database_overview() {
	const [[overview], connections, tables, unused_indexes, migrations, statements] = await Promise.all([
		q<{ size: string; max_connections: number; cache_hit: number | null; xid_age: number; version: string; started_at: string; stats_reset: string | null }>(sql`
			select pg_database_size(current_database())::text as size,
				current_setting('max_connections')::int as max_connections,
				round(100 * blks_hit::numeric / nullif(blks_hit + blks_read, 0), 2)::float as cache_hit,
				age(datfrozenxid) as xid_age, version(), pg_postmaster_start_time() as started_at, d.stats_reset
			from pg_stat_database d join pg_database p on p.oid = d.datid where d.datname = current_database()`),
		q<{ state: string; n: number }>(sql`
			select coalesce(state, 'background') as state, count(*)::int as n from pg_stat_activity where datname = current_database() group by 1 order by 2 desc`),
		q(sql`
			select c.relname as name, c.reltuples::bigint as rows_estimate,
				pg_total_relation_size(c.oid)::text as total_bytes, pg_relation_size(c.oid)::text as table_bytes,
				pg_indexes_size(c.oid)::text as index_bytes, coalesce(pg_total_relation_size(c.reltoastrelid), 0)::text as toast_bytes,
				s.n_live_tup as live, s.n_dead_tup as dead, s.seq_scan, s.idx_scan, s.n_mod_since_analyze as modified_since_analyze,
				greatest(s.last_vacuum, s.last_autovacuum) as last_vacuum, greatest(s.last_analyze, s.last_autoanalyze) as last_analyze,
				c.relpersistence = 'u' as unlogged, c.relrowsecurity as rls
			from pg_class c join pg_namespace n on n.oid = c.relnamespace left join pg_stat_user_tables s on s.relid = c.oid
			where n.nspname = 'public' and c.relkind in ('r', 'p') order by pg_total_relation_size(c.oid) desc`),
		q(sql`
			select s.relname as table, s.indexrelname as index, pg_relation_size(s.indexrelid)::text as bytes, s.idx_scan as scans
			from pg_stat_user_indexes s join pg_index i on i.indexrelid = s.indexrelid
			where s.idx_scan = 0 and not i.indisunique and not i.indisprimary and pg_relation_size(s.indexrelid) > 1024 * 1024
			order by pg_relation_size(s.indexrelid) desc limit 30`),
		migration_state(),
		statements_available()
	]);
	return { ...overview, size: Number(overview.size), connections, tables, unused_indexes, migrations, statements_available: statements };
}

async function migration_state() {
	const applied = await q<{ name: string | null; created_at: string; applied_at: string | null }>(sql`
		select name, created_at::text, applied_at from drizzle.__drizzle_migrations order by id`).catch(() => []);
	let shipped: string[] = [];
	try {
		shipped = (await readdir(path.resolve(process.env.MIGRATIONS_DIR ?? 'drizzle'), { withFileTypes: true })).filter(d => d.isDirectory()).map(d => d.name).sort();
	} catch {
		// Not shipped with this build.
	}
	const applied_names = new Set(applied.map(a => a.name));
	return {
		applied: applied.length,
		latest: applied.at(-1) ?? null,
		recent: applied.slice(-8).reverse(),
		shipped: shipped.length,
		pending: shipped.filter(s => !applied_names.has(s))
	};
}

/** The statements taking the most time in total since the last reset (pg_stat_statements). */
export async function slow_statements(order: 'total' | 'mean' | 'calls' = 'total', limit = 50) {
	if (!await statements_available()) return { available: false, statements: [] };
	const by = { total: sql`total_exec_time`, mean: sql`mean_exec_time`, calls: sql`calls` }[order];
	const statements = await q(sql`
		select queryid::text as id, query, calls, round(total_exec_time::numeric, 1)::float as total_ms, round(mean_exec_time::numeric, 2)::float as mean_ms,
			round(max_exec_time::numeric, 1)::float as max_ms, rows, shared_blks_hit, shared_blks_read,
			round(100 * shared_blks_hit::numeric / nullif(shared_blks_hit + shared_blks_read, 0), 1)::float as hit_pct
		from pg_stat_statements s join pg_database d on d.oid = s.dbid
		where d.datname = current_database() and query not ilike '%pg_stat_statements%'
		order by ${by} desc limit ${limit}`);
	return { available: true, statements };
}

/** Sessions doing something (or idle in a transaction), the locks they wait on, and who blocks them. */
export async function activity() {
	return q(sql`
		select a.pid, a.application_name, a.client_addr::text as client_addr, a.state, a.wait_event_type, a.wait_event,
			a.backend_type, extract(epoch from now() - a.query_start)::float as query_s,
			extract(epoch from now() - a.xact_start)::float as xact_s, left(a.query, 2000) as query,
			pg_blocking_pids(a.pid) as blocked_by,
			(select string_agg(distinct l.mode || ' on ' || coalesce(l.relation::regclass::text, l.locktype), ', ')
				from pg_locks l where l.pid = a.pid and not l.granted) as waiting_for
		from pg_stat_activity a
		where a.datname = current_database() and a.pid <> pg_backend_pid()
			and (a.state is distinct from 'idle' or cardinality(pg_blocking_pids(a.pid)) > 0)
		order by a.xact_start nulls last`);
}

/** Cancels a session's running query, or ends the session; only this database's client sessions, never our own. */
export async function signal_backend(pid: number, mode: 'cancel' | 'terminate', admin_id: string) {
	const [target] = await q<{ application_name: string; query: string; backend_type: string }>(sql`
		select application_name, left(query, 500) as query, backend_type from pg_stat_activity
		where pid = ${pid} and datname = current_database() and pid <> pg_backend_pid()`);
	if (!target) throw new HttpError(404, 'no such session in this database');
	if (target.backend_type !== 'client backend') throw new HttpError(400, 'only client sessions can be signalled');
	const [{ ok }] = await q<{ ok: boolean }>(mode === 'cancel' ? sql`select pg_cancel_backend(${pid}) as ok` : sql`select pg_terminate_backend(${pid}) as ok`);
	await db.transaction(tx => write_audit(tx, {
		action: `db_${mode}`, actor: 'admin', actor_user_id: admin_id, entity_table: null, entity_id: String(pid),
		details: { pid, application_name: target.application_name, query: target.query, ok }
	}));
	return { ok };
}

export async function reset_statements(admin_id: string) {
	if (!await statements_available()) throw new HttpError(409, 'pg_stat_statements is not loaded');
	await q(sql`select pg_stat_statements_reset()`);
	await db.transaction(tx => write_audit(tx, { action: 'db_stats_reset', actor: 'admin', actor_user_id: admin_id, entity_table: null, entity_id: null, details: {} }));
}

const TABLE_RE = /^[a-z_][a-z0-9_]{0,62}$/u;

/** VACUUM (ANALYZE) one of our tables; it can't run inside a transaction, so it has a connection to itself. */
export async function vacuum_table(table: string, admin_id: string) {
	if (!TABLE_RE.test(table)) throw new HttpError(400, 'invalid table name');
	const [exists] = await q(sql`select 1 from pg_tables where schemaname = 'public' and tablename = ${table}`);
	if (!exists) throw new HttpError(404, 'no such table');
	const started = Date.now();
	// Longer than the pool's statement timeout: a big table takes minutes.
	const pool = create_pool({ max: 1, statement_timeout: 10 * 60_000 });
	try {
		await pool.query(`vacuum (analyze) public.${table}`);
	} finally {
		await pool.end();
	}
	const ms = Date.now() - started;
	await db.transaction(tx => write_audit(tx, { action: 'db_vacuum', actor: 'admin', actor_user_id: admin_id, entity_table: table, entity_id: null, details: { table, ms } }));
	return { ms };
}

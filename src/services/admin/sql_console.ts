import { asc, eq } from 'drizzle-orm';
import { Client } from 'pg';
import type { FieldDef, QueryConfig } from 'pg';
import { z } from 'zod';
import { db, owner_database_url } from '../../db';
import { admin_saved_queries_table } from '../../db/schema';
import { console_url, SECRET_COLUMNS } from '../../db/console_role';
import { write_audit } from '../../core/audit';
import { HttpError } from '../../core/http';
import { pg_error_code } from '../../core/pg_errors';

const MAX_ROWS = 5000;
const MAX_CELL = 10_000;

export const console_query_schema = z.object({
	sql: z.string().trim().min(1).max(20_000),
	limit: z.number().int().min(1).max(MAX_ROWS).default(500),
	timeout_s: z.number().int().min(1).max(30).default(10),
	/** EXPLAIN the query instead; 'analyze' runs it too (still read-only, still under the timeout). */
	explain: z.enum(['plan', 'analyze']).nullable().default(null)
});
export type ConsoleQuery = z.infer<typeof console_query_schema>;

/** A cell the browser can show: long text cut, bytea as a short hex preview, everything else JSON as pg gives it. */
export function cell(v: unknown): unknown {
	if (v === null || v === undefined) return null;
	if (Buffer.isBuffer(v)) return `\\x${v.subarray(0, 32).toString('hex')}${v.length > 32 ? `… (${v.length} bytes)` : ''}`;
	if (v instanceof Date) return v.toISOString();
	if (typeof v === 'string') return v.length > MAX_CELL ? `${v.slice(0, MAX_CELL)}… (${v.length} chars)` : v;
	if (typeof v === 'bigint') return v.toString();
	if (typeof v === 'object') {
		const json = JSON.stringify(v);
		return json.length > MAX_CELL ? `${json.slice(0, MAX_CELL)}… (${json.length} chars)` : v;
	}
	return v;
}

/** One statement only: the extended protocol refuses `a; b`, which the simple protocol would run in turn. */
const one_statement = (text: string): QueryConfig => ({ text, queryMode: 'extended' }) as QueryConfig;

/** Strips one trailing semicolon and the whitespace and comments around it, so the text can sit inside DECLARE. */
export function body_of(text: string): string {
	return text.replace(/(?:\s|--[^\n]*\n?)*;?(?:\s|--[^\n]*\n?)*$/u, '');
}

/**
 * Runs one admin query as the console role (db/console_role.ts: SELECT only, secret columns withheld) in a READ ONLY
 * transaction on a connection of its own, which is always rolled back and closed, so nothing it sets outlives it.
 * The extended protocol takes exactly one statement; a cursor caps the rows read.
 */
export async function run_console_query(q: ConsoleQuery, admin_id: string) {
	const owner = owner_database_url();
	if (!owner) throw new HttpError(503, 'no database URL');
	const client = new Client({ connectionString: console_url(owner), application_name: 'illusi-sql-console', connectionTimeoutMillis: 5000 });
	const started = Date.now();
	let outcome: { fields: { name: string; type: number }[]; rows: unknown[][]; truncated: boolean; plan?: string } | null = null;
	let error: { message: string; code: string | null; position: number | null } | null = null;
	try {
		await client.connect();
		await client.query('begin read only');
		await client.query(`set local statement_timeout = ${q.timeout_s * 1000}`);
		await client.query('set local idle_in_transaction_session_timeout = 60000');
		const body = body_of(q.sql);
		if (q.explain) {
			const res = await client.query<{ 'QUERY PLAN': string }>(one_statement(`explain (${q.explain === 'analyze' ? 'analyze, buffers, ' : ''}verbose, format text) ${body}`));
			outcome = { fields: [], rows: [], truncated: false, plan: res.rows.map(r => r['QUERY PLAN']).join('\n') };
		} else {
			// DECLARE takes SELECT, VALUES and WITH ... SELECT only: anything else is an error here, before it runs.
			await client.query(one_statement(`declare console_cursor no scroll cursor for ${body}`));
			const res = await client.query({ text: `fetch forward ${q.limit + 1} from console_cursor`, rowMode: 'array' });
			const truncated = res.rows.length > q.limit;
			outcome = {
				fields: res.fields.map((f: FieldDef) => ({ name: f.name, type: f.dataTypeID })),
				rows: (res.rows as unknown[][]).slice(0, q.limit).map(r => r.map(cell)),
				truncated
			};
		}
	} catch (err) {
		const e = err as Error & { position?: string };
		const code = pg_error_code(err) ?? null;
		// The DECLARE wrapper shifts positions: point back into the admin's text.
		const offset = q.explain ? `explain (${q.explain === 'analyze' ? 'analyze, buffers, ' : ''}verbose, format text) `.length : 'declare console_cursor no scroll cursor for '.length;
		const position = e.position ? Math.max(1, Number(e.position) - offset) : null;
		const not_a_select = /cannot open .* query as cursor|syntax error at or near "(insert|update|delete|create|drop|alter|truncate|grant|set|reset|vacuum|copy|call|do)"/iu.test(e.message);
		const secret_table = code === '42501' ? SECRET_COLUMNS.find(c => e.message.includes(`table ${c.split('.')[0]}`)) : undefined;
		const message = not_a_select
			? 'Only queries that return rows (SELECT, VALUES, WITH … SELECT) can run here.'
			: secret_table ? `${e.message}: ${SECRET_COLUMNS.filter(c => c.startsWith(secret_table.split('.')[0])).map(c => c.split('.')[1]).join(', ')} can't be read here, so name the columns you need instead of *` : e.message;
		error = { message, code, position };
	} finally {
		await client.query('rollback').catch(() => undefined);
		await client.end().catch(() => undefined);
	}
	const ms = Date.now() - started;
	await db.transaction(tx => write_audit(tx, {
		action: 'sql_query', actor: 'admin', actor_user_id: admin_id, entity_table: null, entity_id: null,
		details: { sql: q.sql.slice(0, 4000), explain: q.explain, rows: outcome?.rows.length ?? null, ms, error: error?.message.slice(0, 300) ?? null }
	}));
	return { ...(outcome ?? { fields: [], rows: [], truncated: false }), error, ms };
}

export const saved_query_schema = z.object({
	name: z.string().trim().min(1).max(120),
	description: z.string().trim().max(2000).nullable().default(null),
	sql: z.string().trim().min(1).max(20_000)
});

export async function list_saved_queries() {
	return db.select().from(admin_saved_queries_table).orderBy(asc(admin_saved_queries_table.name));
}

export async function save_query(input: z.infer<typeof saved_query_schema>, admin_id: string, id?: number) {
	try {
		if (id === undefined) {
			const [row] = await db.insert(admin_saved_queries_table).values({ ...input, created_by: admin_id }).returning();
			return row;
		}
		const [row] = await db.update(admin_saved_queries_table).set(input).where(eq(admin_saved_queries_table.id, id)).returning();
		if (!row) throw new HttpError(404, 'saved query not found');
		return row;
	} catch (err) {
		if (pg_error_code(err) === '23505') throw new HttpError(409, 'a saved query already has that name');
		throw err;
	}
}

export async function delete_saved_query(id: number) {
	const rows = await db.delete(admin_saved_queries_table).where(eq(admin_saved_queries_table.id, id)).returning({ id: admin_saved_queries_table.id });
	if (rows.length === 0) throw new HttpError(404, 'saved query not found');
}

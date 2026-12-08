import { createHmac } from 'node:crypto';
import type { Client, PoolClient } from 'pg';

/**
 * The SQL console's own login role: it can SELECT every table except secret columns, bypasses row-level security (so
 * admins see every library), and every session is read-only. It needs its own login: SET ROLE from the owner (a
 * superuser) could be undone by the query itself with set_config('role', ...).
 */
export const CONSOLE_ROLE = 'illusi_console';

/** Never readable through the console (and redacted in the table browser). */
export const SECRET_COLUMNS = ['users_table.password_hash', 'sessions_table.token_hash', 'email_verifications_table.token_hash'] as const;

/** Derived from the owner's password, so it needs no setting of its own and changes with it. */
export function console_password(owner_url: string): string {
	return createHmac('sha256', decodeURIComponent(new URL(owner_url).password)).update(CONSOLE_ROLE).digest('hex');
}

/** The owner URL with the console role's credentials. */
export function console_url(owner_url: string): string {
	const url = new URL(owner_url);
	url.username = CONSOLE_ROLE;
	url.password = console_password(owner_url);
	return url.toString();
}

type Queryable = Pick<Client | PoolClient, 'query'>;

/**
 * Creates or updates the role and re-grants from scratch (run after every migration, so new tables are covered and
 * dropped columns forgotten). Tables with a secret column get column grants without it.
 */
export async function sync_console_role(client: Queryable, owner_url: string) {
	const exists = await client.query('select 1 from pg_roles where rolname = $1', [CONSOLE_ROLE]);
	const { rows: [create] } = await client.query<{ stmt: string }>(
		`select format('%s ROLE %I LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT BYPASSRLS CONNECTION LIMIT 4 PASSWORD %L', $1::text, $2::text, $3::text) as stmt`,
		[exists.rowCount ? 'ALTER' : 'CREATE', CONSOLE_ROLE, console_password(owner_url)]
	);
	await client.query(create.stmt);
	const secret = new Map<string, string[]>();
	for (const c of SECRET_COLUMNS) {
		const [table, column] = c.split('.');
		secret.set(table, [...(secret.get(table) ?? []), column]);
	}
	const { rows: tables } = await client.query<{ table_name: string; columns: string[] }>(`
		select c.table_name, array_agg(c.column_name::text order by c.ordinal_position) as columns
		from information_schema.columns c join information_schema.tables t using (table_schema, table_name)
		where c.table_schema = 'public' and t.table_type = 'BASE TABLE' group by c.table_name`);
	const { rows: stmts } = await client.query<{ stmt: string }>(
		`select format('ALTER ROLE %I SET default_transaction_read_only = on', $1::text) as stmt
		union all select format('ALTER ROLE %I SET statement_timeout = %L', $1::text, '30s')
		union all select format('REVOKE ALL ON ALL TABLES IN SCHEMA public FROM %I', $1::text)
		union all select format('REVOKE ALL ON ALL SEQUENCES IN SCHEMA public FROM %I', $1::text)
		union all select format('GRANT CONNECT ON DATABASE %I TO %I', current_database(), $1::text)
		union all select format('GRANT USAGE ON SCHEMA public TO %I', $1::text)`,
		[CONSOLE_ROLE]
	);
	for (const { stmt } of stmts) await client.query(stmt);
	for (const t of tables) {
		const hidden = secret.get(t.table_name);
		const { rows: [grant] } = hidden
			? await client.query<{ stmt: string }>(`select format('GRANT SELECT (%s) ON %I TO %I', (select string_agg(quote_ident(c), ', ') from unnest($1::text[]) c), $2::text, $3::text) as stmt`,
					[t.columns.filter(c => !hidden.includes(c)), t.table_name, CONSOLE_ROLE])
			: await client.query<{ stmt: string }>(`select format('GRANT SELECT ON %I TO %I', $1::text, $2::text) as stmt`, [t.table_name, CONSOLE_ROLE]);
		await client.query(grant.stmt);
	}
	// Server-file and large-object functions need superuser or roles this one isn't granted; it can still read the
	// statistics views (pg_stat_activity shows other sessions' queries only to pg_read_all_stats members).
}

import type { Metadata } from 'next';
import { PageHeader } from '@/components/kit/kit';
import { api } from '@/lib/server/api';
import { SqlConsole } from './console';
import type { RecentQuery, SavedQuery } from './console';

export const metadata: Metadata = { title: 'SQL' };

interface AuditItem { id: number; created_at: string; actor_user_id: string | null; details: { sql?: string; rows?: number | null; ms?: number; error?: string | null; explain?: string | null } | null }

export default async function SqlPage({ searchParams }: PageProps<'/sql'>) {
	const sp = await searchParams;
	const [{ queries }, audit] = await Promise.all([
		api<{ queries: SavedQuery[] }>('/admin/sql/saved'),
		api<{ items: AuditItem[] }>('/admin/audit', { query: { action: 'sql_query', limit: 30 } })
	]);
	const recent: RecentQuery[] = [];
	const seen = new Set<string>();
	for (const a of audit.items) {
		const sql = a.details?.sql;
		if (!sql || seen.has(sql)) continue;
		seen.add(sql);
		recent.push({ id: a.id, created_at: a.created_at, sql, rows: a.details?.rows ?? null, ms: a.details?.ms ?? 0, error: a.details?.error ?? null });
	}
	const saved_id = Number(sp.saved) || null;
	const initial = typeof sp.q === 'string' ? sp.q.slice(0, 20_000) : queries.find(q => q.id === saved_id)?.sql ?? '';
	return (
		<>
			<PageHeader title="SQL console" meta="read-only" />
			<SqlConsole saved={queries} recent={recent.slice(0, 15)} initial={{ sql: initial, saved_id }} />
		</>
	);
}

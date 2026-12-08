import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { Mark, Mono } from '@/components/kit/kit';
import { Grid } from '@/components/tables/grid';
import { GridToolbar } from '@/components/tables/toolbar';
import { RESERVED_PARAMS } from '@/components/tables/types';
import type { Filter, TableMeta } from '@/components/tables/types';
import { api } from '@/lib/server/api';
import { ENTITY_TABLES } from '@/lib/services';

export async function generateMetadata({ params }: PageProps<'/tables/[table]'>): Promise<Metadata> {
	return { title: (await params).table };
}

export default async function TablePage({ params, searchParams }: PageProps<'/tables/[table]'>) {
	const [{ table: name }, sp] = await Promise.all([params, searchParams]);
	const { tables } = await api<{ tables: TableMeta[] }>('/admin/tables');
	const table = tables.find(t => t.name === name);
	if (!table) notFound();

	const one = (k: string) => (typeof sp[k] === 'string' ? sp[k] : undefined);
	const columns = new Set(table.columns.map(c => c.name));
	const filters: Filter[] = [];
	for (const [k, v] of Object.entries(sp)) if (!RESERVED_PARAMS.has(k) && columns.has(k) && typeof v === 'string') filters.push({ column: k, op: 'eq', value: v });
	try {
		filters.push(...(JSON.parse(one('f') ?? '[]') as Filter[]));
	} catch { /* a hand-edited URL */ }
	const page = Math.max(1, Number(one('page') ?? 1) || 1);
	const limit = [25, 50, 100, 200].includes(Number(one('limit'))) ? Number(one('limit')) : 50;
	const sort = one('sort');
	const dir = one('dir') === 'desc' ? 'desc' : 'asc';

	const data = await api<{ items: Record<string, unknown>[]; has_more: boolean }>(`/admin/tables/${encodeURIComponent(name)}/rows`, {
		query: { page, limit, sort, dir: sort ? dir : undefined, filters: filters.length ? JSON.stringify(filters) : undefined }
	});
	const kind = ENTITY_TABLES[name] ?? null;
	const ids = kind ? data.items.map(r => String(r.id)) : [];
	const sids = ids.length
		? (await api<{ items: Record<string, Record<string, unknown>> }>('/admin/service_ids/batch', { method: 'POST', body: { ids } }).catch(() => ({ items: {} }))).items
		: null;
	// Followed to a single row by its key: open it.
	const open_key = one('open') === '1' && data.items.length === 1 ? Object.fromEntries(table.primary_key.map(k => [k, data.items[0][k]])) : null;

	return (
		<>
			<div className="mb-4 flex flex-wrap items-baseline gap-x-3 gap-y-1">
				<h1 className="font-mono text-[20px] font-medium">{table.name}</h1>
				{!table.editable && <Mark tone="warn">read-only</Mark>}
				{table.row_estimate != null && <span className="text-[12px] text-muted-foreground">~{table.row_estimate.toLocaleString()} rows</span>}
				<span className="text-[12px] text-muted-foreground">key <Mono>{table.primary_key.join(', ')}</Mono></span>
			</div>
			<GridToolbar table={table} filters={filters} limit={limit} />
			<Grid
				key={JSON.stringify([name, filters, page, limit, sort, dir])}
				table={table}
				rows={data.items}
				sids={sids}
				kind={kind}
				sort={sort ?? null}
				dir={dir}
				page={page}
				limit={limit}
				has_more={data.has_more}
				filtered={filters.length > 0}
				open_key={open_key}
			/>
		</>
	);
}

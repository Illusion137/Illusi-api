'use client';

import { ArrowDownIcon, ArrowUpIcon, KeyRoundIcon, PlusIcon } from 'lucide-react';
import Link from 'next/link';
import { usePathname, useSearchParams } from 'next/navigation';
import { useState } from 'react';
import { ServiceIds } from '@/components/entity/entity';
import { Empty } from '@/components/kit/kit';
import { Button } from '@/components/ui/button';
import type { EntityKind } from '@/lib/services';
import { cn } from '@/lib/utils';
import { FkLink } from './fk_link';
import { RowSheet } from './row_sheet';
import { cell_text, SCALAR_KINDS } from './types';
import type { Column, TableMeta } from './types';

type Row = Record<string, unknown>;
type Key = Record<string, unknown>;

export function Grid({ table, rows: initial, sids, kind, sort, dir, page, limit, has_more, filtered, open_key }: {
	table: TableMeta; rows: Row[]; sids: Record<string, Record<string, unknown>> | null; kind: EntityKind | null;
	sort: string | null; dir: 'asc' | 'desc'; page: number; limit: number; has_more: boolean; filtered: boolean; open_key: Key | null;
}) {
	const pathname = usePathname();
	const params = useSearchParams();
	const [rows, set_rows] = useState(initial);
	const [sheet, set_sheet] = useState<{ key: Key | null } | null>(open_key ? { key: open_key } : null);

	const href = (changes: Record<string, string | null>) => {
		const next = new URLSearchParams(params);
		next.delete('open');
		for (const [k, v] of Object.entries(changes)) {
			if (v) next.set(k, v);
			else next.delete(k);
		}
		return `${pathname}?${next}`;
	};
	const sort_href = (c: Column) => {
		if (sort !== c.name) return href({ sort: c.name, dir: null, page: null });
		if (dir === 'asc') return href({ dir: 'desc', page: null });
		return href({ sort: null, dir: null, page: null });
	};
	const key_of = (r: Row) => Object.fromEntries(table.primary_key.map(k => [k, r[k]]));
	const same = (a: Key, b: Key) => table.primary_key.every(k => a[k] === b[k]);

	return (
		<>
			<div className="overflow-hidden rounded-lg border bg-card">
				<div className="max-h-[calc(100svh-230px)] overflow-auto">
					<table className="w-full font-mono text-[12px]">
						<thead className="sticky top-0 z-10 bg-card text-left shadow-[0_1px_0_var(--border)]">
							<tr>
								{kind && <th className="px-3 py-1.5 align-bottom font-normal whitespace-nowrap text-muted-foreground">service ids</th>}
								{table.columns.map((c) => {
									const sortable = !c.redacted && SCALAR_KINDS.has(c.kind);
									const label = (
										<>
											<span className="inline-flex items-center gap-1 text-foreground">
												{c.primary_key && <KeyRoundIcon className="size-3 text-brand" />}
												{c.name}
												{sort === c.name && (dir === 'asc' ? <ArrowUpIcon className="size-3" /> : <ArrowDownIcon className="size-3" />)}
											</span>
											<span className="block text-[10px] font-normal text-muted-foreground">{c.sql_type}{c.nullable ? '' : ' not null'}</span>
										</>
									);
									return (
										<th key={c.name} className="px-3 py-1.5 align-bottom font-medium whitespace-nowrap">
											{sortable ? <Link href={sort_href(c)} scroll={false} className="hover:text-brand">{label}</Link> : label}
										</th>
									);
								})}
							</tr>
						</thead>
						<tbody>
							{rows.length === 0 && (
								<tr><td colSpan={table.columns.length + (kind ? 1 : 0)}><Empty>{filtered ? 'No rows match these filters.' : 'This table is empty.'}</Empty></td></tr>
							)}
							{rows.map((r, i) => (
								<tr key={i} onClick={() => set_sheet({ key: key_of(r) })} className={cn('cursor-pointer border-t hover:bg-accent/40', sheet?.key && same(sheet.key, key_of(r)) && 'bg-brand/10')}>
									{kind && <td className="min-w-[200px] px-3 py-1"><ServiceIds ids={sids?.[String(r.id)]} kind={kind} className="flex-nowrap" /></td>}
									{table.columns.map(c => <Cell key={c.name} column={c} value={r[c.name]} />)}
								</tr>
							))}
						</tbody>
					</table>
				</div>
			</div>
			<div className="mt-3 flex flex-wrap items-center gap-3">
				<Button asChild variant="outline" size="sm" className={page <= 1 ? 'pointer-events-none opacity-50' : ''}><Link href={href({ page: page > 2 ? String(page - 1) : null })}>Previous</Link></Button>
				<span className="font-mono text-[12px] text-muted-foreground">page {page} · rows {rows.length ? (page - 1) * limit + 1 : 0}–{(page - 1) * limit + rows.length}</span>
				<Button asChild variant="outline" size="sm" className={!has_more ? 'pointer-events-none opacity-50' : ''}><Link href={href({ page: String(page + 1) })}>Next</Link></Button>
				<Button size="sm" className="ml-auto" disabled={!!table.insert_blocked || !table.editable} title={table.insert_blocked ?? ''} onClick={() => set_sheet({ key: null })}>
					<PlusIcon /> Insert row
				</Button>
			</div>
			{sheet && (
				<RowSheet
					key={JSON.stringify(sheet.key)}
					table={table}
					row_key={sheet.key}
					kind={kind}
					onClose={() => set_sheet(null)}
					onSaved={(updated) => {
						set_rows(prev => prev.map(r => (same(key_of(r), key_of(updated)) ? updated : r)));
						set_sheet({ key: key_of(updated) });
					}}
				/>
			)}
		</>
	);
}

function Cell({ column: c, value }: { column: Column; value: unknown }) {
	if (c.redacted) return <td className="px-3 py-1 text-muted-foreground/60 italic">hidden</td>;
	const text = cell_text(value);
	if (text === null) return <td className="px-3 py-1 text-muted-foreground/50">NULL</td>;
	const numeric = c.kind === 'integer' || c.kind === 'number';
	return (
		<td className={cn('max-w-[320px] truncate px-3 py-1', numeric && 'text-right tabular-nums')} title={text.length > 40 ? text.slice(0, 2000) : undefined}>
			{c.references ? <FkLink ref_={c.references} value={value}>{text}</FkLink> : text}
		</td>
	);
}

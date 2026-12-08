'use client';

import { XIcon } from 'lucide-react';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { useState } from 'react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { FILTER_OPS, RESERVED_PARAMS } from './types';
import type { Filter, TableMeta } from './types';

const NO_VALUE = new Set(['is_null', 'not_null']);

export function GridToolbar({ table, filters, limit }: { table: TableMeta; filters: Filter[]; limit: number }) {
	const router = useRouter();
	const pathname = usePathname();
	const params = useSearchParams();
	const filterable = table.columns.filter(c => !c.redacted);
	const [column, set_column] = useState(filterable[0]?.name ?? '');
	const [op, set_op] = useState('eq');
	const [value, set_value] = useState('');

	/** Rewrites every filter into `f` (dropping the `?column=value` shorthands) and resets paging. */
	const write = (next_filters: Filter[], extra: Record<string, string | null> = {}) => {
		const next = new URLSearchParams();
		for (const [k, v] of params) if (RESERVED_PARAMS.has(k) && !['page', 'f', 'open'].includes(k)) next.set(k, v);
		if (next_filters.length) next.set('f', JSON.stringify(next_filters));
		for (const [k, v] of Object.entries(extra)) {
			if (v) next.set(k, v);
			else next.delete(k);
		}
		router.push(`${pathname}?${next}`);
	};
	const add = () => {
		if (!NO_VALUE.has(op) && value === '') { toast.error('Enter a value to filter by'); return; }
		write([...filters, { column, op, ...NO_VALUE.has(op) ? {} : { value } }]);
		set_value('');
	};

	return (
		<div className="mb-3 space-y-2">
			<div className="flex flex-wrap items-center gap-2">
				<Select value={column} onValueChange={set_column}>
					<SelectTrigger size="sm" className="w-[170px] font-mono text-[12px]"><SelectValue /></SelectTrigger>
					<SelectContent>{filterable.map(c => <SelectItem key={c.name} value={c.name} className="font-mono text-[12px]">{c.name}</SelectItem>)}</SelectContent>
				</Select>
				<Select value={op} onValueChange={set_op}>
					<SelectTrigger size="sm" className="w-[110px]"><SelectValue /></SelectTrigger>
					<SelectContent>{FILTER_OPS.map(([v, l]) => <SelectItem key={v} value={v}>{l}</SelectItem>)}</SelectContent>
				</Select>
				<Input value={value} disabled={NO_VALUE.has(op)} onChange={e => set_value(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') add(); }} placeholder="value" className="h-7 w-[200px] font-mono text-[12px]" />
				<Button size="sm" variant="secondary" onClick={add}>Add filter</Button>
				<Select value={String(limit)} onValueChange={v => write(filters, { limit: v === '50' ? null : v })}>
					<SelectTrigger size="sm" className="ml-auto w-[110px]"><SelectValue /></SelectTrigger>
					<SelectContent>{['25', '50', '100', '200'].map(n => <SelectItem key={n} value={n}>{n} rows</SelectItem>)}</SelectContent>
				</Select>
			</div>
			{filters.length > 0 && (
				<div className="flex flex-wrap gap-1.5">
					{filters.map((f, i) => (
						<span key={i} className="inline-flex items-center gap-1 rounded-md border bg-muted/60 py-0.5 pr-0.5 pl-2 font-mono text-[12px]">
							{f.column} <span className="text-brand">{FILTER_OPS.find(([o]) => o === f.op)?.[1] ?? f.op}</span>{f.value !== undefined && ` ${f.value}`}
							<Button variant="ghost" size="icon-xs" aria-label="Remove filter" onClick={() => write(filters.filter((_, j) => j !== i))}><XIcon /></Button>
						</span>
					))}
					{filters.length > 1 && <Button variant="ghost" size="xs" onClick={() => write([])}>Clear all</Button>}
				</div>
			)}
		</div>
	);
}

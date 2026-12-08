'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { useState } from 'react';
import { Input } from '@/components/ui/input';
import { cn } from '@/lib/utils';
import { compact } from './types';

export function TableList({ tables }: { tables: { name: string; rows: number | null }[] }) {
	const pathname = usePathname();
	const [q, set_q] = useState('');
	const active = pathname.split('/')[2];
	const shown = tables.filter(t => t.name.includes(q.trim().toLowerCase()));
	return (
		<aside className="lg:sticky lg:top-7 lg:max-h-[calc(100svh-56px)] lg:w-[220px] lg:shrink-0 lg:overflow-y-auto">
			<Input value={q} onChange={e => set_q(e.target.value)} placeholder={`Find a table (${tables.length})`} className="mb-2 h-7" />
			<ul className="flex gap-1 overflow-x-auto pb-1 lg:block lg:space-y-px lg:overflow-visible">
				{shown.map(t => (
					<li key={t.name} className="shrink-0">
						<Link
							href={`/tables/${t.name}`}
							className={cn('flex items-center gap-2 rounded-md px-2 py-1 whitespace-nowrap text-muted-foreground hover:bg-accent hover:text-foreground', t.name === active && 'bg-accent text-foreground')}
						>
							<span className="flex-1 truncate">{t.name.replace(/_table$/u, '')}</span>
							{t.rows != null && <span className="font-mono text-[11px] text-muted-foreground/70">{compact(t.rows)}</span>}
						</Link>
					</li>
				))}
			</ul>
		</aside>
	);
}

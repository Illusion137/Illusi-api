'use client';

import Link from 'next/link';
import { useState } from 'react';
import { HoverCard, HoverCardContent, HoverCardTrigger } from '@/components/ui/hover-card';
import { admin } from '@/lib/client_api';
import { cell_text, row_href } from './types';

interface Preview { label: string | null; entity: { kind: string } | null; fields: [string, unknown][] }
const cache = new Map<string, Promise<Preview>>();

/** A link to the row a foreign key points at, previewing it on hover. */
export function FkLink({ ref_, value, children }: { ref_: { table: string; column: string }; value: unknown; children: React.ReactNode }) {
	const [data, set_data] = useState<Preview | null>(null);
	const [error, set_error] = useState<string | null>(null);
	const load = (open: boolean) => {
		if (!open || data) return;
		const id = `${ref_.table}:${String(value)}`;
		let p = cache.get(id);
		if (!p) {
			p = admin<Preview>(`/tables/${ref_.table}/preview`, { method: 'POST', body: { key: { [ref_.column]: value } } });
			cache.set(id, p);
			p.catch(() => cache.delete(id));
		}
		p.then(set_data, (err: Error & { status?: number }) => set_error(err.status === 404 ? 'That row no longer exists.' : err.message));
	};
	return (
		<HoverCard openDelay={250} closeDelay={80} onOpenChange={load}>
			<HoverCardTrigger asChild>
				<Link href={row_href(ref_.table, ref_.column, value)} onClick={e => e.stopPropagation()} className="text-brand-2 underline decoration-dotted underline-offset-2 hover:decoration-solid">{children}</Link>
			</HoverCardTrigger>
			<HoverCardContent align="start" className="w-[360px] p-3 text-[12px]">
				{error
					? <p className="text-destructive">{error}</p>
					: !data
						? <p className="text-muted-foreground">Loading…</p>
						: (
								<>
									<div className="mb-2 flex items-baseline gap-2">
										<strong className="min-w-0 flex-1 truncate text-[13px]">{data.label ?? String(value)}</strong>
										{data.entity && <span className="text-muted-foreground">{data.entity.kind}</span>}
										<span className="font-mono text-muted-foreground">{ref_.table.replace(/_table$/u, '')}</span>
									</div>
									<dl className="grid grid-cols-[max-content_minmax(0,1fr)] gap-x-3 gap-y-0.5 font-mono">
										{data.fields.map(([k, v]) => [
											<dt key={`k${k}`} className="text-muted-foreground">{k}</dt>,
											<dd key={`v${k}`} className="truncate">{cell_text(v) ?? <span className="text-muted-foreground/60">NULL</span>}</dd>
										])}
									</dl>
								</>
							)}
			</HoverCardContent>
		</HoverCard>
	);
}

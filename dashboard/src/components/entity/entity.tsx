import Link from 'next/link';
import { entity_href, service_url, SERVICE_ID_META } from '@/lib/services';
import type { EntityKind } from '@/lib/services';
import { cn } from '@/lib/utils';

export function short_id(id: string): string {
	return id.length > 12 ? id.slice(0, 8) : id;
}

/** An entity's name linking to its page, with its kind and short id. */
export function EntityRef({ kind, id, label, from }: { kind: EntityKind | null | undefined; id: string; label?: string | null; from?: string | null }) {
	const href = entity_href(kind, id);
	const name = label || short_id(id);
	return (
		<span className="inline-flex min-w-0 items-baseline gap-1.5">
			{href ? <Link href={href} className="truncate font-medium hover:underline">{name}</Link> : <span className="truncate font-medium">{name}</span>}
			{kind && <span className="text-[11px] text-muted-foreground">{kind}</span>}
			<span className="font-mono text-[11px] text-muted-foreground/70" title={id}>{short_id(id)}</span>
			{from && <span className="text-[11px] text-muted-foreground" title={from}>merged from {short_id(from)}</span>}
		</span>
	);
}

/** Filled service ids as compact chips, each linking out where the service has a page for it. */
export function ServiceIds({ ids, kind, className }: { ids: Record<string, unknown> | null | undefined; kind: EntityKind | null; className?: string }) {
	const entries = Object.entries(ids ?? {}).filter(([c, v]) => v != null && v !== '' && !SERVICE_ID_META.has(c));
	if (entries.length === 0) return <span className="text-[12px] text-muted-foreground">no service ids</span>;
	return (
		<div className={cn('flex flex-wrap gap-1', className)}>
			{entries.map(([column, raw]) => {
				const value = String(raw);
				const url = service_url(column, value, kind);
				return (
					<span key={column} title={`${column}: ${value}`} className="inline-flex max-w-full items-center overflow-hidden rounded border text-[11px] leading-5">
						<span className="bg-muted px-1.5 text-muted-foreground">{column.replace(/_id$/u, '').replace(/_permalink$/u, '')}</span>
						{url
							? <a href={url} target="_blank" rel="noopener noreferrer" className="truncate px-1.5 font-mono hover:text-brand hover:underline">{value}</a>
							: <span className="truncate px-1.5 font-mono">{value}</span>}
					</span>
				);
			})}
		</div>
	);
}

/** Compact, readable JSON. Strings show bare at the top level. */
export function JsonView({ value, className }: { value: unknown; className?: string }) {
	const text = value === undefined || value === null ? 'null' : typeof value === 'string' ? value : JSON.stringify(value, null, 2);
	return <pre className={cn('max-h-[360px] overflow-auto whitespace-pre-wrap break-words rounded-md bg-muted/60 px-3 py-2 font-mono text-[12px] leading-[18px]', className)}>{text}</pre>;
}

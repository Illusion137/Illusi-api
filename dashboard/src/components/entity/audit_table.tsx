import Link from 'next/link';
import { Empty, Mono } from '@/components/kit/kit';
import { Ago } from '@/components/kit/time';
import { ENTITY_TABLES, entity_href } from '@/lib/services';
import type { AuditEntry } from '@/lib/types';
import { short_id } from './entity';
import { UndoButton } from './undo_button';

/** Audit entries; `link_filters` makes actions, actors and entities filter the Audit page. */
export function AuditTable({ items, link_filters }: { items: AuditEntry[]; link_filters?: boolean }) {
	if (items.length === 0) return <Empty>No entries.</Empty>;
	const filter = (k: string, v: string) => `/audit?${new URLSearchParams({ [k]: v })}`;
	return (
		<div className="overflow-x-auto">
			<table className="w-full">
				<thead className="text-left text-[12px] text-muted-foreground">
					<tr className="border-b">
						<th className="px-4 py-2 font-normal">When</th>
						<th className="px-2 py-2 font-normal">Action</th>
						<th className="px-2 py-2 font-normal">By</th>
						<th className="px-2 py-2 font-normal">Entity</th>
						<th className="px-2 py-2 font-normal">Details</th>
						<th className="px-4 py-2" />
					</tr>
				</thead>
				<tbody>
					{items.map((a) => {
						const kind = a.entity_table ? ENTITY_TABLES[a.entity_table] : undefined;
						const href = a.entity_id ? entity_href(kind, a.entity_id) ?? (a.entity_table ? `/tables/${a.entity_table}?id=${a.entity_id}` : null) : null;
						const by = a.actor_username ?? a.actor;
						return (
							<tr key={a.id} className="border-b align-top last:border-0">
								<td className="whitespace-nowrap px-4 py-2 text-muted-foreground"><Ago value={a.created_at} /></td>
								<td className="whitespace-nowrap px-2 py-2">
									{link_filters ? <Link href={filter('action', a.action)} className="hover:underline"><Mono>{a.action}</Mono></Link> : <Mono>{a.action}</Mono>}
								</td>
								<td className="whitespace-nowrap px-2 py-2">
									{a.actor_user_id ? <Link href={`/users/${a.actor_user_id}`} className="hover:underline">{by}</Link> : link_filters ? <Link href={filter('actor', a.actor)} className="hover:underline">{by}</Link> : by}
								</td>
								<td className="whitespace-nowrap px-2 py-2">
									{a.entity_id && (
										<span className="inline-flex gap-1.5">
											{href ? <Link href={href} className="font-mono text-[12px] hover:underline" title={a.entity_id}>{short_id(a.entity_id)}</Link> : <Mono>{short_id(a.entity_id)}</Mono>}
											<span className="text-[11px] text-muted-foreground">{kind ?? a.entity_table?.replace(/_table$/u, '')}</span>
										</span>
									)}
								</td>
								<td className="px-2 py-2">
									{a.details && <code className="line-clamp-2 break-all font-mono text-[11px] text-muted-foreground" title={JSON.stringify(a.details, null, 2)}>{JSON.stringify(a.details)}</code>}
								</td>
								<td className="whitespace-nowrap px-4 py-1.5 text-right">
									{a.undone_by
										? <Link href={`/audit?${new URLSearchParams({ before_id: String(a.undone_by + 1) })}`} className="text-[12px] text-muted-foreground hover:underline">undone</Link>
										: a.undoable && <UndoButton id={a.id} action={a.action} />}
								</td>
							</tr>
						);
					})}
				</tbody>
			</table>
		</div>
	);
}

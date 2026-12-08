import type { Metadata } from 'next';
import Link from 'next/link';
import { AuditTable } from '@/components/entity/audit_table';
import { PageHeader } from '@/components/kit/kit';
import { UrlFields } from '@/components/kit/url_controls';
import { Button } from '@/components/ui/button';
import { api } from '@/lib/server/api';
import type { AuditEntry } from '@/lib/types';

export const metadata: Metadata = { title: 'Audit log' };

export default async function AuditPage({ searchParams }: PageProps<'/audit'>) {
	const sp = await searchParams;
	const one = (k: string) => (typeof sp[k] === 'string' ? sp[k] : undefined);
	const filters = { action: one('action'), actor: one('actor'), entity_id: one('entity_id') };
	const before_id = one('before_id');
	const data = await api<{ items: AuditEntry[]; has_more: boolean }>('/admin/audit', { query: { ...filters, before_id, limit: 100 } });
	const older = new URLSearchParams(Object.entries(filters).filter((e): e is [string, string] => !!e[1]));
	if (data.items.length) older.set('before_id', String(data.items.at(-1)!.id));
	const newest = new URLSearchParams(Object.entries(filters).filter((e): e is [string, string] => !!e[1]));
	return (
		<>
			<PageHeader title="Audit log" />
			<div className="mb-4 flex flex-wrap items-center gap-2">
				<UrlFields fields={[
					{ name: 'action', placeholder: 'action (e.g. merge)', width: 'w-[160px]', mono: true },
					{ name: 'actor', placeholder: 'actor (admin, reconcile)', width: 'w-[180px]' },
					{ name: 'entity_id', placeholder: 'entity id', width: 'w-[280px]', mono: true }
				]} />
			</div>
			<div className="overflow-hidden rounded-lg border bg-card"><AuditTable items={data.items} link_filters /></div>
			<div className="mt-4 flex justify-center gap-2">
				{before_id && <Button asChild variant="outline" size="sm"><Link href={`/audit?${newest}`}>Newest</Link></Button>}
				{data.has_more && <Button asChild variant="outline" size="sm"><Link href={`/audit?${older}`}>Older</Link></Button>}
			</div>
		</>
	);
}

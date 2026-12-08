import type { Metadata } from 'next';
import { PageHeader } from '@/components/kit/kit';
import { RefreshOnStatus } from '@/components/kit/refresh_on';
import { api } from '@/lib/server/api';
import type { Paged, ReviewItem } from '@/lib/types';
import { ReviewFilters } from './filters';
import { ReviewQueue } from './queue';

export const metadata: Metadata = { title: 'Review' };

const REVIEW_SORTS = {
	newest: { label: 'Newest first', sort: 'age', order: 'desc' },
	oldest: { label: 'Oldest first', sort: 'age', order: 'asc' },
	occurrences: { label: 'Most reported', sort: 'occurrences', order: undefined }
} as const;

export default async function ReviewPage({ searchParams }: PageProps<'/review'>) {
	const sp = await searchParams;
	const one = (k: string) => (typeof sp[k] === 'string' ? sp[k] : undefined);
	const status = one('status') ?? 'OPEN';
	const kind = one('kind');
	const sort_key = (one('sort') ?? 'newest') as keyof typeof REVIEW_SORTS;
	const sort = REVIEW_SORTS[sort_key] ?? REVIEW_SORTS.newest;
	const show_auto = one('auto') === '1';
	const page = Math.max(1, Number(one('page') ?? 1) || 1);

	const data = await api<Paged<ReviewItem>>('/admin/review', {
		query: { status, kind, sort: sort.sort, order: sort.order, hide_auto: !kind && !show_auto ? 'true' : undefined, page, limit: 25 }
	});
	const ids = [...new Set(data.items.flatMap(i => [i.context, ...(i.group ?? [])]).filter(c => c !== null && c !== undefined).map(c => c.redirected_to ?? c.entity_id))];
	const sids = ids.length
		? (await api<{ items: Record<string, Record<string, unknown>> }>('/admin/service_ids/batch', { method: 'POST', body: { ids } }).catch(() => ({ items: {} }))).items
		: {};

	return (
		<>
			{status === 'OPEN' && <RefreshOnStatus pick="review" />}
			<PageHeader title="Review" meta={`${data.total.toLocaleString()} ${status.toLowerCase()} item${data.total === 1 ? '' : 's'}`} />
			<ReviewFilters status={status} kind={kind ?? ''} sort={sort_key} show_auto={show_auto} />
			<ReviewQueue items={data.items} sids={sids} page={page} has_more={data.has_more} total={data.total} limit={data.limit} />
		</>
	);
}

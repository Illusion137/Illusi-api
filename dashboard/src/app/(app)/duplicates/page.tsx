import type { Metadata } from 'next';
import { Empty, PageHeader } from '@/components/kit/kit';
import { Pager } from '@/components/kit/pager';
import { UrlSelect } from '@/components/kit/url_controls';
import { MergeTray } from '@/components/tracks/merge_tray';
import { api } from '@/lib/server/api';
import type { EntityKind } from '@/lib/services';
import { DuplicateGroup } from './group';
import type { Group } from './group';

export const metadata: Metadata = { title: 'Duplicates' };

const KINDS: [EntityKind, string][] = [['track', 'Tracks'], ['album', 'Albums'], ['artist', 'Artists']];

export default async function DuplicatesPage({ searchParams }: PageProps<'/duplicates'>) {
	const sp = await searchParams;
	const kind = KINDS.find(([k]) => k === sp.kind)?.[0] ?? 'track';
	const page = Math.max(1, Number(sp.page ?? 1) || 1);
	const data = await api<{ items: Group[]; page: number; has_more: boolean }>('/admin/duplicates', { query: { kind, page, limit: 20 } });
	return (
		<>
			<PageHeader title="Duplicates" />
			<p className="-mt-4 mb-4 max-w-[720px] text-muted-foreground">
				Copies reconciliation left apart:
				{kind === 'track' ? ' tracks sharing an ISRC, or a title and an artist with lengths within 1.5 s (or both unknown).' : kind === 'album' ? ' albums with the same name, artist and type.' : ' artists with the same name.'}
				{' '}Most played first. Names alone aren&apos;t proof: different service ids are marked.
			</p>
			<div className="mb-4 flex items-center gap-2"><UrlSelect name="kind" options={KINDS} /></div>
			<div className="space-y-3">
				{data.items.length === 0 ? <div className="rounded-lg border bg-card"><Empty>No candidates.</Empty></div> : data.items.map(g => <DuplicateGroup key={`${g.reason}:${g.key}:${g.ids[0]}`} kind={kind} group={g} />)}
			</div>
			<Pager page={page} has_more={data.has_more} />
			{kind === 'track' && <MergeTray />}
		</>
	);
}

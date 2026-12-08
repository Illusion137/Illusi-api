import type { Metadata } from 'next';
import Link from 'next/link';
import { ServiceIds } from '@/components/entity/entity';
import { Empty, Mark, PageHeader } from '@/components/kit/kit';
import { SearchBox } from '@/components/kit/search_box';
import { MergeTray } from '@/components/tracks/merge_tray';
import { PickAll, PickBox } from '@/components/tracks/pick_box';
import { api } from '@/lib/server/api';
import { track_length } from '@/lib/format_media';
import type { TrackSummary } from '@/lib/types';

export const metadata: Metadata = { title: 'Tracks' };

export default async function TracksPage({ searchParams }: PageProps<'/tracks'>) {
	const { q } = await searchParams;
	const query = typeof q === 'string' ? q.trim() : '';
	const items = query ? (await api<{ items: TrackSummary[] }>('/admin/tracks', { query: { q: query, limit: 100 } })).items : null;
	return (
		<>
			<PageHeader title="Tracks" meta={items ? `${items.length}${items.length === 100 ? '+' : ''} found` : null} />
			<SearchBox placeholder="Title, id or service id" className="mb-4 max-w-[480px]" autoFocus={!query} />
			<MergeTray />
			{items && (
				<div className="overflow-hidden rounded-lg border bg-card">
					{items.length === 0
						? <Empty>No tracks match “{query}”.</Empty>
						: (
								<div className="overflow-x-auto">
									<table className="w-full">
										<thead className="text-left text-[12px] text-muted-foreground">
											<tr className="border-b">
												<th className="w-10 px-4 py-2">{items.length > 1 && <PickAll items={items} />}</th>
												<th className="px-2 py-2 font-normal">Track</th>
												<th className="px-2 py-2 font-normal">Length</th>
												<th className="px-2 py-2 font-normal">Service ids</th>
												<th className="px-2 py-2 text-right font-normal">Media</th>
												<th className="px-4 py-2" />
											</tr>
										</thead>
										<tbody>
											{items.map(t => (
												<tr key={t.id} className="border-b last:border-0 hover:bg-accent/40">
													<td className="px-4 py-2"><PickBox track={t} /></td>
													<td className="px-2 py-2">
														<Link href={`/tracks/${t.id}`} className="font-medium hover:underline">{t.title}</Link>
														<div className="text-[12px] text-muted-foreground">{[t.artists.join(', '), t.album].filter(Boolean).join(' · ')}</div>
													</td>
													<td className="px-2 py-2 font-mono text-[12px]">{track_length(t.duration_ms)}</td>
													<td className="px-2 py-2"><ServiceIds ids={t.service_ids} kind="track" /></td>
													<td className="px-2 py-2 text-right tabular-nums">{t.media_count}</td>
													<td className="px-4 py-2 text-right">{t.backpacked && <Mark tone="warn">backpacked</Mark>}</td>
												</tr>
											))}
										</tbody>
									</table>
								</div>
							)}
				</div>
			)}
		</>
	);
}

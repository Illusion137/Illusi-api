import type { Metadata } from 'next';
import Link from 'next/link';
import { ServiceIds } from '@/components/entity/entity';
import { Empty, Mark, PageHeader } from '@/components/kit/kit';
import { Pager } from '@/components/kit/pager';
import { RefreshOnStatus } from '@/components/kit/refresh_on';
import { Ago } from '@/components/kit/time';
import { UrlSelect, UrlSwitch } from '@/components/kit/url_controls';
import { api } from '@/lib/server/api';
import type { Paged } from '@/lib/types';
import { ClearBackpacked } from './clear';

export const metadata: Metadata = { title: 'Backpack' };

interface BackpackTrack {
	id: string; title: string; artists: string[]; album: string | null;
	reports: number; reporters: number; reported_services: string[];
	research: Record<string, string> | null; service_ids: Record<string, string>;
	backpacked_at: string | null; last_reported_at: string | null;
}

export default async function BackpackPage({ searchParams }: PageProps<'/backpack'>) {
	const sp = await searchParams;
	const page = Math.max(1, Number(sp.page ?? 1) || 1);
	const data = await api<Paged<BackpackTrack>>('/admin/backpack', {
		query: { sort: sp.sort === 'age' ? 'age' : 'reports', exhausted: sp.stuck === '1' ? 'true' : undefined, page, limit: 50 }
	});
	return (
		<>
			<RefreshOnStatus pick="backpack" />
			<PageHeader title="Backpack" meta={`${data.total.toLocaleString()} track${data.total === 1 ? '' : 's'}`} />
			<p className="-mt-4 mb-4 max-w-[680px] text-muted-foreground">Tracks no client could play or download. They clear when someone uploads media or research finds a playable id.</p>
			<div className="mb-4 flex flex-wrap items-center gap-2">
				<UrlSelect name="sort" options={[['reports', 'Most reported'], ['age', 'Longest backpacked']]} />
				<UrlSwitch name="stuck" label="Stuck: research found nothing anywhere" />
			</div>
			<div className="overflow-hidden rounded-lg border bg-card">
				{data.items.length === 0
					? <Empty>No backpacked tracks.</Empty>
					: (
							<div className="overflow-x-auto">
								<table className="w-full">
									<thead className="text-left text-[12px] text-muted-foreground">
										<tr className="border-b">
											<th className="px-4 py-2 font-normal">Track</th>
											<th className="px-2 py-2 text-right font-normal">Reports</th>
											<th className="px-2 py-2 text-right font-normal">Users</th>
											<th className="px-2 py-2 font-normal">Reported on</th>
											<th className="px-2 py-2 font-normal">Research</th>
											<th className="px-2 py-2 font-normal">Service ids</th>
											<th className="px-2 py-2 font-normal">Backpacked</th>
											<th className="px-2 py-2 font-normal">Last report</th>
											<th className="px-4 py-2" />
										</tr>
									</thead>
									<tbody>
										{data.items.map(t => (
											<tr key={t.id} className="border-b align-top last:border-0 hover:bg-accent/40">
												<td className="px-4 py-2">
													<Link href={`/tracks/${t.id}`} className="font-medium hover:underline">{t.title}</Link>
													<div className="text-[12px] text-muted-foreground">{[t.artists.join(', '), t.album].filter(Boolean).join(' · ')}</div>
												</td>
												<td className="px-2 py-2 text-right tabular-nums">{t.reports}</td>
												<td className="px-2 py-2 text-right tabular-nums">{t.reporters}</td>
												<td className="px-2 py-2">{t.reported_services.join(', ')}</td>
												<td className="px-2 py-2">
													{t.research
														? <div className="flex flex-col gap-0.5">{Object.entries(t.research).map(([s, st]) => <Mark key={s} tone={st === 'FOUND' ? 'ok' : st === 'NOT_FOUND' ? 'bad' : 'idle'}>{s}: {st.toLowerCase().replace('_', ' ')}</Mark>)}</div>
														: <span className="text-muted-foreground">not started</span>}
												</td>
												<td className="px-2 py-2"><ServiceIds ids={t.service_ids} kind="track" /></td>
												<td className="whitespace-nowrap px-2 py-2 text-muted-foreground"><Ago value={t.backpacked_at} /></td>
												<td className="whitespace-nowrap px-2 py-2 text-muted-foreground"><Ago value={t.last_reported_at} /></td>
												<td className="px-4 py-2 text-right"><ClearBackpacked id={t.id} title={t.title} /></td>
											</tr>
										))}
									</tbody>
								</table>
							</div>
						)}
			</div>
			<Pager page={page} has_more={data.has_more} total={data.total} limit={data.limit} />
		</>
	);
}

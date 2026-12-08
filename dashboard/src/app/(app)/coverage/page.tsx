import type { Metadata } from 'next';
import Link from 'next/link';
import { Empty, Meter, PageHeader } from '@/components/kit/kit';
import { Pager } from '@/components/kit/pager';
import { UrlFields } from '@/components/kit/url_controls';
import { api } from '@/lib/server/api';
import { cn } from '@/lib/utils';

export const metadata: Metadata = { title: 'Coverage' };

interface Gap { gap: string; kind: 'track' | 'album'; label: string; missing: number; of: number }
interface GapItem { id: string; title: string; plays: number; artists: string | null; album: string | null; album_id: string | null }

export default async function CoveragePage({ searchParams }: PageProps<'/coverage'>) {
	const sp = await searchParams;
	const user_id = typeof sp.user_id === 'string' && /^[0-9a-f-]{36}$/iu.test(sp.user_id) ? sp.user_id : undefined;
	const summary = await api<{ tracks: number; albums: number; gaps: Gap[] }>('/admin/coverage', { query: { user_id } });
	const gap = summary.gaps.find(g => g.gap === sp.gap) ?? summary.gaps[0];
	const page = Math.max(1, Number(sp.page ?? 1) || 1);
	const list = await api<{ items: GapItem[]; has_more: boolean; kind: 'track' | 'album' }>(`/admin/coverage/${gap.gap}`, { query: { user_id, page, limit: 50 } });
	const href = (g: string) => `/coverage?${new URLSearchParams({ gap: g, ...(user_id ? { user_id } : {}) })}`;
	return (
		<>
			<PageHeader title="Coverage" meta={`${summary.tracks.toLocaleString()} tracks · ${summary.albums.toLocaleString()} albums in ${user_id ? 'this library' : 'libraries'}`} />
			<div className="mb-4 flex flex-wrap items-center gap-2"><UrlFields fields={[{ name: 'user_id', placeholder: 'Only this user’s library (user id)', width: 'w-[320px]', mono: true }]} /></div>
			<div className="mb-6 grid gap-2 sm:grid-cols-2 xl:grid-cols-4">
				{summary.gaps.map((g) => {
					const covered = g.of ? 1 - g.missing / g.of : 1;
					return (
						<Link key={g.gap} href={href(g.gap)} className={cn('rounded-lg border bg-card p-3 hover:border-brand/60', g.gap === gap.gap && 'border-brand ring-1 ring-brand/40')}>
							<div className="text-[12px] text-muted-foreground">{g.label}</div>
							<div className="mt-1 flex items-baseline gap-2">
								<span className="text-[20px] font-medium tabular-nums">{g.missing.toLocaleString()}</span>
								<span className="text-[12px] text-muted-foreground">of {g.of.toLocaleString()} · {Math.round(covered * 100)}% covered</span>
							</div>
							<div className="mt-2"><Meter value={covered} tone={covered > 0.9 ? 'ok' : covered > 0.6 ? 'warn' : 'bad'} /></div>
						</Link>
					);
				})}
			</div>
			<h2 className="mb-2 text-[13px] font-medium">{gap.label}, most played first</h2>
			<div className="overflow-hidden rounded-lg border bg-card">
				{list.items.length === 0
					? <Empty>Nothing missing.</Empty>
					: (
							<table className="w-full text-[13px]">
								<tbody>
									{list.items.map(it => (
										<tr key={it.id} className="border-b last:border-0 hover:bg-accent/40">
											<td className="px-4 py-2">
												<Link href={`/${list.kind}s/${it.id}`} className="font-medium hover:underline">{it.title}</Link>
												<div className="text-[12px] text-muted-foreground">
													{it.artists}
													{it.album && it.album_id && <> · <Link href={`/albums/${it.album_id}`} className="hover:underline">{it.album}</Link></>}
												</div>
											</td>
											<td className="px-4 py-2 text-right whitespace-nowrap tabular-nums">{it.plays.toLocaleString()} <span className="text-[11px] text-muted-foreground">plays</span></td>
										</tr>
									))}
								</tbody>
							</table>
						)}
			</div>
			<Pager page={page} has_more={list.has_more} />
		</>
	);
}

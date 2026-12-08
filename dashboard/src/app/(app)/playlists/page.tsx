import type { Metadata } from 'next';
import Link from 'next/link';
import { Empty, PageHeader } from '@/components/kit/kit';
import { Pager } from '@/components/kit/pager';
import { SearchBox } from '@/components/kit/search_box';
import { Ago } from '@/components/kit/time';
import { api } from '@/lib/server/api';
import { cn } from '@/lib/utils';

export const metadata: Metadata = { title: 'Playlists' };

interface Item { id: string; title: string; user_id: string; username: string; public: boolean; archived: boolean; deleted: boolean; modified_at: string; own_tracks: number; rules: number }

export default async function PlaylistsPage({ searchParams }: PageProps<'/playlists'>) {
	const sp = await searchParams;
	const page = Math.max(1, Number(sp.page ?? 1) || 1);
	const data = await api<{ items: Item[]; has_more: boolean }>('/admin/playlists', { query: { q: typeof sp.q === 'string' ? sp.q : undefined, page, limit: 50 } });
	return (
		<>
			<PageHeader title="Playlists" meta="every user’s, newest change first" />
			<div className="mb-4"><SearchBox placeholder="Title, playlist id, owner name or email" className="w-full max-w-[360px]" /></div>
			<div className="overflow-hidden rounded-lg border bg-card">
				{data.items.length === 0
					? <Empty>No playlists found.</Empty>
					: (
							<table className="w-full text-[13px]">
								<tbody>
									{data.items.map(p => (
										<tr key={p.id} className={cn('border-b last:border-0 hover:bg-accent/40', p.deleted && 'text-muted-foreground')}>
											<td className="px-4 py-2">
												<Link href={`/playlists/${p.id}`} className={cn('font-medium hover:underline', p.deleted && 'line-through')}>{p.title}</Link>
												{p.public && <span className="ml-2 text-[11px] text-brand">public</span>}
												{p.archived && <span className="ml-2 text-[11px] text-muted-foreground">archived</span>}
											</td>
											<td className="px-2 py-2"><Link href={`/users/${p.user_id}`} className="text-muted-foreground hover:underline">{p.username}</Link></td>
											<td className="px-2 py-2 text-right whitespace-nowrap tabular-nums">{p.own_tracks.toLocaleString()} <span className="text-[11px] text-muted-foreground">tracks</span></td>
											<td className="px-2 py-2 text-right whitespace-nowrap text-[12px] text-muted-foreground">{p.rules ? `${p.rules} rules` : ''}</td>
											<td className="px-4 py-2 text-right whitespace-nowrap text-muted-foreground"><Ago value={p.modified_at} /></td>
										</tr>
									))}
								</tbody>
							</table>
						)}
			</div>
			<Pager page={page} has_more={data.has_more} />
		</>
	);
}

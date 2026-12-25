import type { Metadata } from 'next';
import Link from 'next/link';
import { NewAlbum } from '@/components/albums/new_album';
import { Cover } from '@/components/entity/artwork';
import { Empty, PageHeader } from '@/components/kit/kit';
import { SearchBox } from '@/components/kit/search_box';
import { Ago } from '@/components/kit/time';
import { api } from '@/lib/server/api';
import type { CatalogAlbum } from '@/lib/types';

export const metadata: Metadata = { title: 'Albums' };

type CustomAlbum = CatalogAlbum & { made_at: string; made_by: string | null };

/** Albums made in the dashboard: make one, or open one to upload its tracks, cover and music videos. */
export default async function AlbumsPage({ searchParams }: PageProps<'/albums'>) {
	const { q } = await searchParams;
	const query = typeof q === 'string' ? q.trim() : '';
	const { items } = await api<{ items: CustomAlbum[] }>('/admin/custom_albums', { query: { q: query || undefined, limit: 200 } });
	return (
		<>
			<PageHeader title="Albums" meta={`${items.length}${items.length === 200 ? '+' : ''} made here`} actions={<NewAlbum />} />
			<SearchBox placeholder="Album name" className="mb-4 max-w-[480px]" />
			{items.length === 0
				? (
						<div className="rounded-lg border bg-card">
							<Empty>{query ? `No albums made here match “${query}”.` : 'No albums made here yet. New album starts one; its tracks can be audio files you upload.'}</Empty>
						</div>
					)
				: (
						<div className="grid grid-cols-[repeat(auto-fill,minmax(168px,1fr))] gap-4">
							{items.map(a => (
								<Link key={a.id} href={`/albums/${a.id}`} className="group min-w-0 rounded-lg border bg-card p-3 hover:border-brand">
									<Cover thumbnails={a.thumbnails} animated={a.animated_artwork} size={142} rounded="rounded-md" className="mx-auto" />
									<div className="mt-2 truncate font-medium group-hover:underline">{a.name}</div>
									<div className="truncate text-[12px] text-muted-foreground">{a.artists.map(r => r.name).join(', ') || 'Unknown artist'}</div>
									<div className="mt-0.5 text-[11px] text-muted-foreground">
										{a.album_type?.toLowerCase() ?? 'album'} · {a.track_count ?? 0} tracks · <Ago value={a.made_at} />
									</div>
								</Link>
							))}
						</div>
					)}
		</>
	);
}

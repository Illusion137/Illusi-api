import type { Metadata } from 'next';
import Link from 'next/link';
import { redirect } from 'next/navigation';
import { NewAlbum } from '@/components/albums/new_album';
import { AuditTable } from '@/components/entity/audit_table';
import { Cover } from '@/components/entity/artwork';
import { ServiceIds, short_id } from '@/components/entity/entity';
import { TrackRows } from '@/components/entity/track_rows';
import { Empty, KV, Mono, Panel } from '@/components/kit/kit';
import { Ago } from '@/components/kit/time';
import { api } from '@/lib/server/api';
import { datetime } from '@/lib/format';
import type { AuditEntry, CatalogAlbum, CatalogTrack, Thumbnail } from '@/lib/types';

interface ArtistPage {
	artist: { id: string; name: string; description: string | null; primary_genre_name: string | null; service_ids: Record<string, string | number | null>; thumbnails: Thumbnail[]; album_count: number; track_count: number; created_at: string; modified_at: string };
	redirected_from: string | null;
	albums: (CatalogAlbum & { own: boolean })[];
	top_tracks: CatalogTrack[];
	similar: { id: string; name: string; thumbnails: Thumbnail[]; track_count: number }[];
	release_checks: { service: string; requested_at: string | null; checked_at: string | null }[];
	audit: AuditEntry[];
}

export async function generateMetadata({ params }: PageProps<'/artists/[id]'>): Promise<Metadata> {
	const d = await api<ArtistPage>(`/admin/artists/${(await params).id}`).catch(() => null);
	return { title: d?.artist.name ?? 'Artist' };
}

export default async function ArtistPageView({ params }: PageProps<'/artists/[id]'>) {
	const { id } = await params;
	const d = await api<ArtistPage>(`/admin/artists/${id}`);
	if (d.artist.id !== id) redirect(`/artists/${d.artist.id}`);
	const a = d.artist;
	const groups = new Map<string, ArtistPage['albums']>();
	for (const al of d.albums) {
		const key = !al.own ? 'Appears on' : al.album_type === 'SINGLE' ? 'Singles' : al.album_type === 'EP' ? 'EPs' : al.album_type === 'COMPILATION' ? 'Compilations' : 'Albums';
		groups.set(key, [...groups.get(key) ?? [], al]);
	}
	const order = ['Albums', 'EPs', 'Singles', 'Compilations', 'Appears on'];

	return (
		<>
			<nav className="mb-3 text-[12px] text-muted-foreground">Artists / <Mono>{short_id(a.id)}</Mono></nav>
			<header className="mb-6 flex flex-col gap-5 sm:flex-row sm:items-end">
				<Cover thumbnails={a.thumbnails} size={144} rounded="rounded-full" />
				<div className="min-w-0 flex-1">
					<div className="mb-1 text-[11px] font-medium tracking-[0.16em] text-muted-foreground uppercase">artist{a.primary_genre_name ? ` · ${a.primary_genre_name}` : ''}</div>
					<h1 className="text-[28px] leading-tight font-semibold tracking-[-0.015em]">{a.name}</h1>
					<div className="mt-1 text-muted-foreground">{a.album_count} releases · {a.track_count} tracks</div>
					<ServiceIds ids={a.service_ids} kind="artist" className="mt-3" />
				</div>
				<NewAlbum artist={{ id: a.id, name: a.name }} />
			</header>
			<div className="grid items-start gap-4 xl:grid-cols-[minmax(0,1fr)_340px]">
				<div className="space-y-4">
					<Panel title="Most played" flush>{d.top_tracks.length ? <TrackRows tracks={d.top_tracks} show_art /> : <Empty>No tracks.</Empty>}</Panel>
					{order.filter(k => groups.has(k)).map(k => (
						<Panel key={k} title={`${k} (${groups.get(k)!.length})`}>
							<div className="grid grid-cols-[repeat(auto-fill,minmax(132px,1fr))] gap-4">
								{groups.get(k)!.map(al => (
									<Link key={al.id} href={`/albums/${al.id}`} className="group min-w-0">
										<Cover thumbnails={al.thumbnails} animated={al.animated_artwork} size={132} className="w-full! h-auto! aspect-square transition-opacity group-hover:opacity-85" />
										<div className="mt-1.5 truncate font-medium group-hover:underline">{al.name}</div>
										<div className="text-[12px] text-muted-foreground">
											{al.release_date ? new Date(al.release_date).getFullYear() : '—'}
											{!al.own && al.artist && <> · {al.artist.name}</>}
											{al.animated_artwork && <span className="ml-1 text-brand">· animated</span>}
										</div>
									</Link>
								))}
							</div>
						</Panel>
					))}
				</div>
				<div className="space-y-4">
					{a.description && <Panel title="About"><p className="line-clamp-[12] whitespace-pre-line text-muted-foreground">{a.description}</p></Panel>}
					<Panel title="Details">
						<KV rows={[
							['Id', <Mono key="i">{a.id}</Mono>],
							['Created', datetime(a.created_at)],
							['Modified', datetime(a.modified_at)]
						]} />
						<div className="mt-3 text-[12px]"><Link href={`/tables/artists_table?id=${a.id}&open=1`} className="text-brand-2 hover:underline">Edit row in Tables</Link></div>
					</Panel>
					<Panel title="New-release checks" flush>
						{d.release_checks.length === 0
							? <Empty>Never checked.</Empty>
							: (
									<table className="w-full">
										<tbody>
											{d.release_checks.map(c => (
												<tr key={c.service} className="border-b last:border-0">
													<td className="px-4 py-2">{c.service}</td>
													<td className="px-4 py-2 text-right text-muted-foreground">{c.checked_at ? <>checked <Ago value={c.checked_at} /></> : 'requested, not checked'}</td>
												</tr>
											))}
										</tbody>
									</table>
								)}
					</Panel>
					<Panel title={`Similar artists (${d.similar.length})`}>
						{d.similar.length === 0
							? <p className="text-muted-foreground">None recorded.</p>
							: (
									<ul className="space-y-1.5">
										{d.similar.map(s => (
											<li key={s.id}>
												<Link href={`/artists/${s.id}`} className="flex items-center gap-2 hover:underline">
													<Cover thumbnails={s.thumbnails} size={24} rounded="rounded-full" />
													<span className="truncate">{s.name}</span>
													<span className="ml-auto text-[12px] text-muted-foreground">{s.track_count}</span>
												</Link>
											</li>
										))}
									</ul>
								)}
					</Panel>
				</div>
				<Panel title="History" flush className="xl:col-span-2"><AuditTable items={d.audit} /></Panel>
			</div>
		</>
	);
}

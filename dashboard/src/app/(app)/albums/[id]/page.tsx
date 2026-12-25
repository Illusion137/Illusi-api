import type { Metadata } from 'next';
import Link from 'next/link';
import { redirect } from 'next/navigation';
import { AlbumDetailsEditor, AlbumTracklistEditor } from '@/components/albums/album_editor';
import { AlbumCoverUpload } from '@/components/albums/new_album';
import { AuditTable } from '@/components/entity/audit_table';
import { AnimatedShape, Cover } from '@/components/entity/artwork';
import { ServiceIds, short_id } from '@/components/entity/entity';
import { TrackRows } from '@/components/entity/track_rows';
import { KV, Mark, Mono, Panel } from '@/components/kit/kit';
import { Ago } from '@/components/kit/time';
import { api } from '@/lib/server/api';
import { datetime } from '@/lib/format';
import { track_length } from '@/lib/format_media';
import type { AnimatedLookup, AuditEntry, CatalogAlbum, CatalogTrack } from '@/lib/types';
import { CheckAnimated } from './check_animated';

interface AlbumPage {
	album: CatalogAlbum; redirected_from: string | null; tracks: CatalogTrack[]; animated_artwork_lookup: AnimatedLookup | null; audit: AuditEntry[];
	/** Made in the dashboard */
	custom: { artwork_id: string | null; created_by: string | null; created_at: string; uploaded_track_ids: string[] } | null;
}

export async function generateMetadata({ params }: PageProps<'/albums/[id]'>): Promise<Metadata> {
	const d = await api<AlbumPage>(`/admin/albums/${(await params).id}`).catch(() => null);
	return { title: d?.album.name ?? 'Album' };
}

export default async function AlbumPageView({ params }: PageProps<'/albums/[id]'>) {
	const { id } = await params;
	const d = await api<AlbumPage>(`/admin/albums/${id}`);
	if (d.album.id !== id) redirect(`/albums/${d.album.id}`);
	const a = d.album;
	const total_ms = d.tracks.reduce((s, t) => s + (t.duration_ms ?? 0), 0);
	const plays = d.tracks.reduce((s, t) => s + (t.plays ?? 0), 0);
	const stored = d.tracks.filter(t => t.has_media).length;
	const with_lyrics = d.tracks.filter(t => t.has_lyrics).length;
	const analyzed = d.tracks.filter(t => t.sample_data).length;
	const look = d.animated_artwork_lookup;

	return (
		<>
			<nav className="mb-3 text-[12px] text-muted-foreground"><Link href="/albums" className="hover:underline">Albums</Link> / <Mono>{short_id(a.id)}</Mono></nav>
			<header className="mb-6 flex flex-col gap-5 sm:flex-row sm:items-end">
				<Cover thumbnails={a.thumbnails} animated={a.animated_artwork} size={176} rounded="rounded-lg" className="shadow-[0_8px_40px_-12px_rgb(0_0_0/0.6)]" />
				<div className="min-w-0">
					<div className="mb-1 text-[11px] font-medium tracking-[0.16em] text-muted-foreground uppercase">{a.album_type?.toLowerCase() ?? 'album'}{a.explicit ? ' · explicit' : ''}</div>
					<h1 className="text-[28px] leading-tight font-semibold tracking-[-0.015em]">{a.name}</h1>
					<div className="mt-1 text-muted-foreground">
						{a.artists.length ? a.artists.map((r, i) => <span key={r.id}>{i > 0 && ', '}<Link href={`/artists/${r.id}`} className="text-foreground hover:underline">{r.name}</Link></span>) : 'Unknown artist'}
						{a.release_date && <> · {new Date(a.release_date).getFullYear()}</>}
						{' · '}{d.tracks.length} tracks · {track_length(total_ms)}
					</div>
					<div className="mt-3 flex flex-wrap gap-x-5 gap-y-1">
						<Mark tone={stored === d.tracks.length ? 'ok' : stored ? 'warn' : 'idle'}>{stored}/{d.tracks.length} media</Mark>
						<Mark tone={with_lyrics === d.tracks.length ? 'ok' : with_lyrics ? 'warn' : 'idle'}>{with_lyrics}/{d.tracks.length} lyrics</Mark>
						<Mark tone={analyzed === d.tracks.length ? 'ok' : analyzed ? 'warn' : 'idle'}>{analyzed}/{d.tracks.length} analyzed</Mark>
						<span className="text-[12px] text-muted-foreground">{plays.toLocaleString()} plays</span>
						{d.custom && <Mark tone="idle">made here <Ago value={d.custom.created_at} /></Mark>}
					</div>
					{d.custom && <div className="mt-3"><AlbumCoverUpload album_id={a.id} has_cover={d.custom.artwork_id !== null} /></div>}
				</div>
			</header>
			<div className="grid items-start gap-4 xl:grid-cols-[minmax(0,1fr)_360px]">
				{d.custom
					? <AlbumTracklistEditor album_id={a.id} tracks={d.tracks} />
					: <Panel title="Tracks" flush><TrackRows tracks={d.tracks} numbered /></Panel>}
				<div className="space-y-4">
					{d.custom && <AlbumDetailsEditor key={a.modified_at} album={a} uploaded_tracks={d.custom.uploaded_track_ids.length} />}
					<Panel
						title="Animated cover"
						aside={look ? <Mark tone={look.status === 'found' ? 'ok' : look.status === 'failed' ? 'bad' : 'idle'}>{look.status}</Mark> : <Mark tone="idle">not looked up</Mark>}
					>
						{a.animated_artwork && (
							<div className="mb-3 flex items-end gap-3">
								{a.animated_artwork.square && <AnimatedShape label="square" file={a.animated_artwork.square} bg_color={a.animated_artwork.bg_color} />}
								{a.animated_artwork.tall && <AnimatedShape label="tall" file={a.animated_artwork.tall} bg_color={a.animated_artwork.bg_color} />}
							</div>
						)}
						<KV rows={[
							['Apple Music id', look ? <Mono key="a">{look.applemusic_id}</Mono> : <Mono key="a">{a.service_ids.applemusic_id ?? '—'}</Mono>],
							!!look && ['Checked', <Ago key="c" value={look.checked_at} />],
							!!look && ['Next check', <span key="n" title={datetime(look.next_check_at)}>{look.next_check_at ? new Date(look.next_check_at).toLocaleDateString() : '—'}</span>],
							!!look?.attempts && ['Failed attempts', look.attempts],
							!!look?.error && ['Error', <span key="e" className="text-destructive">{look.error}</span>],
							!!look?.bg_color && ['Background', <span key="b" className="inline-flex items-center gap-2"><span className="size-3 rounded-sm border" style={{ background: `#${look.bg_color}` }} /><Mono>#{look.bg_color}</Mono></span>]
						]} />
						<div className="mt-3"><CheckAnimated album_id={a.id} disabled={!a.service_ids.applemusic_id} /></div>
					</Panel>
					<Panel title="Details">
						<KV rows={[
							['Id', <Mono key="i">{a.id}</Mono>],
							['Service ids', <ServiceIds key="s" ids={a.service_ids} kind="album" />],
							['Released', a.release_date ? datetime(a.release_date) : null],
							['Track count', a.track_count],
							['Created', datetime(a.created_at)],
							['Modified', datetime(a.modified_at)]
						]} />
						<div className="mt-3 text-[12px]"><Link href={`/tables/albums_table?id=${a.id}&open=1`} className="text-brand-2 hover:underline">Edit row in Tables</Link></div>
					</Panel>
					{a.thumbnails.length > 0 && (
						<Panel title={`Artwork (${a.thumbnails.length})`}>
							<div className="flex flex-wrap gap-2">
								{a.thumbnails.map(t => (
									<a key={t.url} href={t.url} target="_blank" rel="noopener noreferrer" title={`${t.width ?? '?'}×${t.height ?? '?'}`} className="group">
										{/* eslint-disable-next-line @next/next/no-img-element -- remote art */}
										<img src={t.url} alt="" loading="lazy" className="size-16 rounded border object-cover group-hover:border-brand" />
										<div className="mt-0.5 text-center font-mono text-[10px] text-muted-foreground">{t.width ?? '?'}px</div>
									</a>
								))}
							</div>
						</Panel>
					)}
				</div>
				<Panel title="History" flush className="xl:col-span-2"><AuditTable items={d.audit} /></Panel>
			</div>
		</>
	);
}

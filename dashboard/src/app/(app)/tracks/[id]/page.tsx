import type { Metadata } from 'next';
import { DownloadIcon } from 'lucide-react';
import Link from 'next/link';
import { redirect } from 'next/navigation';
import { AuditTable } from '@/components/entity/audit_table';
import { ServiceIds, short_id } from '@/components/entity/entity';
import { Empty, KV, Mark, Mono, Panel } from '@/components/kit/kit';
import { Ago } from '@/components/kit/time';
import { MergeTray } from '@/components/tracks/merge_tray';
import { Cover } from '@/components/entity/artwork';
import { ArtworkPanel, ItunesPanel, ListenPanel, LyricsPanel, RoughLyricsPanel, track_art } from '@/components/track/insight_panels';
import type { TrackInsight } from '@/components/track/insight_panels';
import { PlaybackProvider } from '@/components/track/playback';
import { Button } from '@/components/ui/button';
import { api } from '@/lib/server/api';
import { datetime } from '@/lib/format';
import { track_length } from '@/lib/format_media';
import { service_url } from '@/lib/services';
import type { TrackDetail } from '@/lib/types';
import { CreditsEditor, DeleteMedia, ServiceIdsEditor, TrackActions, UseUpload } from './editors';

export async function generateMetadata({ params }: PageProps<'/tracks/[id]'>): Promise<Metadata> {
	const { id } = await params;
	const d = await api<TrackDetail>(`/admin/tracks/${encodeURIComponent(id)}`).catch(() => null);
	return { title: d?.track.title ?? 'Track' };
}

export default async function TrackPage({ params }: PageProps<'/tracks/[id]'>) {
	const { id } = await params;
	const [d, insight] = await Promise.all([
		api<TrackDetail>(`/admin/tracks/${encodeURIComponent(id)}`),
		api<TrackInsight>(`/admin/tracks/${encodeURIComponent(id)}/insight`)
	]);
	if (d.track.id !== id) redirect(`/tracks/${d.track.id}`);
	const resource = insight.view.resource_id ?? d.media[0]?.resource_id ?? null;
	const t = d.track;
	const sids = d.service_ids ?? {};
	const primary_album = d.credits?.albums.find(a => a.primary);
	const download_name = `${d.credits?.artists.map(a => a.name).join(', ') ?? t.artists.join(', ')} - ${t.title}`;
	const download = (resource_id: string) => `/api/download/${resource_id}?name=${encodeURIComponent(download_name)}`;

	return (
		<PlaybackProvider src={resource ? `/api/stream/media/${resource}` : null} duration_ms={t.duration_ms ?? 0}>
			<nav className="mb-2 text-[12px] text-muted-foreground"><Link href="/tracks" className="hover:text-foreground">Tracks</Link> / <Mono>{short_id(t.id)}</Mono></nav>
			<div className="mb-6 flex flex-wrap items-end gap-5">
				<Cover thumbnails={track_art(insight)} animated={insight.view.album?.animated_artwork} track_animated={insight.view.animated_artwork} artwork_id={insight.view.artwork_id} size={120} rounded="rounded-lg" />
				<div className="min-w-0 flex-1">
					<h1 className="text-[22px] font-semibold tracking-[-0.01em]">{t.title}</h1>
					<div className="mt-0.5 text-muted-foreground">
						{d.credits?.artists.map((a, i) => <span key={a.id}>{i > 0 && ', '}<Link href={`/artists/${a.id}`} className="hover:text-foreground hover:underline">{a.name}</Link></span>) ?? t.artists.join(', ')}
						{primary_album && <> · <Link href={`/albums/${primary_album.id}`} className="hover:text-foreground hover:underline">{primary_album.name}</Link></>}
						<span className="ml-2 font-mono text-[12px]">{track_length(t.duration_ms)}</span>
					</div>
					<div className="mt-2 flex flex-wrap gap-3">
						{t.backpacked && <Mark tone="warn">backpacked {t.backpacked_at && <Ago value={t.backpacked_at} />}</Mark>}
						{t.imported && <Mark tone="idle">imported</Mark>}
						{d.redirected_from && <Mark tone="idle">redirected from {short_id(d.redirected_from)}</Mark>}
						<span className="text-[12px] text-muted-foreground">{insight.usage.plays.toLocaleString()} plays · in {insight.usage.listeners} librar{insight.usage.listeners === 1 ? 'y' : 'ies'}</span>
					</div>
				</div>
				<TrackActions track={t} />
			</div>
			<MergeTray current_id={t.id} />
			<div className="grid items-start gap-4 xl:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
				<ListenPanel insight={insight} duration_ms={t.duration_ms ?? 0} download={resource ? download(resource) : null} />
				<LyricsPanel insight={insight} track_id={t.id} />
				<ArtworkPanel insight={insight} />
				<ItunesPanel insight={insight} />
				<Panel title="Overview">
					<KV rows={[
						['Id', <Mono key="i">{t.id}</Mono>],
						['Service ids', <ServiceIds key="s" ids={d.service_ids} kind="track" />],
						['Length', track_length(t.duration_ms)],
						['Created', datetime(t.created_at)],
						['Modified', datetime(t.modified_at)]
					]} />
				</Panel>
				{d.credits && <CreditsEditor track_id={t.id} credits={d.credits} />}
				<Panel title={`Media (${d.media.length})`} flush className="xl:col-span-2">
					{d.media.length === 0
						? <Empty>No stored media.</Empty>
						: (
								<div className="overflow-x-auto">
									<table className="w-full">
										<thead className="text-left text-[12px] text-muted-foreground">
											<tr className="border-b"><th className="px-4 py-2 font-normal">Resource</th><th className="px-2 py-2 font-normal">Quality</th><th className="px-2 py-2 font-normal">Uploaded by</th><th className="px-2 py-2 font-normal">Uploaded</th><th className="px-4 py-2" /></tr>
										</thead>
										<tbody>
											{d.media.map(m => (
												<tr key={m.id} className="border-b last:border-0">
													<td className="px-4 py-2"><Mono>{m.resource_id}</Mono></td>
													<td className="px-2 py-2">{m.quality ?? '—'}</td>
													<td className="px-2 py-2">{m.uploaded_by ? <Link href={`/users/${m.uploaded_by}`} className="hover:underline">{m.uploader ?? short_id(m.uploaded_by)}</Link> : '—'}</td>
													<td className="px-2 py-2 text-muted-foreground"><Ago value={m.created_at} /></td>
													<td className="px-4 py-2 text-right">
														<span className="inline-flex items-center gap-1">
															<Button variant="ghost" size="icon-xs" asChild><a href={download(m.resource_id)} download title="Download" aria-label="Download"><DownloadIcon /></a></Button>
															<DeleteMedia media={m} track_title={t.title} />
														</span>
													</td>
												</tr>
											))}
										</tbody>
									</table>
								</div>
							)}
				</Panel>
				<ServiceIdsEditor track_id={t.id} service_ids={d.service_ids} />
				{d.youtube_uploads.length > 0 && (
					<Panel title={`Kept YouTube uploads (${d.youtube_uploads.length})`} flush>
						<p className="px-4 pt-3 text-[12px] text-muted-foreground">Other uploads of this song found through merges and contributions. When the current one stops playing, the track switches to the newest live one.</p>
						<table className="mt-2 w-full">
							<tbody>
								{d.youtube_uploads.map((u) => {
									const current = sids.youtube_id === u.youtube_id;
									return (
										<tr key={u.youtube_id} className="border-t">
											<td className="px-4 py-2"><a href={service_url('youtube_id', u.youtube_id, 'track') ?? '#'} target="_blank" rel="noopener noreferrer" className="font-mono text-[12px] hover:underline">{u.youtube_id}</a></td>
											<td className="px-2 py-2">
												<span className="inline-flex gap-3">
													{current && <Mark tone="ok">current</Mark>}
													{u.unavailable_at ? <Mark tone="bad">dead since {datetime(u.unavailable_at)}</Mark> : !current && <Mark tone="idle">live</Mark>}
												</span>
											</td>
											<td className="px-2 py-2 text-muted-foreground"><Ago value={u.created_at} /></td>
											<td className="px-4 py-2 text-right">{!current && !u.unavailable_at && <UseUpload track_id={t.id} title={t.title} youtube_id={u.youtube_id} current={sids.youtube_id == null ? null : String(sids.youtube_id)} />}</td>
										</tr>
									);
								})}
							</tbody>
						</table>
					</Panel>
				)}
				<Panel title={`Unavailable reports (${d.reports.length})`} flush>
					{d.reports.length === 0
						? <Empty>None.</Empty>
						: (
								<table className="w-full">
									<tbody>
										{d.reports.map(r => (
											<tr key={`${r.user_id}${r.service}`} className="border-b last:border-0">
												<td className="px-4 py-2"><Link href={`/users/${r.user_id}`} className="hover:underline">{r.username ?? short_id(r.user_id)}</Link></td>
												<td className="px-2 py-2">{r.service}</td>
												<td className="px-2 py-2 text-muted-foreground">{r.reason ?? '—'}</td>
												<td className="px-4 py-2 text-right text-muted-foreground"><Ago value={r.modified_at} /></td>
											</tr>
										))}
									</tbody>
								</table>
							)}
				</Panel>
				<Panel title="Research" flush>
					{d.research.length === 0
						? <Empty>Not started.</Empty>
						: (
								<table className="w-full">
									<tbody>
										{d.research.map(r => (
											<tr key={r.service} className="border-b last:border-0">
												<td className="px-4 py-2">{r.service}</td>
												<td className="px-2 py-2"><Mark tone={r.status === 'FOUND' ? 'ok' : r.status === 'NOT_FOUND' ? 'bad' : 'idle'}>{r.status.toLowerCase().replace('_', ' ')}</Mark></td>
												<td className="px-2 py-2"><Mono>{r.found_value ?? '—'}</Mono></td>
												<td className="px-4 py-2 text-right text-muted-foreground"><Ago value={r.checked_at} /></td>
											</tr>
										))}
									</tbody>
								</table>
							)}
				</Panel>
				<Panel title="Recent audit entries" flush className="xl:col-span-2">
					<AuditTable items={d.audit} />
				</Panel>
				<RoughLyricsPanel insight={insight} />
			</div>
		</PlaybackProvider>
	);
}

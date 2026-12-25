import { DownloadIcon } from 'lucide-react';
import { Mark, Mono, Panel } from '@/components/kit/kit';
import { Ago } from '@/components/kit/time';
import { AnimatedShape, is_synced_animated_artwork, uploaded_artwork_url } from '@/components/entity/artwork';
import { Button } from '@/components/ui/button';
import { track_length } from '@/lib/format_media';
import type { AnimatedArtwork, Thumbnail, TrackAnimatedArtwork } from '@/lib/types';
import { AnimatedArtworkUpload, RemoveAnimatedArtwork } from './animated_artwork_upload';
import { LyricsWorkbench } from './lyrics_workbench';
import type { LyricsLookup, LyricsVersion } from './lyrics_workbench';
import { GeniusLookup } from './genius_lookup';
import { LyricsUpload } from './lyrics_upload';
import { PlayButton } from './playback';
import { bar_starts } from './rough_lyrics';
import { RoughLyrics } from './rough_lyrics_view';
import { Timeline } from './timeline';
import type { TimelineData } from './timeline';

export interface TrackInsight {
	view: {
		id: string;
		duration_ms: number | null;
		thumbnails: Thumbnail[];
		/** A user's uploaded artwork (imported tracks). */
		artwork_id: string | null;
		artwork_edited_at: string | null;
		/** The track's own animated artwork, uploaded here. */
		animated_artwork: TrackAnimatedArtwork | null;
		album: { id: string; name: string; animated_artwork: AnimatedArtwork | null } | null;
		itunes: Record<string, unknown> | null;
		sample_data: Record<string, number | string> | null;
		resource_id: string | null;
		has_media: boolean;
	};
	usage: { plays: number; listeners: number };
	analysis: (Omit<TimelineData, 'duration_ms'> & {
		resource_id: string; status: string; attempts: number; attempted_at: string; duration_ms: number | null;
		rhythm_bpm: number | null; rhythm_confidence: number | null; grid_beats: number[] | null;
		models: Record<string, string | null>;
	}) | null;
	alignment: { status: string; attempts: number; attempted_at: string; model: string | null; words: string[] | null; word_times: number[] | null; repeats: number[] | null } | null;
	lyrics: LyricsVersion[];
	lyrics_lookups: LyricsLookup[];
	sample_lookups: { source: string; status: string; attempts: number; attempted_at: string; source_ref: string | null }[];
}

const tone = (status: string) => (status === 'DONE' || status === 'FOUND' ? 'ok' : status === 'PENDING' ? 'idle' : 'bad');
/** Analyzer features on a 0-1 scale (brightness is a spectral centroid in Hz, shown as a number). */
const FEATURES = ['danceability', 'arousal', 'valence', 'acousticness', 'instrumentalness', 'speechiness', 'liveness'];

export function ListenPanel({ insight: d, duration_ms, download }: { insight: TrackInsight; duration_ms: number; download: string | null }) {
	const a = d.analysis;
	const s = d.view.sample_data;
	return (
		<Panel title="Listen & analysis" aside={a ? <Mark tone={tone(a.status)}>{a.status.toLowerCase()}</Mark> : <Mark tone="idle">not analyzed</Mark>} className="xl:col-span-2">
			<div className="mb-4 flex flex-wrap items-center justify-between gap-3">
				<div className="flex items-center gap-3">
					<PlayButton />
					{download && <Button variant="outline" size="sm" asChild><a href={download} download><DownloadIcon />Download</a></Button>}
				</div>
				{s && (
					<div className="flex flex-wrap items-baseline gap-x-5 gap-y-1">
						<Stat label="key" value={String(s.key)} />
						<Stat label="tempo" value={`${Math.round(Number(s.tempo))} bpm`} />
						{a?.rhythm_bpm && <Stat label="beat grid" value={`${a.rhythm_bpm.toFixed(1)} bpm`} />}
						<Stat label="mood" value={String(s.mood).toLowerCase()} />
						{typeof s.brightness === 'number' && <Stat label="brightness" value={`${Math.round(s.brightness)} Hz`} />}
					</div>
				)}
			</div>
			{a
				? <Timeline data={{ ...a, duration_ms: a.duration_ms ?? duration_ms }} />
				: <p className="text-muted-foreground">The analyzer hasn&apos;t run on this track{d.view.has_media ? '' : ' (no stored media)'}.</p>}
			{s && (
				<div className="mt-4 grid grid-cols-2 gap-x-6 gap-y-2 sm:grid-cols-4">
					{FEATURES.filter(f => typeof s[f] === 'number').map(f => (
						<div key={f}>
							<div className="flex justify-between text-[12px]"><span className="text-muted-foreground">{f}</span><span className="font-mono tabular-nums">{Number(s[f]).toFixed(2)}</span></div>
							<div className="mt-1 h-1 rounded-full bg-muted"><div className="h-full rounded-full bg-brand" style={{ width: `${Math.min(100, Number(s[f]) * 100)}%` }} /></div>
						</div>
					))}
				</div>
			)}
			<div className="mt-4 grid gap-x-6 gap-y-1 border-t pt-3 text-[12px] md:grid-cols-3">
				<Job label="Vocals, beats & words" status={a?.status} at={a?.attempted_at} detail={a ? `${a.attempts} attempt${a.attempts === 1 ? '' : 's'} · ${a.resource_id}` : null} />
				<Job label="Alignment" status={d.alignment?.status} at={d.alignment?.attempted_at} detail={d.alignment ? `${d.alignment.model ?? ''} · ${d.alignment.words?.length ?? 0} words · ${(d.alignment.repeats?.length ?? 0) / 3} repeats` : null} />
				{d.sample_lookups.map(l => <Job key={l.source} label={`Mood & tempo (${l.source})`} status={l.status} at={l.attempted_at} detail={l.source_ref} />)}
			</div>
			{a && (
				<details className="mt-2 text-[12px]">
					<summary className="cursor-pointer text-muted-foreground">Models</summary>
					<div className="mt-1 grid grid-cols-[max-content_1fr] gap-x-4 font-mono text-[11px]">
						{Object.entries(a.models).filter(([, m]) => m).map(([k, m]) => [<span key={`k${k}`} className="text-muted-foreground">{k}</span>, <span key={`v${k}`}>{m}</span>])}
					</div>
				</details>
			)}
		</Panel>
	);
}

function Stat({ label, value }: { label: string; value: string }) {
	return <span className="text-[12px] text-muted-foreground">{label} <span className="ml-1 text-[15px] font-medium text-foreground">{value}</span></span>;
}

function Job({ label, status, at, detail }: { label: string; status: string | undefined; at: string | undefined; detail: string | null | undefined }) {
	return (
		<div className="min-w-0">
			<div className="flex items-baseline gap-2">
				<span>{label}</span>
				{status ? <Mark tone={tone(status)}>{status.toLowerCase().replace('_', ' ')}</Mark> : <Mark tone="idle">never</Mark>}
				{at && <span className="text-muted-foreground"><Ago value={at} /></span>}
			</div>
			{detail && <div className="truncate font-mono text-[11px] text-muted-foreground" title={detail}>{detail}</div>}
		</div>
	);
}

export function LyricsPanel({ insight: d, track_id }: { insight: TrackInsight; track_id: string }) {
	return (
		<Panel title={`Lyrics (${d.lyrics.length})`} aside={<div className="flex items-center gap-1"><GeniusLookup track_id={track_id} /><LyricsUpload track_id={track_id} /></div>} className="xl:col-span-2">
			<LyricsWorkbench versions={d.lyrics} lookups={d.lyrics_lookups} />
		</Panel>
	);
}

/**
 * Every word the analyzer heard, in order, broken into lines. Prefers the alignment's words (Whisper on the
 * separated vocals) over the first pass's; hidden until the track is analyzed.
 */
export function RoughLyricsPanel({ insight: d }: { insight: TrackInsight }) {
	const a = d.analysis;
	if (!a || a.status !== 'DONE') return null;
	const al = d.alignment;
	const aligned = al?.status === 'DONE' && al.words?.length && al.word_times ? { words: al.words, word_times: al.word_times } : null;
	const heard = aligned ?? (a.words?.length && a.word_times ? { words: a.words, word_times: a.word_times } : null);
	if (!heard) return null;
	const bars = bar_starts(a.downbeats, a.grid_beats ?? a.beats);
	return <RoughLyrics words={heard.words} word_times={heard.word_times} bars={bars} repeats={al?.status === 'DONE' ? al.repeats : null} info={`${heard.words.length} words · ${aligned ? 'alignment' : 'first pass'}${bars.length < 2 ? ' · no beat grid' : ''}`} />;
}

/** The track's thumbnails, or the iTunes match's artwork (at 600 px) when it has none of its own. */
export function track_art(d: TrackInsight): Thumbnail[] {
	if (d.view.thumbnails.length) return d.view.thumbnails;
	const url = d.view.itunes?.artwork_url;
	return typeof url === 'string' ? [{ url: url.replace(/\/\d+x\d+bb\./u, '/600x600bb.'), width: 600, height: 600 }] : [];
}

export function ArtworkPanel({ insight: d }: { insight: TrackInsight }) {
	const album = d.view.album;
	const animated = album?.animated_artwork;
	const own = d.view.animated_artwork;
	const uploaded = d.view.artwork_id;
	const synced = own ? is_synced_animated_artwork(own.duration_ms, d.view.duration_ms) : false;
	return (
		<Panel title="Artwork" aside={<AnimatedArtworkUpload track_id={d.view.id} duration_ms={d.view.duration_ms} replacing={own !== null} />}>
			{(own || uploaded) && (
				<div className="mb-3 flex flex-wrap items-end gap-3 border-b pb-3">
					{own && (
						<div>
							<AnimatedShape label="track" file={own} width={own.height && own.width && own.height > own.width ? 90 : 120} rounded="rounded" labelClassName="mt-0.5 text-[10px] text-brand" />
							<div className="mt-1 flex items-center gap-2 text-[11px]">
								<span className="font-mono text-muted-foreground">{track_length(own.duration_ms)}</span>
								<Mark tone={synced ? 'ok' : 'idle'}>{synced ? 'in step with the track' : 'loops'}</Mark>
								<RemoveAnimatedArtwork track_id={d.view.id} />
							</div>
						</div>
					)}
					{uploaded && (
						<a href={uploaded_artwork_url(uploaded)} target="_blank" rel="noopener noreferrer" className="group" title="Uploaded by a user">
							{/* eslint-disable-next-line @next/next/no-img-element -- served by the API through the relay */}
							<img src={uploaded_artwork_url(uploaded)} alt="" loading="lazy" className="size-[120px] rounded border object-cover group-hover:border-brand" />
							<div className="mt-0.5 font-mono text-[10px] text-brand">uploaded{d.view.artwork_edited_at && <> · <Ago value={d.view.artwork_edited_at} /></>}</div>
						</a>
					)}
					<p className="max-w-[260px] text-[12px] text-muted-foreground">
						{own ? 'The app shows the track\'s animated artwork over the album\'s cover' : 'The app shows the uploaded artwork over the catalog\'s'}
						{own && synced && ', seeking and pausing with the track like a music video'}.
					</p>
				</div>
			)}
			<div className="flex flex-wrap items-end gap-3">
				{track_art(d).map(t => (
					<a key={t.url} href={t.url} target="_blank" rel="noopener noreferrer" className="group" title={t.url}>
						{/* eslint-disable-next-line @next/next/no-img-element -- remote art */}
						<img src={t.url} alt="" loading="lazy" className="size-20 rounded border object-cover group-hover:border-brand" />
						<div className="mt-0.5 font-mono text-[10px] text-muted-foreground">{t.width ?? '?'}×{t.height ?? '?'}</div>
					</a>
				))}
				{animated?.square && (
					<AnimatedShape label="square" file={animated.square} width={80} bg_color={animated.bg_color} rounded="rounded" labelClassName="mt-0.5 text-[10px] text-brand" />
				)}
				{animated?.tall && (
					<AnimatedShape label="tall" file={animated.tall} width={80} bg_color={animated.bg_color} rounded="rounded" labelClassName="mt-0.5 text-[10px] text-brand" />
				)}
				{track_art(d).length === 0 && !animated?.square && !animated?.tall && !own && !uploaded && <p className="text-muted-foreground">No artwork.</p>}
			</div>
		</Panel>
	);
}

export function ItunesPanel({ insight: d }: { insight: TrackInsight }) {
	const it = d.view.itunes;
	if (!it) return null;
	const rows = Object.entries(it).filter(([, v]) => v !== null && v !== '' && typeof v !== 'object');
	return (
		<Panel title="iTunes match">
			<dl className="grid grid-cols-[max-content_minmax(0,1fr)] gap-x-4 gap-y-1 text-[12px]">
				{rows.map(([k, v]) => [<dt key={`k${k}`} className="font-mono text-muted-foreground">{k}</dt>, <dd key={`v${k}`} className="truncate"><Mono>{String(v)}</Mono></dd>])}
			</dl>
		</Panel>
	);
}

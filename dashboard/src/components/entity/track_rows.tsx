import Link from 'next/link';
import { Mark } from '@/components/kit/kit';
import { track_length } from '@/lib/format_media';
import type { CatalogTrack } from '@/lib/types';
import { Cover } from './artwork';

/** A dense track list: number or art, title and artists, length, and what the catalog has for each. */
export function TrackRows({ tracks, numbered, show_art }: { tracks: CatalogTrack[]; numbered?: boolean; show_art?: boolean }) {
	return (
		<div className="overflow-x-auto">
			<table className="w-full">
				<thead className="text-left text-[12px] text-muted-foreground">
					<tr className="border-b">
						<th className="w-10 px-4 py-2 font-normal">{numbered ? '#' : ''}</th>
						<th className="px-2 py-2 font-normal">Title</th>
						<th className="px-2 py-2 font-normal">Length</th>
						<th className="px-2 py-2 font-normal">Media</th>
						<th className="px-2 py-2 font-normal">Lyrics</th>
						<th className="px-2 py-2 font-normal">Analysis</th>
						<th className="px-2 py-2 text-right font-normal">Plays</th>
						<th className="px-4 py-2 text-right font-normal">In libraries</th>
					</tr>
				</thead>
				<tbody>
					{tracks.map((t, i) => (
						<tr key={t.id} className="border-b last:border-0 hover:bg-accent/40">
							<td className="px-4 py-1.5 font-mono text-[12px] text-muted-foreground">
								{show_art ? <Cover thumbnails={t.thumbnails} artwork_id={t.artwork_id} size={32} rounded="rounded" /> : numbered ? (t.track_number ?? i + 1) : null}
							</td>
							<td className="px-2 py-1.5">
								<Link href={`/tracks/${t.id}`} className="font-medium hover:underline">{t.title}</Link>
								{t.explicit && <span className="ml-1.5 rounded-sm bg-muted px-1 text-[10px] text-muted-foreground">E</span>}
								<div className="text-[12px] text-muted-foreground">
									{t.artists.map((a, j) => <span key={a.id}>{j > 0 && ', '}<Link href={`/artists/${a.id}`} className="hover:underline">{a.name}</Link></span>)}
								</div>
							</td>
							<td className="px-2 py-1.5 font-mono text-[12px]">{track_length(t.duration_ms)}</td>
							<td className="px-2 py-1.5">{t.has_media ? <Mark tone="ok">stored</Mark> : t.backpacked ? <Mark tone="bad">backpacked</Mark> : <Mark tone="idle">streamed</Mark>}</td>
							<td className="px-2 py-1.5">{t.has_lyrics ? <Mark tone="ok">{t.lyrics && t.lyrics > 1 ? `${t.lyrics} versions` : 'yes'}</Mark> : <Mark tone="idle">none</Mark>}</td>
							<td className="px-2 py-1.5 text-[12px] whitespace-nowrap">{t.sample_data ? <span>{t.sample_data.key} · {Math.round(t.sample_data.tempo)} bpm · {t.sample_data.mood.toLowerCase()}</span> : <span className="text-muted-foreground">—</span>}</td>
							<td className="px-2 py-1.5 text-right tabular-nums">{(t.plays ?? 0).toLocaleString()}</td>
							<td className="px-4 py-1.5 text-right tabular-nums">{t.listeners ?? 0}</td>
						</tr>
					))}
				</tbody>
			</table>
		</div>
	);
}

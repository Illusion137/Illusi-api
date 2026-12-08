'use client';

import { XIcon } from 'lucide-react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { toast } from 'sonner';
import { ServiceIds, short_id } from '@/components/entity/entity';
import { ConfirmButton } from '@/components/kit/confirm';
import { Mark } from '@/components/kit/kit';
import { Button } from '@/components/ui/button';
import { admin } from '@/lib/client_api';
import { track_length } from '@/lib/format_media';
import { cn } from '@/lib/utils';
import { MERGE_GAP_MS, default_survivor, replace_picks, set_survivor, toggle_pick, useMergePicks } from './merge_store';

interface MergeResult { survivor: string; merged: string[]; skipped: { id: string; reason: string }[] }

/** The picked tracks, the one to keep, length gaps flagged, and the merge. Hidden while nothing is picked. */
export function MergeTray({ current_id }: { current_id?: string }) {
	const { tracks, survivor: survivor_id } = useMergePicks();
	const router = useRouter();
	if (tracks.length === 0) return null;
	const survivor = tracks.find(t => t.id === survivor_id) ?? default_survivor(tracks)!;
	const losers = tracks.filter(t => t.id !== survivor.id);
	const gap = (ms: number | null) => (ms != null && survivor.duration_ms != null ? Math.abs(ms - survivor.duration_ms) : null);
	const far = losers.filter(t => (gap(t.duration_ms) ?? 0) > MERGE_GAP_MS);

	const merge = async () => {
		const r = await admin<MergeResult>('/tracks/merge', { method: 'POST', body: { survivor: survivor.id, losers: losers.map(t => t.id) } });
		if (r.skipped.length) toast.warning(`Merged ${r.merged.length}; skipped ${r.skipped.map(x => `${short_id(x.id)} (${x.reason})`).join(', ')}`);
		else toast.success(`Merged ${r.merged.length} into “${survivor.title}”`);
		const kept = new Set(r.skipped.map(x => x.id));
		const left = tracks.filter(t => kept.has(t.id));
		replace_picks({ tracks: left.length ? [survivor, ...left] : [], survivor: null });
		if (current_id === r.survivor) router.refresh();
		else router.push(`/tracks/${r.survivor}`);
	};

	return (
		<section className="mb-4 rounded-lg border border-brand/40 bg-card">
			<header className="flex items-center gap-3 border-b px-4 py-2.5">
				<h2 className="font-medium">Merge {tracks.length} track{tracks.length === 1 ? '' : 's'}</h2>
				<span className="hidden text-[12px] text-muted-foreground sm:inline">Pick the one to keep. The selection stays across searches until you merge or clear it.</span>
				<Button variant="ghost" size="sm" className="ml-auto" onClick={() => replace_picks({ tracks: [], survivor: null })}>Clear</Button>
			</header>
			<div className="overflow-x-auto">
				<table className="w-full">
					<thead className="text-left text-[12px] text-muted-foreground">
						<tr className="border-b">
							<th className="w-12 px-4 py-1.5 font-normal">Keep</th>
							<th className="px-2 py-1.5 font-normal">Track</th>
							<th className="px-2 py-1.5 font-normal">Length</th>
							<th className="px-2 py-1.5 font-normal">Service ids</th>
							<th className="px-2 py-1.5 text-right font-normal">Media</th>
							<th className="w-10" />
						</tr>
					</thead>
					<tbody>
						{tracks.map((t) => {
							const keep = t.id === survivor.id;
							const g = keep ? null : gap(t.duration_ms);
							return (
								<tr key={t.id} className={cn('border-b last:border-0', keep && 'bg-brand/5')}>
									<td className="px-4 py-1.5"><input type="radio" className="accent-[var(--brand)]" name="merge-survivor" checked={keep} onChange={() => set_survivor(t.id)} /></td>
									<td className="px-2 py-1.5">
										<Link href={`/tracks/${t.id}`} className="font-medium hover:underline">{t.title}</Link>
										<div className="text-[12px] text-muted-foreground">{[t.artists.join(', '), t.album].filter(Boolean).join(' · ')}</div>
									</td>
									<td className="whitespace-nowrap px-2 py-1.5 font-mono text-[12px]">
										{track_length(t.duration_ms)}
										{g !== null && g > MERGE_GAP_MS && <span className="ml-2 text-destructive">±{(g / 1000).toFixed(1)} s</span>}
									</td>
									<td className="px-2 py-1.5"><ServiceIds ids={t.service_ids} kind="track" /></td>
									<td className="px-2 py-1.5 text-right tabular-nums">{t.media_count}</td>
									<td className="px-2 py-1.5"><Button variant="ghost" size="icon-xs" aria-label="Remove from selection" onClick={() => toggle_pick(t, false)}><XIcon /></Button></td>
								</tr>
							);
						})}
					</tbody>
				</table>
			</div>
			<footer className="flex flex-wrap items-center gap-3 border-t px-4 py-2.5">
				<ConfirmButton
					size="sm"
					disabled={losers.length === 0}
					title={`Merge ${losers.length} into “${survivor.title}”`}
					confirm_label="Merge"
					destructive={far.length > 0}
					onConfirm={merge}
					preview={(
						<>
							<p>Kept: <strong>{survivor.title}</strong> <span className="font-mono text-[12px] text-muted-foreground">{short_id(survivor.id)} · {track_length(survivor.duration_ms)}</span></p>
							<ul className="space-y-0.5 border-l-2 pl-3">
								{losers.map(t => (
									<li key={t.id}>
										{t.title} <span className="text-muted-foreground">— {t.artists.join(', ')} · {track_length(t.duration_ms)}</span>
										{(gap(t.duration_ms) ?? 0) > MERGE_GAP_MS && <span className="ml-1 text-destructive">different length</span>}
									</li>
								))}
							</ul>
							{far.length > 0 && <p className="text-destructive">{far.length} differ in length by more than {MERGE_GAP_MS / 1000} s and are likely other recordings.</p>}
							<p className="text-muted-foreground">Libraries, playlists and media move to the kept track; the others redirect to it.</p>
						</>
					)}
				>
					{losers.length === 0 ? 'Pick another track to merge' : `Merge ${losers.length} into kept track`}
				</ConfirmButton>
				{far.length > 0 && <Mark tone="bad">{far.length} likely another recording</Mark>}
			</footer>
		</section>
	);
}

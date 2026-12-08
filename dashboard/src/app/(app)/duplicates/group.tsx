'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { toast } from 'sonner';
import { ServiceIds } from '@/components/entity/entity';
import { ConfirmButton } from '@/components/kit/confirm';
import { Mark } from '@/components/kit/kit';
import { default_survivor, replace_picks } from '@/components/tracks/merge_store';
import { Button } from '@/components/ui/button';
import { admin } from '@/lib/client_api';
import { track_length } from '@/lib/format_media';
import type { EntityKind } from '@/lib/services';
import type { TrackSummary } from '@/lib/types';
import { cn } from '@/lib/utils';

export type Member = { id: string; plays: number; service_ids: Record<string, string> } & (
	| (TrackSummary & { kind?: never })
	| { name: string; artist?: string | null; album_type?: string | null; tracks: number; albums?: number; created_at: string }
);
export interface Group { reason: string; key: string; ids: string[]; plays: number; members: Member[] }

/** Service id columns two members fill differently: probably two different things, whatever the names say. */
export function conflicts(members: Member[]): Set<string> {
	const seen = new Map<string, string>();
	const out = new Set<string>();
	for (const m of members) {
		for (const [c, v] of Object.entries(m.service_ids ?? {})) {
			// A track's or artist's YouTube id is one upload or channel of many: different ones don't make two.
			if (c === 'youtube_id') continue;
			if (seen.has(c) && seen.get(c) !== v) out.add(c);
			seen.set(c, v);
		}
	}
	return out;
}

const title_of = (m: Member) => ('title' in m ? m.title : m.name);

export function DuplicateGroup({ kind, group }: { kind: EntityKind; group: Group }) {
	const router = useRouter();
	const differ = conflicts(group.members);
	const by_ids = (m: Member) => Object.keys(m.service_ids ?? {}).length;
	const [survivor, set_survivor] = useState(() =>
		kind === 'track'
			? default_survivor(group.members as TrackSummary[])?.id ?? group.members[0]?.id
			: [...group.members].sort((a, b) => by_ids(b) - by_ids(a) || b.plays - a.plays)[0]?.id);
	const losers = group.members.filter(m => m.id !== survivor);
	const kept = group.members.find(m => m.id === survivor);

	return (
		<div className="overflow-hidden rounded-lg border bg-card">
			<div className="flex flex-wrap items-center gap-x-3 gap-y-1 border-b px-4 py-2 text-[12px]">
				<span className="text-muted-foreground">{group.reason}</span>
				<span className="font-mono">{group.key}</span>
				{differ.size > 0 && <Mark tone="bad">different {[...differ].map(c => c.replace(/_id$|_permalink$/u, '')).join(', ')}</Mark>}
				<span className="ml-auto text-muted-foreground">{group.plays.toLocaleString()} {kind === 'artist' ? 'credits' : 'plays'}</span>
			</div>
			<div className="overflow-x-auto">
				<table className="w-full min-w-[680px] table-fixed text-[13px]">
					<colgroup><col className="w-10" /><col className="w-[34%]" /><col className="w-24" />{kind === 'track' && <col className="w-28" />}<col /></colgroup>
					<tbody>
						{group.members.map(m => (
							<tr key={m.id} className={cn('border-b align-top last:border-0', m.id === survivor && 'bg-brand/5')}>
								<td className="w-8 py-2 pl-4">
									<input type="radio" name={`survivor-${group.key}-${group.ids[0]}`} checked={m.id === survivor} onChange={() => set_survivor(m.id)} aria-label="Keep this one" className="accent-[var(--brand)]" />
								</td>
								<td className="truncate px-2 py-2">
									<Link href={`/${kind}s/${m.id}`} className="font-medium hover:underline">{title_of(m)}</Link>
									<div className="text-[12px] text-muted-foreground">
										{'title' in m
											? [m.artists.join(', '), m.album, track_length(m.duration_ms)].filter(Boolean).join(' · ')
											: [m.artist, m.album_type?.toLowerCase(), `${m.tracks} track${m.tracks === 1 ? '' : 's'}`, m.albums !== undefined && `${m.albums} albums`].filter(Boolean).join(' · ')}
									</div>
								</td>
								<td className="px-2 py-2 text-right whitespace-nowrap tabular-nums">{m.plays.toLocaleString()}<span className="ml-1 text-[11px] text-muted-foreground">plays</span></td>
								{kind === 'track' && 'media_count' in m && <td className="px-2 py-2 whitespace-nowrap">{m.media_count > 0 ? <Mark tone="ok">media</Mark> : m.backpacked ? <Mark tone="warn">backpacked</Mark> : null}</td>}
								<td className="px-2 py-2 pr-4 [&>*]:flex-wrap">
									<ServiceIds ids={m.service_ids} kind={kind} />
								</td>
							</tr>
						))}
					</tbody>
				</table>
			</div>
			<div className="flex flex-wrap items-center gap-2 border-t px-4 py-2">
				<span className="mr-auto text-[12px] text-muted-foreground">Keep the selected one; the others merge into it and redirect.</span>
				{kind === 'track'
					? (
							<Button
								size="sm"
								variant="secondary"
								onClick={() => {
									replace_picks({ tracks: group.members as TrackSummary[], survivor: survivor ?? null });
									toast.success(`${group.members.length} tracks in the merge tray`);
								}}
							>
								Review in merge tray
							</Button>
						)
					: (
							<ConfirmButton
								size="sm"
								title={`Merge ${losers.length} ${kind}${losers.length === 1 ? '' : 's'} into “${kept ? title_of(kept) : ''}”`}
								confirm_label="Merge"
								destructive
								preview={(
									<>
										<p>Every reference ({kind === 'album' ? 'tracks, library entries' : 'credits, albums, users’ own credits'}) moves to the kept {kind}; the others are deleted and their ids redirect to it. Undo data goes to the audit log.</p>
										<ul className="list-disc pl-5">
											{losers.map(m => <li key={m.id}>{title_of(m)} <span className="text-muted-foreground">({m.plays} plays{'tracks' in m ? `, ${m.tracks} tracks` : ''})</span></li>)}
										</ul>
										{differ.size > 0 && <p className="text-destructive">They have different {[...differ].join(', ')}: the kept {kind} keeps its own and the others&apos; are dropped. Make sure these are the same {kind}.</p>}
									</>
								)}
								onConfirm={async () => {
									const r = await admin<{ merged: string[]; skipped: { id: string; reason: string }[] }>('/entities/merge', { method: 'POST', body: { kind, survivor, losers: losers.map(m => m.id) } });
									if (r.skipped.length) toast.warning(`Skipped ${r.skipped.length}: ${r.skipped.map(s => s.reason).join(', ')}`);
									if (r.merged.length) toast.success(`Merged ${r.merged.length}`);
									router.refresh();
								}}
							>
								Merge…
							</ConfirmButton>
						)}
			</div>
		</div>
	);
}

'use client';

import { ArrowDownIcon, ArrowUpIcon, XIcon } from 'lucide-react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { toast } from 'sonner';
import { EntityPicker } from '@/components/entity/entity_picker';
import { ConfirmButton } from '@/components/kit/confirm';
import { Panel } from '@/components/kit/kit';
import { toggle_pick, useMergePicks, set_survivor } from '@/components/tracks/merge_store';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Input } from '@/components/ui/input';
import { admin } from '@/lib/client_api';
import { SERVICE_ID_META } from '@/lib/services';
import type { TrackDetail } from '@/lib/types';

type Track = TrackDetail['track'];

export function TrackActions({ track }: { track: Track }) {
	const router = useRouter();
	const { tracks, survivor } = useMergePicks();
	const picked = tracks.some(t => t.id === track.id);
	const [busy, set_busy] = useState(false);
	const toggle_backpack = async () => {
		set_busy(true);
		try {
			await admin(`/entities/tracks/${track.id}`, { method: 'PATCH', body: { backpacked: !track.backpacked } });
			toast.success(track.backpacked ? 'Backpacked flag cleared' : 'Marked backpacked');
			router.refresh();
		} catch (err) {
			toast.error((err as Error).message);
		} finally {
			set_busy(false);
		}
	};
	return (
		<div className="flex flex-wrap gap-2">
			<Button
				variant="outline"
				size="sm"
				title="Select this track and search for others with its title"
				onClick={() => {
					toggle_pick(track, true);
					if (!survivor) set_survivor(track.id);
					router.push(`/tracks?q=${encodeURIComponent(track.title)}`);
				}}
			>
				Find duplicates
			</Button>
			<Button variant="outline" size="sm" onClick={() => toggle_pick(track, !picked)}>{picked ? 'Unselect for merge' : 'Select for merge'}</Button>
			<Button variant="outline" size="sm" disabled={busy} onClick={() => void toggle_backpack()}>{track.backpacked ? 'Clear backpacked' : 'Mark backpacked'}</Button>
		</div>
	);
}

type Credits = NonNullable<TrackDetail['credits']>;
interface ArtistPick { id: string | null; name: string }
interface AlbumPick { id: string | null; name: string; artist: string | null }

/** The track's artists (in credit order) and album, edited together and saved in one request. */
export function CreditsEditor({ track_id, credits }: { track_id: string; credits: Credits }) {
	const router = useRouter();
	const primary = credits.albums.find(a => a.primary) ?? null;
	const initial_artists = credits.artists.map(a => ({ id: a.id, name: a.name }));
	const initial_album: AlbumPick | null = primary ? { id: primary.id, name: primary.name, artist: primary.artist } : null;
	const [artists, set_artists] = useState<ArtistPick[]>(initial_artists);
	const [album, set_album] = useState<AlbumPick | null>(initial_album);
	const [album_changed, set_album_changed] = useState(false);
	const [track_number, set_track_number] = useState(primary?.track_number?.toString() ?? '');
	const [unlink, set_unlink] = useState<Set<string>>(new Set());
	const [busy, set_busy] = useState(false);

	const move = (i: number, by: number) => {
		const j = i + by;
		if (j < 0 || j >= artists.length) return;
		const next = [...artists];
		[next[i], next[j]] = [next[j], next[i]];
		set_artists(next);
	};
	const reset = () => {
		set_artists(initial_artists);
		set_album(initial_album);
		set_album_changed(false);
		set_track_number(primary?.track_number?.toString() ?? '');
		set_unlink(new Set());
	};
	const save = async () => {
		if (artists.length === 0) { toast.error('Add at least one artist'); return; }
		const body: Record<string, unknown> = { artists: artists.map(a => (a.id ? { id: a.id } : { name: a.name })) };
		if (album_changed) body.album = album ? (album.id ? { id: album.id } : { name: album.name }) : null;
		const n = track_number.trim();
		if (album && n !== String(primary?.track_number ?? '')) body.track_number = n === '' ? null : Number(n);
		if (unlink.size) body.unlink_albums = [...unlink];
		set_busy(true);
		try {
			await admin(`/tracks/${track_id}/credits`, { method: 'PUT', body });
			toast.success('Credits saved');
			set_album_changed(false);
			set_unlink(new Set());
			router.refresh();
		} catch (err) {
			toast.error((err as Error).message);
		} finally {
			set_busy(false);
		}
	};
	const others = credits.albums.filter(a => !a.primary);

	return (
		<Panel title="Credits">
			<div className="grid gap-5 md:grid-cols-2">
				<div>
					<h3 className="mb-1.5 text-[12px] font-medium text-muted-foreground">Artists</h3>
					{artists.length === 0 && <p className="text-muted-foreground">No artists. A track needs at least one.</p>}
					<ul className="space-y-1">
						{artists.map((a, i) => (
							<li key={`${a.id ?? a.name}`} className="flex items-center gap-1.5">
								<span className="w-14 text-[11px] text-muted-foreground">{i === 0 ? 'primary' : `#${i + 1}`}</span>
								<span className="min-w-0 flex-1 truncate">
									{a.id ? <Link href={`/artists/${a.id}`} className="hover:underline">{a.name}</Link> : <>{a.name} <span className="text-[11px] text-brand">new</span></>}
								</span>
								<Button variant="ghost" size="icon-xs" aria-label="Move up" disabled={i === 0} onClick={() => move(i, -1)}><ArrowUpIcon /></Button>
								<Button variant="ghost" size="icon-xs" aria-label="Move down" disabled={i === artists.length - 1} onClick={() => move(i, 1)}><ArrowDownIcon /></Button>
								<Button variant="ghost" size="icon-xs" aria-label="Remove" onClick={() => set_artists(artists.filter((_, j) => j !== i))}><XIcon /></Button>
							</li>
						))}
					</ul>
					<div className="mt-2">
						<EntityPicker kind="artist" placeholder="Add an artist…" onPick={(p) => {
							if (p.id && artists.some(x => x.id === p.id)) { toast('Already credited'); return; }
							set_artists([...artists, { id: p.id, name: p.name }]);
						}} />
					</div>
				</div>
				<div>
					<h3 className="mb-1.5 text-[12px] font-medium text-muted-foreground">Album</h3>
					<div className="flex items-center gap-2">
						<span className="min-w-0 flex-1 truncate">
							{album
								? <>{album.id ? <Link href={`/albums/${album.id}`} className="hover:underline">{album.name}</Link> : album.name}{album.artist && <span className="text-muted-foreground"> · {album.artist}</span>}{!album.id && <span className="ml-1 text-[11px] text-brand">new</span>}</>
								: <span className="text-muted-foreground">No album</span>}
						</span>
						{album && <Input type="number" min={1} value={track_number} onChange={e => set_track_number(e.target.value)} placeholder="#" className="h-7 w-16" aria-label="Track number" />}
						{album && <Button variant="ghost" size="sm" onClick={() => { set_album(null); set_album_changed(true); }}>No album</Button>}
					</div>
					<div className="mt-2">
						<EntityPicker kind="album" placeholder="Move to another album…" onPick={(p) => {
							set_album({ id: p.id, name: p.name, artist: p.id ? ('artist' in p ? p.artist ?? null : null) : artists[0]?.name ?? null });
							set_album_changed(true);
						}} />
					</div>
					{others.length > 0 && (
						<div className="mt-3">
							<h3 className="mb-1 text-[12px] font-medium text-muted-foreground">Also on</h3>
							{others.map(a => (
								<label key={a.id} className="flex items-center gap-2 py-0.5">
									<Checkbox checked={unlink.has(a.id)} onCheckedChange={(v) => { const next = new Set(unlink); if (v === true) next.add(a.id); else next.delete(a.id); set_unlink(next); }} />
									<span>Unlink <Link href={`/albums/${a.id}`} className="hover:underline">{a.name}</Link>{a.artist && <span className="text-muted-foreground"> · {a.artist}</span>}{a.track_number && <span className="text-muted-foreground"> · #{a.track_number}</span>}</span>
								</label>
							))}
						</div>
					)}
				</div>
			</div>
			<div className="mt-4 flex flex-wrap items-center gap-2">
				<Button size="sm" disabled={busy} onClick={() => void save()}>{busy ? 'Saving…' : 'Save credits'}</Button>
				<Button size="sm" variant="ghost" onClick={reset}>Reset</Button>
				<span className="text-[12px] text-muted-foreground">The first artist is the primary one. A new album is by the primary artist.</span>
			</div>
		</Panel>
	);
}

export function ServiceIdsEditor({ track_id, service_ids }: { track_id: string; service_ids: Record<string, string | number | null> | null }) {
	const router = useRouter();
	const columns = Object.keys(service_ids ?? {}).filter(k => !SERVICE_ID_META.has(k));
	// soundcloud_id and genius_id are numbers; the inputs edit text (the API takes either).
	const initial = Object.fromEntries(columns.map(c => [c, String(service_ids?.[c] ?? '')]));
	const [values, set_values] = useState<Record<string, string>>(initial);
	const [busy, set_busy] = useState(false);
	if (!service_ids) return <Panel title="Service ids"><p className="text-muted-foreground">No service ids row.</p></Panel>;
	const patch = Object.fromEntries(columns.filter(c => values[c].trim() !== initial[c]).map(c => [c, values[c].trim() || null]));
	const changed = Object.keys(patch);
	const save = async () => {
		set_busy(true);
		try {
			await admin(`/entities/service_ids/${track_id}`, { method: 'PATCH', body: patch });
			toast.success('Service ids saved');
			router.refresh();
		} finally {
			set_busy(false);
		}
	};
	return (
		<Panel title="Service ids">
			<div className="grid grid-cols-[max-content_minmax(0,1fr)] items-center gap-x-4 gap-y-1.5">
				{columns.map(c => [
					<label key={`l${c}`} htmlFor={`sid-${c}`} className="font-mono text-[12px] text-muted-foreground">{c}</label>,
					<Input key={`i${c}`} id={`sid-${c}`} value={values[c]} onChange={e => set_values({ ...values, [c]: e.target.value })} className={`h-7 font-mono text-[12px] ${values[c].trim() !== initial[c] ? 'border-brand/60' : ''}`} />
				])}
			</div>
			<div className="mt-3 flex flex-wrap items-center gap-2">
				<ConfirmButton
					size="sm"
					disabled={changed.length === 0 || busy}
					title="Save service ids"
					confirm_label="Save"
					onConfirm={save}
					preview={(
						<table className="w-full font-mono text-[12px]">
							<tbody>
								{changed.map(c => (
									<tr key={c}><td className="pr-3 text-muted-foreground">{c}</td><td className="pr-2 text-destructive line-through">{initial[c] || '∅'}</td><td>→ {patch[c] ?? '∅'}</td></tr>
								))}
							</tbody>
						</table>
					)}
				>
					Save service ids
				</ConfirmButton>
				{changed.length > 0 && <Button size="sm" variant="ghost" onClick={() => set_values(initial)}>Reset</Button>}
				<span className="text-[12px] text-muted-foreground">Setting a youtube, soundcloud, bandlab or audiomack id clears the backpacked flag.</span>
			</div>
		</Panel>
	);
}

export function DeleteMedia({ media, track_title }: { media: TrackDetail['media'][number]; track_title: string }) {
	const router = useRouter();
	return (
		<ConfirmButton
			variant="ghost"
			size="sm"
			className="text-destructive"
			title="Delete media"
			destructive
			confirm_label="Delete file"
			onConfirm={async () => {
				await admin(`/media/${media.id}`, { method: 'DELETE' });
				toast.success('Media removed');
				router.refresh();
			}}
			preview={<p>Delete <span className="font-mono">{media.resource_id}</span> ({media.quality ?? 'unknown quality'}) of “{track_title}”. The file is removed from disk and the bucket and cannot be restored.</p>}
		>
			Delete
		</ConfirmButton>
	);
}

export function UseUpload({ track_id, title, youtube_id, current }: { track_id: string; title: string; youtube_id: string; current: string | null }) {
	const router = useRouter();
	return (
		<ConfirmButton
			variant="outline"
			size="sm"
			title="Switch YouTube upload"
			confirm_label="Switch"
			onConfirm={async () => {
				await admin(`/entities/service_ids/${track_id}`, { method: 'PATCH', body: { youtube_id } });
				toast.success('YouTube id switched');
				router.refresh();
			}}
			preview={<p>Play <span className="font-mono">{youtube_id}</span> for “{title}” instead of <span className="font-mono">{current ?? 'nothing'}</span>.</p>}
		>
			Use this one
		</ConfirmButton>
	);
}

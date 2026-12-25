'use client';

import { ArrowDownIcon, ArrowUpIcon, FileAudioIcon, PlusIcon, Trash2Icon, XIcon } from 'lucide-react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useRef, useState } from 'react';
import { toast } from 'sonner';
import { is_synced_animated_artwork } from '@/components/entity/artwork';
import { ConfirmButton } from '@/components/kit/confirm';
import { Mark, Panel } from '@/components/kit/kit';
import { AnimatedArtworkUpload, RemoveAnimatedArtwork } from '@/components/track/animated_artwork_upload';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { admin, admin_upload } from '@/lib/client_api';
import { track_length } from '@/lib/format_media';
import type { CatalogAlbum, CatalogTrack, TrackSummary } from '@/lib/types';
import { cn } from '@/lib/utils';

/** What the dashboard's proxy lets through in one request. */
const MAX_AUDIO_BYTES = 200 * 1024 * 1024;
const AUDIO_ACCEPT = 'audio/*,.mp3,.m4a,.aac,.flac,.wav,.aiff,.aif,.ogg,.opus,.caf,.webm';

/** A custom album's name, type, date and explicit flag, and deleting it. */
export function AlbumDetailsEditor({ album, uploaded_tracks }: { album: CatalogAlbum; uploaded_tracks: number }) {
	const router = useRouter();
	const [name, set_name] = useState(album.name);
	const [type, set_type] = useState(album.album_type ?? 'ALBUM');
	const [date, set_date] = useState(album.release_date?.slice(0, 10) ?? '');
	const [explicit, set_explicit] = useState(album.explicit === true);
	const [busy, set_busy] = useState(false);
	const [with_tracks, set_with_tracks] = useState(false);
	const dirty = name.trim() !== album.name || type !== album.album_type || date !== (album.release_date?.slice(0, 10) ?? '') || explicit !== (album.explicit === true);

	const save = async () => {
		set_busy(true);
		try {
			await admin(`/entities/albums/${album.id}`, { method: 'PATCH', body: { name: name.trim(), album_type: type, release_date: date || null, explicit } });
			toast.success('Album saved');
			router.refresh();
		} catch (err) {
			toast.error((err as Error).message);
		} finally {
			set_busy(false);
		}
	};

	return (
		<Panel title="Edit album">
			<div className="grid gap-3">
				<div className="grid gap-1"><Label htmlFor="edit-album-name">Name</Label><Input id="edit-album-name" value={name} onChange={e => set_name(e.target.value)} maxLength={256} /></div>
				<div className="grid grid-cols-2 gap-3">
					<div className="grid gap-1">
						<Label>Type</Label>
						<Select value={type} onValueChange={set_type}>
							<SelectTrigger><SelectValue /></SelectTrigger>
							<SelectContent>
								<SelectItem value="ALBUM">Album</SelectItem>
								<SelectItem value="EP">EP</SelectItem>
								<SelectItem value="SINGLE">Single</SelectItem>
							</SelectContent>
						</Select>
					</div>
					<div className="grid gap-1"><Label htmlFor="edit-album-date">Release date</Label><Input id="edit-album-date" type="date" value={date} onChange={e => set_date(e.target.value)} /></div>
				</div>
				<label className="flex items-center gap-2 text-[13px]"><Checkbox checked={explicit} onCheckedChange={v => set_explicit(v === true)} />Explicit</label>
				<div className="flex flex-wrap items-center gap-2">
					<Button size="sm" disabled={busy || !dirty || !name.trim()} onClick={() => void save()}>Save</Button>
					<ConfirmButton
						variant="ghost"
						size="sm"
						className="ml-auto text-destructive"
						title={`Delete “${album.name}”?`}
						confirm_label="Delete album"
						destructive
						preview={(
							<>
								<p>The album and its cover go from the catalog and from every client. This can&apos;t be undone.</p>
								{uploaded_tracks > 0 && (
									<label className="flex items-center gap-2">
										<Checkbox checked={with_tracks} onCheckedChange={v => set_with_tracks(v === true)} />
										Also delete the {uploaded_tracks} track{uploaded_tracks === 1 ? '' : 's'} uploaded to it (and their audio)
									</label>
								)}
								<p className="text-muted-foreground">Otherwise its tracks stay in the catalog, without an album if this was theirs.</p>
							</>
						)}
						onConfirm={async () => {
							await admin(`/albums/${album.id}`, { method: 'DELETE', query: { with_tracks: with_tracks || undefined } });
							toast.success('Album deleted');
							router.push('/albums');
						}}
					>
						<Trash2Icon />Delete
					</ConfirmButton>
				</div>
			</div>
		</Panel>
	);
}

interface Upload { key: string; file: File; progress: number; state: 'waiting' | 'uploading' | 'encoding' | 'done' | 'failed'; error?: string }

/**
 * The custom album's tracklist: reorder, take off, add catalog tracks, upload audio files as new tracks (one at a
 * time, in the order picked), and per track the title, explicit flag and music video.
 */
export function AlbumTracklistEditor({ album_id, tracks }: { album_id: string; tracks: CatalogTrack[] }) {
	const router = useRouter();
	const input = useRef<HTMLInputElement>(null);
	const [busy, set_busy] = useState(false);
	const [uploads, set_uploads] = useState<Upload[]>([]);
	const running = useRef(false);
	const queue = useRef<Upload[]>([]);

	const set_tracklist = async (ids: string[], done: string) => {
		set_busy(true);
		try {
			await admin(`/albums/${album_id}/tracklist`, { method: 'PUT', body: { track_ids: ids } });
			toast.success(done);
			router.refresh();
		} catch (err) {
			toast.error((err as Error).message);
		} finally {
			set_busy(false);
		}
	};
	const ids = tracks.map(t => t.id);
	const move = (i: number, by: number) => {
		const next = [...ids];
		const [t] = next.splice(i, 1);
		next.splice(i + by, 0, t);
		void set_tracklist(next, 'Order saved');
	};

	const patch_upload = (key: string, patch: Partial<Upload>) => set_uploads(us => us.map(u => (u.key === key ? { ...u, ...patch } : u)));
	const run_queue = async () => {
		if (running.current) return;
		running.current = true;
		let stored = 0;
		while (queue.current.length > 0) {
			const u = queue.current.shift()!;
			patch_upload(u.key, { state: 'uploading' });
			try {
				const body = new FormData();
				body.set('filename', u.file.name);
				body.set('file', u.file);
				await admin_upload(`/albums/${album_id}/tracks`, body, {
					on_progress: f => patch_upload(u.key, f >= 1 ? { progress: 1, state: 'encoding' } : { progress: f })
				});
				patch_upload(u.key, { state: 'done', progress: 1 });
				stored++;
				router.refresh();
			} catch (err) {
				patch_upload(u.key, { state: 'failed', error: (err as Error).message });
			}
		}
		running.current = false;
		if (stored > 0) toast.success(`Stored ${stored} track${stored === 1 ? '' : 's'}`);
	};
	const add_files = (files: FileList | null) => {
		const picked = [...(files ?? [])];
		if (input.current) input.current.value = '';
		const fresh: Upload[] = [];
		for (const file of picked) {
			if (file.size > MAX_AUDIO_BYTES) {
				toast.error(`${file.name} is over 200 MB`);
				continue;
			}
			fresh.push({ key: `${file.name}:${file.size}:${Math.random()}`, file, progress: 0, state: 'waiting' });
		}
		if (fresh.length === 0) return;
		queue.current.push(...fresh);
		set_uploads(us => [...us.filter(u => u.state !== 'done'), ...fresh]);
		void run_queue();
	};

	return (
		<Panel
			title={`Tracklist (${tracks.length})`}
			flush
			aside={(
				<div className="flex items-center gap-2">
					<AddCatalogTrack disabled={busy} exclude={ids} onAdd={t => void set_tracklist([...ids, t.id], `Added “${t.title}”`)} />
					<input ref={input} type="file" multiple accept={AUDIO_ACCEPT} className="hidden" onChange={e => add_files(e.target.files)} />
					<Button size="xs" onClick={() => input.current?.click()}><FileAudioIcon />Upload audio</Button>
				</div>
			)}
		>
			{tracks.length === 0 && uploads.length === 0 && (
				<button
					type="button"
					onClick={() => input.current?.click()}
					className="m-4 block w-[calc(100%-2rem)] rounded-lg border border-dashed p-8 text-center text-muted-foreground hover:bg-accent/40"
				>
					Upload audio files to make this album&apos;s tracks: each one becomes a track credited to the album&apos;s artists, titled from its tags or file name.
				</button>
			)}
			<ol>
				{tracks.map((t, i) => (
					<TrackEditRow
						key={t.id}
						track={t}
						number={i + 1}
						busy={busy}
						first={i === 0}
						last={i === tracks.length - 1}
						onMove={by => move(i, by)}
						onRemove={() => void set_tracklist(ids.filter(x => x !== t.id), `Took “${t.title}” off the album`)}
					/>
				))}
			</ol>
			{uploads.length > 0 && (
				<div className="border-t px-4 py-2">
					{uploads.map(u => (
						<div key={u.key} className="flex items-center gap-3 py-1 text-[12px]">
							<span className="min-w-0 flex-1 truncate">{u.file.name}</span>
							<span className="font-mono text-muted-foreground">{(u.file.size / 1024 / 1024).toFixed(1)} MB</span>
							<div className="h-1.5 w-28 overflow-hidden rounded-full bg-muted">
								<div className={cn('h-full transition-[width]', u.state === 'failed' ? 'bg-destructive' : 'bg-brand')} style={{ width: `${Math.round(u.progress * 100)}%` }} />
							</div>
							<span className={cn('w-40 truncate text-right', u.state === 'failed' && 'text-destructive')} title={u.error}>
								{u.state === 'encoding' ? 'encoding…' : u.state === 'uploading' ? `${Math.round(u.progress * 100)}%` : u.state === 'failed' ? u.error : u.state}
							</span>
							{(u.state === 'done' || u.state === 'failed') && (
								<button type="button" aria-label="Dismiss" onClick={() => set_uploads(us => us.filter(x => x.key !== u.key))}><XIcon className="size-3" /></button>
							)}
						</div>
					))}
				</div>
			)}
		</Panel>
	);
}

function TrackEditRow({ track, number, busy, first, last, onMove, onRemove }: {
	track: CatalogTrack; number: number; busy: boolean; first: boolean; last: boolean; onMove: (by: number) => void; onRemove: () => void;
}) {
	const router = useRouter();
	const [title, set_title] = useState(track.title);
	const [saving, set_saving] = useState(false);
	const patch = async (body: Record<string, unknown>, done: string) => {
		set_saving(true);
		try {
			await admin(`/entities/tracks/${track.id}`, { method: 'PATCH', body });
			toast.success(done);
			router.refresh();
		} catch (err) {
			toast.error((err as Error).message);
			set_title(track.title);
		} finally {
			set_saving(false);
		}
	};
	const save_title = () => {
		const next = title.trim();
		if (!next) set_title(track.title);
		else if (next !== track.title) void patch({ title: next }, 'Title saved');
	};
	const video = track.animated_artwork;
	return (
		<li className="flex flex-wrap items-center gap-x-3 gap-y-1 border-b px-4 py-2 last:border-0">
			<span className="w-6 text-right font-mono text-[12px] text-muted-foreground">{number}</span>
			<Input
				value={title}
				disabled={saving}
				onChange={e => set_title(e.target.value)}
				onBlur={save_title}
				onKeyDown={(e) => {
					if (e.key === 'Enter') e.currentTarget.blur();
					if (e.key === 'Escape') set_title(track.title);
				}}
				maxLength={256}
				aria-label="Title"
				className="h-7 min-w-[180px] flex-1 border-transparent bg-transparent px-1.5 shadow-none hover:border-input focus-visible:border-input"
			/>
			<span className="truncate text-[12px] text-muted-foreground">{track.artists.map(a => a.name).join(', ')}</span>
			<span className="font-mono text-[12px] text-muted-foreground">{track_length(track.duration_ms)}</span>
			<label className="flex items-center gap-1 text-[12px] text-muted-foreground" title="Explicit">
				<Checkbox checked={track.explicit === true} disabled={saving} onCheckedChange={v => void patch({ explicit: v === true }, v === true ? 'Marked explicit' : 'Marked clean')} />E
			</label>
			{!track.has_media && <Mark tone="warn">no audio</Mark>}
			{video
				? (
						<span className="inline-flex items-center gap-1">
							<Mark tone="ok">{is_synced_animated_artwork(video.duration_ms, track.duration_ms) ? 'music video' : 'looping video'}</Mark>
							<RemoveAnimatedArtwork track_id={track.id} />
						</span>
					)
				: <AnimatedArtworkUpload track_id={track.id} duration_ms={track.duration_ms} replacing={false} />}
			<span className="ml-auto flex items-center">
				<Button variant="ghost" size="xs" asChild><Link href={`/tracks/${track.id}`} title="Credits, lyrics and the rest">Track page</Link></Button>
				<Button variant="ghost" size="icon-xs" aria-label="Move up" disabled={busy || first} onClick={() => onMove(-1)}><ArrowUpIcon /></Button>
				<Button variant="ghost" size="icon-xs" aria-label="Move down" disabled={busy || last} onClick={() => onMove(1)}><ArrowDownIcon /></Button>
				<Button variant="ghost" size="icon-xs" aria-label="Take off the album" disabled={busy} onClick={onRemove}><XIcon /></Button>
			</span>
		</li>
	);
}

/** Searches the catalog's tracks and adds one to the end of the tracklist. */
function AddCatalogTrack({ disabled, exclude, onAdd }: { disabled: boolean; exclude: string[]; onAdd: (t: TrackSummary) => void }) {
	const [open, set_open] = useState(false);
	const [q, set_q] = useState('');
	const [items, set_items] = useState<TrackSummary[]>([]);
	const seq = useRef(0);
	const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
	const search = (value: string) => {
		set_q(value);
		clearTimeout(timer.current);
		if (!value.trim()) {
			set_items([]);
			return;
		}
		timer.current = setTimeout(() => {
			const mine = ++seq.current;
			admin<{ items: TrackSummary[] }>('/tracks', { query: { q: value.trim(), limit: 20 } })
				.then((r) => {
					if (mine === seq.current) set_items(r.items);
				})
				.catch((err: unknown) => toast.error((err as Error).message));
		}, 200);
	};
	if (!open) return <Button variant="outline" size="xs" disabled={disabled} onClick={() => set_open(true)}><PlusIcon />Add existing</Button>;
	return (
		<div className="relative">
			<Input autoFocus value={q} onChange={e => search(e.target.value)} onKeyDown={e => e.key === 'Escape' && set_open(false)} onBlur={() => setTimeout(() => set_open(false), 150)} placeholder="Search tracks…" className="h-7 w-64" />
			{items.length > 0 && (
				<div className="absolute right-0 z-20 mt-1 max-h-72 w-96 overflow-y-auto rounded-md border bg-popover shadow-md">
					{items.filter(t => !exclude.includes(t.id)).map(t => (
						<button
							key={t.id}
							type="button"
							onMouseDown={e => e.preventDefault()}
							onClick={() => {
								onAdd(t);
								set_open(false);
								set_q('');
								set_items([]);
							}}
							className="flex w-full items-baseline gap-2 px-3 py-1.5 text-left hover:bg-accent"
						>
							<span className="min-w-0 flex-1 truncate">{t.title}</span>
							<span className="truncate text-[11px] text-muted-foreground">{[t.artists.join(', '), t.album].filter(Boolean).join(' · ')}</span>
							<span className="font-mono text-[11px] text-muted-foreground">{track_length(t.duration_ms)}</span>
						</button>
					))}
				</div>
			)}
		</div>
	);
}

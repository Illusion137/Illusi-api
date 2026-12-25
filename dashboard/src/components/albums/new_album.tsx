'use client';

import { ArrowDownIcon, ArrowUpIcon, PlusIcon, XIcon } from 'lucide-react';
import { useRouter } from 'next/navigation';
import { useMemo, useState } from 'react';
import { toast } from 'sonner';
import { EntityPicker } from '@/components/entity/entity_picker';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { admin } from '@/lib/client_api';
import { track_length } from '@/lib/format_media';
import { cn } from '@/lib/utils';

interface Choice { id: string; title: string; duration_ms: number | null; explicit: boolean | null; album_id: string | null; album: string | null }
type AlbumType = 'ALBUM' | 'EP' | 'SINGLE';

interface PickedArtist { id: string | null; name: string }

/**
 * Makes a new album: name, type, date, artists (existing or new), the main artist's tracks in order and a cover. It's
 * a plain catalog album, so it shows on the artist's page in the app (albums, or singles & EPs by type). Audio is
 * uploaded on the album's page, where this lands.
 */
export function NewAlbum({ artist }: { artist?: { id: string; name: string } }) {
	const router = useRouter();
	const [open, set_open] = useState(false);
	const [choices, set_choices] = useState<Choice[] | null>(null);
	const [name, set_name] = useState('');
	const [type, set_type] = useState<AlbumType>('ALBUM');
	const [date, set_date] = useState('');
	const [artists, set_artists] = useState<PickedArtist[]>(artist ? [artist] : []);
	const [choices_for, set_choices_for] = useState<string | null>(null);
	const [picked, set_picked] = useState<string[]>([]);
	const [filter, set_filter] = useState('');
	const [primary, set_primary] = useState(false);
	const [cover, set_cover] = useState<File | null>(null);
	const [busy, set_busy] = useState(false);

	// The track picker lists the main artist's tracks, when it's one that exists.
	const main = artists[0]?.id ?? null;
	const load_choices = async (artist_id: string | null) => {
		if (artist_id === choices_for) return;
		set_choices_for(artist_id);
		set_picked([]);
		if (artist_id === null) {
			set_choices([]);
			return;
		}
		set_choices(null);
		try {
			set_choices((await admin<{ items: Choice[] }>(`/artists/${artist_id}/track_choices`)).items);
		} catch (err) {
			toast.error((err as Error).message);
			set_choices([]);
		}
	};
	const begin = () => {
		set_open(true);
		void load_choices(main);
	};
	const change_artists = (next: PickedArtist[]) => {
		set_artists(next);
		void load_choices(next[0]?.id ?? null);
	};
	const by_id = useMemo(() => new Map((choices ?? []).map(c => [c.id, c])), [choices]);
	const shown = (choices ?? []).filter(c => !picked.includes(c.id) && (!filter || c.title.toLowerCase().includes(filter.toLowerCase())));
	const move = (i: number, by: number) => set_picked((p) => {
		const next = [...p];
		const [t] = next.splice(i, 1);
		next.splice(Math.max(0, Math.min(next.length, i + by)), 0, t);
		return next;
	});

	const create = async () => {
		set_busy(true);
		try {
			const { album_id } = await admin<{ album_id: string }>('/albums', {
				method: 'POST',
				body: { name, album_type: type, artists: artists.map(a => (a.id ? { id: a.id } : { name: a.name })), release_date: date || null, track_ids: picked, set_primary: primary }
			});
			if (cover) {
				const body = new FormData();
				body.set('file', cover);
				await admin(`/albums/${album_id}/artwork`, { method: 'PUT', body }).catch((err: unknown) => toast.error(`Album made, but the cover failed: ${(err as Error).message}`));
			}
			toast.success(`Made “${name}”`);
			set_open(false);
			router.push(`/albums/${album_id}`);
		} catch (err) {
			toast.error((err as Error).message);
		} finally {
			set_busy(false);
		}
	};

	return (
		<>
			<Button variant="outline" size="sm" onClick={begin}><PlusIcon />New album</Button>
			<Dialog open={open} onOpenChange={o => !busy && set_open(o)}>
				<DialogContent className="sm:max-w-[760px]">
					<DialogHeader><DialogTitle>{artist ? `New album for ${artist.name}` : 'New album'}</DialogTitle></DialogHeader>
					<div className="grid gap-3 sm:grid-cols-[minmax(0,1fr)_140px_160px]">
						<div className="grid gap-1"><Label htmlFor="album-name">Name</Label><Input id="album-name" value={name} onChange={e => set_name(e.target.value)} maxLength={256} /></div>
						<div className="grid gap-1">
							<Label>Type</Label>
							<Select value={type} onValueChange={v => set_type(v as AlbumType)}>
								<SelectTrigger><SelectValue /></SelectTrigger>
								<SelectContent>
									<SelectItem value="ALBUM">Album</SelectItem>
									<SelectItem value="EP">EP</SelectItem>
									<SelectItem value="SINGLE">Single</SelectItem>
								</SelectContent>
							</Select>
						</div>
						<div className="grid gap-1"><Label htmlFor="album-date">Release date</Label><Input id="album-date" type="date" value={date} onChange={e => set_date(e.target.value)} /></div>
					</div>
					<div className="grid gap-1">
						<Label>Artists</Label>
						<div className="flex flex-wrap items-center gap-1.5">
							{artists.map((a, i) => (
								<span key={a.id ?? `new:${a.name}`} className="inline-flex items-center gap-1 rounded-md border px-2 py-0.5 text-[12px]">
									{a.name}
									{a.id === null && <span className="text-brand-2">· new</span>}
									{i === 0 && <span className="text-muted-foreground">· main</span>}
									<button type="button" aria-label={`Remove ${a.name}`} onClick={() => change_artists(artists.filter((_, j) => j !== i))}><XIcon className="size-3" /></button>
								</span>
							))}
							<div className="min-w-[220px] flex-1">
								<EntityPicker kind="artist" placeholder={artists.length ? 'Add an artist…' : 'Main artist (pick, or type a new name)…'} onPick={(p) => {
									const exists = artists.some(a => (p.id === null ? a.id === null && a.name === p.name : a.id === p.id));
									if (!exists) change_artists([...artists, { id: p.id, name: p.name }]);
								}} />
							</div>
						</div>
					</div>
					<div className="grid gap-3 sm:grid-cols-2">
						<div className="grid gap-1">
							<Label>{artists[0] ? `${artists[0].name}'s tracks` : 'Tracks'}</Label>
							<Input value={filter} onChange={e => set_filter(e.target.value)} placeholder="Filter…" className="h-8" />
							<div className="h-64 overflow-y-auto rounded-md border">
								{choices === null
									? <p className="p-3 text-[12px] text-muted-foreground">Loading…</p>
									: shown.length === 0
										? <p className="p-3 text-[12px] text-muted-foreground">{main ? 'No tracks.' : 'Upload audio on the album’s page once it’s made.'}</p>
										: shown.map(c => (
												<button key={c.id} type="button" onClick={() => set_picked(p => [...p, c.id])} className="flex w-full items-baseline gap-2 px-3 py-1.5 text-left hover:bg-accent">
													<span className="min-w-0 flex-1 truncate">{c.title}</span>
													<span className="truncate text-[11px] text-muted-foreground">{c.album ?? 'no album'}</span>
													<span className="font-mono text-[11px] text-muted-foreground">{track_length(c.duration_ms)}</span>
												</button>
											))}
							</div>
						</div>
						<div className="grid gap-1">
							<Label>Tracklist ({picked.length})</Label>
							<div className="h-[calc(16rem+2.5rem)] overflow-y-auto rounded-md border">
								{picked.length === 0
									? <p className="p-3 text-[12px] text-muted-foreground">Click tracks on the left to add them, in order. An album can start empty.</p>
									: picked.map((id, i) => {
											const c = by_id.get(id);
											return (
												<div key={id} className="flex items-center gap-1 px-2 py-1">
													<span className="w-6 text-right font-mono text-[11px] text-muted-foreground">{i + 1}</span>
													<span className="min-w-0 flex-1 truncate">{c?.title ?? id}</span>
													<Button variant="ghost" size="icon-xs" aria-label="Move up" disabled={i === 0} onClick={() => move(i, -1)}><ArrowUpIcon /></Button>
													<Button variant="ghost" size="icon-xs" aria-label="Move down" disabled={i === picked.length - 1} onClick={() => move(i, 1)}><ArrowDownIcon /></Button>
													<Button variant="ghost" size="icon-xs" aria-label="Remove" onClick={() => set_picked(p => p.filter(x => x !== id))}><XIcon /></Button>
												</div>
											);
										})}
							</div>
						</div>
					</div>
					<div className="flex flex-wrap items-center gap-x-6 gap-y-2">
						<label className="flex items-center gap-2 text-[13px]">
							<Checkbox checked={primary} onCheckedChange={v => set_primary(v === true)} />
							Make it each track&apos;s main album
						</label>
						<label className="flex items-center gap-2 text-[13px]">
							Cover
							<input
								type="file"
								accept="image/jpeg,image/png,image/webp"
								onChange={e => set_cover(e.target.files?.[0] ?? null)}
								className={cn('text-[12px] file:mr-2 file:rounded-md file:border file:bg-transparent file:px-2 file:py-1 file:text-[12px] hover:file:bg-accent')}
							/>
						</label>
					</div>
					<p className="text-[12px] text-muted-foreground">
						Tracks without an album get this one as their main album either way. Audio files, music videos and track details are added on the album&apos;s page next.
					</p>
					<DialogFooter>
						<Button variant="outline" onClick={() => set_open(false)} disabled={busy}>Cancel</Button>
						<Button onClick={() => void create()} disabled={busy || !name.trim() || artists.length === 0}>Create album</Button>
					</DialogFooter>
				</DialogContent>
			</Dialog>
		</>
	);
}

/** Uploads or replaces a custom album's cover. */
export function AlbumCoverUpload({ album_id, has_cover }: { album_id: string; has_cover: boolean }) {
	const router = useRouter();
	const [busy, set_busy] = useState(false);
	const upload = async (file: File | undefined) => {
		if (!file) return;
		set_busy(true);
		try {
			const body = new FormData();
			body.set('file', file);
			await admin(`/albums/${album_id}/artwork`, { method: 'PUT', body });
			toast.success('Cover stored');
			router.refresh();
		} catch (err) {
			toast.error((err as Error).message);
		} finally {
			set_busy(false);
		}
	};
	return (
		<label className={cn('inline-flex cursor-pointer items-center gap-1 rounded-md border px-2 py-1 text-[12px] hover:bg-accent', busy && 'pointer-events-none opacity-50')}>
			{has_cover ? 'Replace cover' : 'Upload cover'}
			<input type="file" accept="image/jpeg,image/png,image/webp" className="hidden" onChange={e => void upload(e.target.files?.[0])} />
		</label>
	);
}

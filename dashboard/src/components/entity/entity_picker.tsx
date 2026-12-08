'use client';

import { useRef, useState } from 'react';
import { toast } from 'sonner';
import { Input } from '@/components/ui/input';
import { admin } from '@/lib/client_api';
import { cn } from '@/lib/utils';
import { short_id } from './entity';

export type Picked = { id: string; name: string; artist?: string | null } | { id: null; name: string; create: true };
interface Option { id: string | null; name: string; detail: string; artist?: string | null }

/**
 * Searches artists or albums as you type (same name first, most credited first); Enter or a click picks one, and the
 * last option creates a new one with the typed name.
 */
export function EntityPicker({ kind, placeholder, onPick }: { kind: 'artist' | 'album'; placeholder: string; onPick: (p: Picked) => void }) {
	const [value, set_value] = useState('');
	const [options, set_options] = useState<Option[]>([]);
	const [active, set_active] = useState(0);
	const seq = useRef(0);
	const timer = useRef<ReturnType<typeof setTimeout>>(undefined);

	const search = async (q: string) => {
		const mine = ++seq.current;
		try {
			const data = await admin<{ items: { id: string; name: string; tracks: number; artist?: string; album_type?: string; release_date?: string }[] }>(`/search/${kind}s`, { query: { q } });
			if (mine !== seq.current) return;
			set_options([
				...data.items.map(x => ({
					id: x.id,
					name: x.name,
					artist: x.artist ?? null,
					detail: kind === 'artist'
						? `${x.tracks} track${x.tracks === 1 ? '' : 's'} · ${short_id(x.id)}`
						: [x.artist, x.album_type?.toLowerCase(), x.release_date?.slice(0, 4), `${x.tracks} tracks`].filter(Boolean).join(' · ')
				})),
				{ id: null, name: q, detail: '' }
			]);
			set_active(0);
		} catch (err) {
			toast.error((err as Error).message);
		}
	};
	const pick = (o: Option) => {
		set_value('');
		set_options([]);
		onPick(o.id ? { id: o.id, name: o.name, artist: o.artist } : { id: null, name: o.name, create: true });
	};

	return (
		<div className="relative">
			<Input
				value={value}
				placeholder={placeholder}
				onChange={(e) => {
					set_value(e.target.value);
					clearTimeout(timer.current);
					const q = e.target.value.trim();
					if (!q) { set_options([]); return; }
					timer.current = setTimeout(() => void search(q), 200);
				}}
				onKeyDown={(e) => {
					if (options.length === 0) return;
					if (e.key === 'ArrowDown') { set_active(a => Math.min(a + 1, options.length - 1)); e.preventDefault(); }
					else if (e.key === 'ArrowUp') { set_active(a => Math.max(a - 1, 0)); e.preventDefault(); }
					else if (e.key === 'Enter') { pick(options[active]); e.preventDefault(); }
					else if (e.key === 'Escape') set_options([]);
				}}
				onBlur={() => setTimeout(() => set_options([]), 150)}
			/>
			{options.length > 0 && (
				<div className="absolute z-20 mt-1 max-h-72 w-full overflow-y-auto rounded-md border bg-popover p-1 shadow-lg">
					{options.map((o, i) => (
						<div
							key={o.id ?? 'create'}
							onMouseDown={(e) => { e.preventDefault(); pick(o); }}
							className={cn('flex cursor-pointer items-baseline gap-2 rounded px-2 py-1.5', i === active && 'bg-accent')}
						>
							{o.id ? <><span>{o.name}</span><span className="truncate text-[12px] text-muted-foreground">{o.detail}</span></> : <span className="font-medium">Create {kind} “{o.name}”</span>}
						</div>
					))}
				</div>
			)}
		</div>
	);
}

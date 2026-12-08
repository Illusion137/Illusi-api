'use client';

import Link from 'next/link';
import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { Mark } from '@/components/kit/kit';
import { Ago } from '@/components/kit/time';
import { Button } from '@/components/ui/button';
import { track_length } from '@/lib/format_media';
import { cn } from '@/lib/utils';
import { current_line, parse_lyrics } from './lyrics_parse';
import { usePlayback } from './playback';

export interface LyricsVersion {
	id: number; service: string; sync_type: string; format: string; raw_content: string; parser_version: number | null;
	source_user_id: string | null; source_username: string | null; created_at: string; modified_at: string;
}
export interface LyricsLookup { service: string; status: string; attempts: number; attempted_at: string; retry_after: string | null }

/**
 * Every lyrics version of the track, one at a time or two side by side. Synced versions follow playback (click a line
 * to jump there); the raw text is a toggle away.
 */
export function LyricsWorkbench({ versions, lookups }: { versions: LyricsVersion[]; lookups: LyricsLookup[] }) {
	const [selected, set_selected] = useState<number[]>(versions.slice(0, 1).map(v => v.id));
	const [raw, set_raw] = useState(false);
	const toggle = (id: number) => set_selected(prev => (prev.includes(id) ? prev.filter(x => x !== id) : [...prev.slice(-1), id]));
	return (
		<div>
			<div className="mb-3 flex flex-wrap items-center gap-1.5">
				{versions.map(v => (
					<button
						key={v.id}
						type="button"
						onClick={() => toggle(v.id)}
						className={cn('rounded-md border px-2 py-1 text-left text-[12px] hover:bg-accent', selected.includes(v.id) && 'border-brand/60 bg-brand/10')}
					>
						<span className="font-medium">{v.service.toLowerCase()}</span>
						<span className="ml-1.5 text-muted-foreground">{v.sync_type.toLowerCase()} · {v.format.toLowerCase()}</span>
					</button>
				))}
				<Button variant="ghost" size="xs" className="ml-auto" onClick={() => set_raw(r => !r)}>{raw ? 'Parsed' : 'Raw'}</Button>
			</div>
			{versions.length === 0 && <p className="text-muted-foreground">No lyrics stored.</p>}
			<div className={cn('grid gap-3', selected.length > 1 && 'md:grid-cols-2')}>
				{selected.map((id) => {
					const v = versions.find(x => x.id === id);
					return v ? <Version key={id} version={v} raw={raw} /> : null;
				})}
			</div>
			{lookups.length > 0 && (
				<div className="mt-3 flex flex-wrap gap-x-4 gap-y-1 border-t pt-2.5 text-[12px]">
					<span className="text-muted-foreground">Lookups</span>
					{lookups.map(l => (
						<span key={l.service} title={`${l.attempts} attempt${l.attempts === 1 ? '' : 's'}${l.retry_after ? `, retry after ${new Date(l.retry_after).toLocaleString()}` : ''}`}>
							<Mark tone={l.status === 'FOUND' ? 'ok' : l.status === 'NOT_FOUND' ? 'idle' : 'warn'}>{l.service.toLowerCase()} {l.status.toLowerCase().replace('_', ' ')}</Mark>
							<span className="ml-1 text-muted-foreground"><Ago value={l.attempted_at} /></span>
						</span>
					))}
				</div>
			)}
		</div>
	);
}

function Version({ version: v, raw }: { version: LyricsVersion; raw: boolean }) {
	const p = usePlayback();
	// TTML parses with the browser's DOMParser: on the server the lines wait for hydration.
	const client = useSyncExternalStore(() => () => undefined, () => true, () => false);
	const lines = useMemo(() => (client ? parse_lyrics(v.format, v.raw_content) : []), [client, v.format, v.raw_content]);
	const synced = lines.some(l => l.start_ms !== null);
	const active = synced ? current_line(lines, p.time) : -1;
	const box = useRef<HTMLDivElement>(null);
	useEffect(() => {
		if (!p.playing || active < 0) return;
		const el = box.current?.querySelector<HTMLElement>(`[data-line="${active}"]`);
		if (el && box.current) box.current.scrollTo({ top: el.offsetTop - box.current.clientHeight / 3, behavior: 'smooth' });
	}, [active, p.playing]);

	return (
		<div className="min-w-0 rounded-md border">
			<div className="flex flex-wrap items-baseline gap-x-2 border-b px-3 py-1.5 text-[12px] text-muted-foreground">
				<span className="font-medium text-foreground">{v.service.toLowerCase()}</span>
				<span>{lines.length} lines</span>
				{v.source_user_id && <Link href={`/users/${v.source_user_id}`} className="hover:underline">from {v.source_username ?? 'a user'}</Link>}
				<span className="ml-auto">updated <Ago value={v.modified_at} /></span>
			</div>
			<div ref={box} className="relative max-h-[420px] overflow-y-auto px-3 py-2">
				{raw
					? <pre className="font-mono text-[11px] leading-[17px] break-all whitespace-pre-wrap">{v.raw_content}</pre>
					: !client
						? <p className="text-muted-foreground">Loading…</p>
						: lines.length === 0
						? <p className="text-destructive">Couldn&apos;t parse this {v.format.toLowerCase()}.</p>
						: lines.map((l, i) => (
								<div
									key={i}
									data-line={i}
									onClick={() => l.start_ms !== null && p.seek(l.start_ms)}
									className={cn(
										'flex gap-3 rounded px-1 py-0.5 leading-6 transition-colors',
										l.start_ms !== null && 'cursor-pointer hover:bg-accent/50',
										i === active ? 'bg-brand/15 text-foreground' : active >= 0 && i < active ? 'text-muted-foreground' : ''
									)}
								>
									{synced && <span className="w-10 shrink-0 pt-px font-mono text-[11px] text-muted-foreground tabular-nums">{l.start_ms !== null ? track_length(l.start_ms) : ''}</span>}
									<span className={cn(i === active && 'font-medium')}>{l.text}</span>
								</div>
							))}
			</div>
		</div>
	);
}

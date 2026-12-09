'use client';

import { useEffect, useMemo, useRef } from 'react';
import { track_length } from '@/lib/format_media';
import { cn } from '@/lib/utils';
import { usePlayback } from './playback';
import { rough_lyrics } from './rough_lyrics';

/** The analyzer's heard words laid out as lyrics, one line per few bars; click a line to seek. */
export function RoughLyrics({ words, word_times, bars }: { words: string[]; word_times: number[]; bars: number[] }) {
	const p = usePlayback();
	const lines = useMemo(() => rough_lyrics(words, word_times, bars), [words, word_times, bars]);
	let active = -1;
	for (let i = 0; i < lines.length && lines[i].start_ms <= p.time; i++) active = i;
	const box = useRef<HTMLDivElement>(null);
	useEffect(() => {
		if (!p.playing || active < 0) return;
		const el = box.current?.querySelector<HTMLElement>(`[data-line="${active}"]`);
		if (el && box.current) box.current.scrollTo({ top: el.offsetTop - box.current.clientHeight / 3, behavior: 'smooth' });
	}, [active, p.playing]);

	if (lines.length === 0) return <p className="text-muted-foreground">No words heard.</p>;
	return (
		<div ref={box} className="relative max-h-[420px] overflow-y-auto">
			{lines.map((l, i) => (
				<div
					key={i}
					data-line={i}
					onClick={() => p.seek(l.start_ms)}
					className={cn(
						'flex cursor-pointer gap-3 rounded px-1 py-0.5 leading-6 transition-colors hover:bg-accent/50',
						l.stanza && 'mt-3',
						i === active ? 'bg-brand/15 text-foreground' : active >= 0 && i < active ? 'text-muted-foreground' : ''
					)}
				>
					<span className="w-10 shrink-0 pt-px font-mono text-[11px] text-muted-foreground tabular-nums">{track_length(l.start_ms)}</span>
					<span className={cn(i === active && 'font-medium')}>{l.text}</span>
				</div>
			))}
		</div>
	);
}

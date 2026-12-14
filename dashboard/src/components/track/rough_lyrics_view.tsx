'use client';

import { CopyIcon } from 'lucide-react';
import { useEffect, useMemo, useRef } from 'react';
import { toast } from 'sonner';
import { Panel } from '@/components/kit/kit';
import { Button } from '@/components/ui/button';
import { track_length } from '@/lib/format_media';
import { cn } from '@/lib/utils';
import { usePlayback } from './playback';
import { rough_lyrics } from './rough_lyrics';

/** The analyzer's heard words laid out as lyrics; click a line to seek, or copy them all as plain text. */
export function RoughLyrics({ words, word_times, bars, info }: { words: string[]; word_times: number[]; bars: number[]; info: string }) {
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

	const copy = () => {
		const text = lines.map(l => (l.stanza ? `\n${l.text}` : l.text)).join('\n');
		navigator.clipboard.writeText(text).then(() => toast.success(`Copied ${lines.length} lines`), () => toast.error('Couldn\'t copy'));
	};

	return (
		<Panel
			title="Rough lyrics"
			className="xl:col-span-2"
			aside={(
				<>
					<span className="text-[12px] text-muted-foreground">{info}</span>
					<Button variant="ghost" size="xs" disabled={lines.length === 0} onClick={copy}><CopyIcon />Copy lines</Button>
				</>
			)}
		>
			{lines.length === 0
				? <p className="text-muted-foreground">No words heard.</p>
				: (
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
					)}
		</Panel>
	);
}

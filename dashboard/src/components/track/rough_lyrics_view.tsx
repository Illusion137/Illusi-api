'use client';

import { CopyIcon } from 'lucide-react';
import { Fragment, useEffect, useMemo, useRef, useSyncExternalStore } from 'react';
import { toast } from 'sonner';
import { Panel } from '@/components/kit/kit';
import { Button } from '@/components/ui/button';
import { Switch } from '@/components/ui/switch';
import { track_length } from '@/lib/format_media';
import { cn } from '@/lib/utils';
import { usePlayback } from './playback';
import { rough_lyrics } from './rough_lyrics';
import { song_sections } from './song_sections';

const SECTIONS_KEY = 'illusi-admin:rough-sections';
const section_listeners = new Set<() => void>();

/** Whether section tags are on, remembered in this browser. */
function useShowSections(): [boolean, (on: boolean) => void] {
	const on = useSyncExternalStore(
		(cb) => {
			section_listeners.add(cb);
			return () => section_listeners.delete(cb);
		},
		() => {
			try { return localStorage.getItem(SECTIONS_KEY) === '1'; } catch { return false; }
		},
		() => false
	);
	const set = (next: boolean) => {
		try { localStorage.setItem(SECTIONS_KEY, next ? '1' : '0'); } catch { /* storage unavailable */ }
		for (const l of section_listeners) l();
	};
	return [on, set];
}

/**
 * The analyzer's heard words laid out as lyrics; click a line to seek, or copy them all as plain text. With the
 * alignment's repeats, rough [Intro] / [Verse] / [Chorus] / [Outro] tags can be switched on (and are copied too).
 */
export function RoughLyrics({ words, word_times, bars, repeats, info }: { words: string[]; word_times: number[]; bars: number[]; repeats: number[] | null; info: string }) {
	const p = usePlayback();
	const lines = useMemo(() => rough_lyrics(words, word_times, bars), [words, word_times, bars]);
	const [show_sections, set_show_sections] = useShowSections();
	const sections = useMemo(() => (show_sections && repeats?.length ? song_sections(lines, repeats) : null), [show_sections, lines, repeats]);
	let active = -1;
	for (let i = 0; i < lines.length && lines[i].start_ms <= p.time; i++) active = i;
	const box = useRef<HTMLDivElement>(null);
	useEffect(() => {
		if (!p.playing || active < 0) return;
		const el = box.current?.querySelector<HTMLElement>(`[data-line="${active}"]`);
		if (el && box.current) box.current.scrollTo({ top: el.offsetTop - box.current.clientHeight / 3, behavior: 'smooth' });
	}, [active, p.playing]);

	const copy = () => {
		const text = lines.map((l, i) => {
			const tag = sections?.[i];
			if (tag) return `${i > 0 ? '\n' : ''}[${tag}]\n${l.text}`;
			return l.stanza ? `\n${l.text}` : l.text;
		}).join('\n');
		navigator.clipboard.writeText(text).then(() => toast.success(`Copied ${lines.length} lines`), () => toast.error('Couldn\'t copy'));
	};

	return (
		<Panel
			title="Rough lyrics"
			className="xl:col-span-2"
			aside={(
				<>
					<span className="text-[12px] text-muted-foreground">{info}</span>
					<label
						className={cn('flex items-center gap-1.5 text-[12px] text-muted-foreground', !repeats?.length && 'opacity-50')}
						title={repeats?.length ? 'Rough section tags from where the vocals repeat' : 'Needs the alignment\'s repeats'}
					>
						<Switch size="sm" checked={show_sections && !!repeats?.length} disabled={!repeats?.length} onCheckedChange={set_show_sections} />
						Sections
					</label>
					<Button variant="ghost" size="xs" disabled={lines.length === 0} onClick={copy}><CopyIcon />Copy lines</Button>
				</>
			)}
		>
			{lines.length === 0
				? <p className="text-muted-foreground">No words heard.</p>
				: (
						<div ref={box} className="relative max-h-[420px] overflow-y-auto">
							{show_sections && repeats?.length && !sections ? <p className="mb-2 text-[12px] text-muted-foreground">No repeated chorus found.</p> : null}
							{lines.map((l, i) => (
								<Fragment key={i}>
									{sections?.[i] && <div className={cn('px-1 pb-0.5 font-mono text-[11px] font-medium text-brand', i > 0 && 'mt-3')}>[{sections[i]}]</div>}
									<div
										data-line={i}
										onClick={() => p.seek(l.start_ms)}
										className={cn(
											'flex cursor-pointer gap-3 rounded px-1 py-0.5 leading-6 transition-colors hover:bg-accent/50',
											l.stanza && !sections?.[i] && 'mt-3',
											i === active ? 'bg-brand/15 text-foreground' : active >= 0 && i < active ? 'text-muted-foreground' : ''
										)}
									>
										<span className="w-10 shrink-0 pt-px font-mono text-[11px] text-muted-foreground tabular-nums">{track_length(l.start_ms)}</span>
										<span className={cn(i === active && 'font-medium')}>{l.text}</span>
									</div>
								</Fragment>
							))}
						</div>
					)}
		</Panel>
	);
}

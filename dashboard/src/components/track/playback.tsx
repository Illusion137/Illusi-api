'use client';

import { PauseIcon, PlayIcon } from 'lucide-react';
import { createContext, use, useEffect, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { Button } from '@/components/ui/button';
import { track_length } from '@/lib/format_media';

interface Playback {
	/** Current position in ms (updates every frame while playing). */
	time: number;
	duration: number;
	playing: boolean;
	available: boolean;
	seek: (ms: number) => void;
	toggle: () => void;
}

const PlaybackContext = createContext<Playback>({ time: 0, duration: 0, playing: false, available: false, seek: () => undefined, toggle: () => undefined });

export function usePlayback() {
	return use(PlaybackContext);
}

/** One audio element for the page; the timeline, player and lyrics all read and move its position. */
export function PlaybackProvider({ src, duration_ms, children }: { src: string | null; duration_ms: number; children: ReactNode }) {
	const audio = useRef<HTMLAudioElement>(null);
	const [time, set_time] = useState(0);
	const [duration, set_duration] = useState(duration_ms);
	const [playing, set_playing] = useState(false);
	const [failed, set_failed] = useState(false);

	useEffect(() => {
		if (!playing) return;
		let frame = 0;
		const tick = () => {
			if (audio.current) set_time(audio.current.currentTime * 1000);
			frame = requestAnimationFrame(tick);
		};
		frame = requestAnimationFrame(tick);
		return () => cancelAnimationFrame(frame);
	}, [playing]);

	const value: Playback = {
		time,
		duration,
		playing,
		available: !!src && !failed,
		seek: (ms) => {
			set_time(ms);
			if (audio.current) audio.current.currentTime = ms / 1000;
		},
		toggle: () => {
			const a = audio.current;
			if (!a) return;
			if (a.paused) void a.play().catch(() => set_failed(true));
			else a.pause();
		}
	};

	return (
		<PlaybackContext value={value}>
			{src && (
				<audio
					ref={audio}
					src={src}
					preload="metadata"
					onPlay={() => set_playing(true)}
					onPause={() => set_playing(false)}
					onEnded={() => set_playing(false)}
					onLoadedMetadata={(e) => { if (Number.isFinite(e.currentTarget.duration)) set_duration(e.currentTarget.duration * 1000); }}
					onTimeUpdate={e => !playing && set_time(e.currentTarget.currentTime * 1000)}
					onError={() => set_failed(true)}
				/>
			)}
			{children}
		</PlaybackContext>
	);
}

export function PlayButton() {
	const p = usePlayback();
	return (
		<div className="flex items-center gap-3">
			<Button size="icon" className="rounded-full" onClick={p.toggle} disabled={!p.available} aria-label={p.playing ? 'Pause' : 'Play'}>
				{p.playing ? <PauseIcon /> : <PlayIcon className="translate-x-px" />}
			</Button>
			<span className="font-mono text-[12px] tabular-nums text-muted-foreground">{track_length(p.time)} / {track_length(p.duration)}</span>
			{!p.available && <span className="text-[12px] text-muted-foreground">No playable stored media</span>}
		</div>
	);
}

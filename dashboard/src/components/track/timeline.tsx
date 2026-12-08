'use client';

import { useRef, useState } from 'react';
import { track_length } from '@/lib/format_media';
import { usePlayback } from './playback';

export interface TimelineData {
	duration_ms: number;
	voice: number[] | null;
	speech: number[] | null;
	segments: number[] | null;
	downbeats: number[] | null;
	beats: number[] | null;
	words: string[] | null;
	word_times: number[] | null;
}

const H = 132;
const LANES = { voice: [8, 64], segments: [70, 78], beats: [84, 98], words: [104, 126] } as const;

/**
 * The analyzer's view of the track on one time axis: voice probability (filled) over speech (line), voiced spans,
 * downbeats (tall) and beats (short), and Whisper's words. Click to seek; hover shows the time and word.
 */
export function Timeline({ data }: { data: TimelineData }) {
	const p = usePlayback();
	const ref = useRef<SVGSVGElement>(null);
	const [hover, set_hover] = useState<{ x: number; ms: number } | null>(null);
	const W = 1000;
	const dur = Math.max(1, p.duration || data.duration_ms);
	const x = (ms: number) => (ms / dur) * W;
	const at = (e: React.MouseEvent) => {
		const r = ref.current!.getBoundingClientRect();
		const f = Math.min(1, Math.max(0, (e.clientX - r.left) / r.width));
		return { x: f * W, ms: f * dur };
	};
	const curve = (values: number[], [top, bottom]: readonly [number, number], close: boolean) => {
		const pts = values.map((v, i) => `${((i + 0.5) / values.length) * W},${bottom - v * (bottom - top)}`);
		return close ? `M0,${bottom} L${pts.join(' L')} L${W},${bottom} Z` : `M${pts.join(' L')}`;
	};
	const pairs = (flat: number[] | null) => {
		const out: [number, number][] = [];
		for (let i = 0; flat && i + 1 < flat.length; i += 2) out.push([flat[i], flat[i + 1]]);
		return out;
	};
	const word_spans = pairs(data.word_times);
	const hover_word = hover ? word_spans.findIndex(([s, e]) => hover.ms >= s && hover.ms <= e) : -1;

	return (
		<div className="relative select-none">
			<svg
				ref={ref}
				viewBox={`0 0 ${W} ${H}`}
				preserveAspectRatio="none"
				className="h-[132px] w-full cursor-pointer"
				onMouseMove={e => set_hover(at(e))}
				onMouseLeave={() => set_hover(null)}
				onClick={e => p.seek(at(e).ms)}
			>
				<rect x="0" y="0" width={W} height={H} fill="var(--muted)" opacity="0.35" />
				{data.voice && <path d={curve(data.voice, LANES.voice, true)} fill="var(--brand)" opacity="0.55" />}
				{data.speech && <path d={curve(data.speech, LANES.voice, false)} fill="none" stroke="var(--brand-2)" strokeWidth="1.2" vectorEffect="non-scaling-stroke" opacity="0.9" />}
				{pairs(data.segments).map(([s, e], i) => <rect key={i} x={x(s)} y={LANES.segments[0]} width={Math.max(1, x(e) - x(s))} height={LANES.segments[1] - LANES.segments[0]} fill="var(--brand)" rx="1" />)}
				{data.beats?.map((b, i) => <line key={`b${i}`} x1={x(b)} x2={x(b)} y1={LANES.beats[1] - 5} y2={LANES.beats[1]} stroke="var(--muted-foreground)" strokeWidth="1" vectorEffect="non-scaling-stroke" opacity="0.6" />)}
				{data.downbeats?.map((b, i) => <line key={`d${i}`} x1={x(b)} x2={x(b)} y1={LANES.beats[0]} y2={LANES.beats[1]} stroke="var(--foreground)" strokeWidth="1" vectorEffect="non-scaling-stroke" opacity="0.7" />)}
				{word_spans.map(([s, e], i) => <rect key={`w${i}`} x={x(s)} y={LANES.words[0]} width={Math.max(0.8, x(e) - x(s))} height={LANES.words[1] - LANES.words[0]} fill={i === hover_word ? 'var(--brand-2)' : 'var(--foreground)'} opacity={i === hover_word ? 0.9 : 0.22} />)}
				<line x1={x(p.time)} x2={x(p.time)} y1="0" y2={H} stroke="var(--brand-2)" strokeWidth="2" vectorEffect="non-scaling-stroke" />
				{hover && <line x1={hover.x} x2={hover.x} y1="0" y2={H} stroke="var(--foreground)" strokeWidth="1" vectorEffect="non-scaling-stroke" opacity="0.4" />}
			</svg>
			{hover && (
				<div className="pointer-events-none absolute -top-7 rounded bg-popover px-1.5 py-0.5 font-mono text-[11px] whitespace-nowrap shadow" style={{ left: `${(hover.x / W) * 100}%`, transform: 'translateX(-50%)' }}>
					{track_length(hover.ms)}{hover_word >= 0 && data.words ? ` · ${data.words[hover_word]}` : ''}
				</div>
			)}
			<div className="mt-1.5 flex flex-wrap gap-x-4 gap-y-1 text-[11px] text-muted-foreground">
				<Legend color="var(--brand)" label="voice" />
				{data.speech && <Legend color="var(--brand-2)" label="speech" line />}
				<Legend color="var(--brand)" label="voiced spans" />
				<Legend color="var(--foreground)" label="downbeats · beats" line />
				{word_spans.length > 0 && <Legend color="var(--foreground)" label={`${word_spans.length} words`} />}
			</div>
		</div>
	);
}

function Legend({ color, label, line }: { color: string; label: string; line?: boolean }) {
	return (
		<span className="inline-flex items-center gap-1.5">
			<span className={line ? 'h-0.5 w-3' : 'size-2 rounded-sm'} style={{ background: color, opacity: 0.8 }} />
			{label}
		</span>
	);
}

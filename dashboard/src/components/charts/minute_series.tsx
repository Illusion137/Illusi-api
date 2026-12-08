'use client';

import { useRef, useState } from 'react';

export interface MinutePoint { minute: string; value: number }

/**
 * One series over a day, one point per minute (gaps stay empty). Thin 2 px line over a light fill, recessive grid,
 * and a crosshair with the minute's value on hover.
 */
export function MinuteSeries({ points, color, unit, height = 160 }: { points: MinutePoint[]; color: string; unit: string; height?: number }) {
	const ref = useRef<SVGSVGElement>(null);
	const [hover, set_hover] = useState<number | null>(null);
	const W = 1000;
	const H = height;
	const PAD_T = 8;
	const PAD_B = 18;
	if (points.length === 0) return <p className="py-6 text-center text-muted-foreground">No requests.</p>;
	const day = points[0].minute.slice(0, 10);
	const minute_of = (m: string) => Number(m.slice(11, 13)) * 60 + Number(m.slice(14, 16));
	const max = Math.max(1, ...points.map(p => p.value));
	const nice = nice_max(max);
	const x = (minute: number) => (minute / 1439) * W;
	const y = (v: number) => H - PAD_B - (v / nice) * (H - PAD_T - PAD_B);
	const by_minute = new Map(points.map(p => [minute_of(p.minute), p.value]));
	// Missing minutes are zero: the line drops to the baseline instead of bridging the gap.
	const xs = Array.from({ length: 1440 }, (_, m) => m).filter(m => m >= minute_of(points[0].minute) && m <= minute_of(points.at(-1)!.minute));
	const path = xs.map((m, i) => `${i ? 'L' : 'M'}${x(m).toFixed(1)},${y(by_minute.get(m) ?? 0).toFixed(1)}`).join(' ');
	const area = `${path} L${x(xs.at(-1)!)},${y(0)} L${x(xs[0])},${y(0)} Z`;
	const at = (e: React.MouseEvent) => {
		const r = ref.current!.getBoundingClientRect();
		const m = Math.round(((e.clientX - r.left) / r.width) * 1439);
		set_hover(Math.min(xs.at(-1)!, Math.max(xs[0], m)));
	};
	const hhmm = (m: number) => `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;

	return (
		<div className="relative">
			<svg ref={ref} viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" className="w-full" style={{ height: H }} onMouseMove={at} onMouseLeave={() => set_hover(null)} role="img" aria-label={`${unit} per minute on ${day}`}>
				{[0, 0.5, 1].map(f => <line key={f} x1="0" x2={W} y1={y(nice * f)} y2={y(nice * f)} stroke="var(--border)" strokeWidth="1" vectorEffect="non-scaling-stroke" />)}
				{[0, 6, 12, 18].map(h => <line key={h} x1={x(h * 60)} x2={x(h * 60)} y1={PAD_T} y2={H - PAD_B} stroke="var(--border)" strokeWidth="1" strokeDasharray="2 4" vectorEffect="non-scaling-stroke" />)}
				<path d={area} fill={color} opacity="0.12" />
				<path d={path} fill="none" stroke={color} strokeWidth="2" strokeLinejoin="round" vectorEffect="non-scaling-stroke" />
				{hover !== null && (
					<>
						<line x1={x(hover)} x2={x(hover)} y1={PAD_T} y2={H - PAD_B} stroke="var(--muted-foreground)" strokeWidth="1" vectorEffect="non-scaling-stroke" />
						<circle cx={x(hover)} cy={y(by_minute.get(hover) ?? 0)} r="4" fill={color} stroke="var(--card)" strokeWidth="2" vectorEffect="non-scaling-stroke" />
					</>
				)}
			</svg>
			<div className="pointer-events-none absolute inset-x-0 bottom-0 flex justify-between font-mono text-[10px] text-muted-foreground">
				{['00:00', '06:00', '12:00', '18:00', '24:00'].map(t => <span key={t}>{t}</span>)}
			</div>
			<div className="pointer-events-none absolute top-0 left-1 font-mono text-[10px] text-muted-foreground">{nice}</div>
			{hover !== null && (
				<div className="pointer-events-none absolute top-1 rounded-md border bg-popover px-2 py-1 text-[12px] shadow-sm" style={{ left: `${(x(hover) / W) * 100}%`, transform: `translateX(${hover > 1080 ? '-105%' : '8px'})` }}>
					<div className="font-mono text-muted-foreground">{hhmm(hover)} UTC</div>
					<div><span className="font-mono tabular-nums">{(by_minute.get(hover) ?? 0).toLocaleString()}</span> {unit}</div>
				</div>
			)}
		</div>
	);
}

function nice_max(v: number) {
	const p = 10 ** Math.floor(Math.log10(v));
	for (const m of [1, 2, 2.5, 5, 10]) if (m * p >= v) return m * p;
	return 10 * p;
}

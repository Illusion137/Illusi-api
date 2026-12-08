'use client';

import { useState } from 'react';
import { bytes } from '@/lib/format';

export interface StackSeries { key: string; label: string; color: string }

/**
 * Bytes added per day, stacked by series in a fixed order (colors follow the series, never their size). 2 px gaps
 * between segments, a legend above, and the day's breakdown on hover.
 */
export function DailyStack({ days, series, height = 140, unit = 'bytes', per = 'day' }: { days: ({ day: string } & Record<string, number | string>)[]; series: StackSeries[]; height?: number; unit?: 'bytes' | 'count'; per?: 'day' | 'week' }) {
	const fmt = (n: number) => (unit === 'bytes' ? bytes(n) : n.toLocaleString());
	const [hover, set_hover] = useState<number | null>(null);
	const totals = days.map(d => series.reduce((a, s) => a + Number(d[s.key] ?? 0), 0));
	const max = Math.max(1, ...totals);
	const h = hover === null ? null : days[hover];
	return (
		<div>
			<div className="mb-2 flex flex-wrap items-center gap-x-4 gap-y-1 text-[12px] text-muted-foreground">
				{series.map(s => <span key={s.key} className="inline-flex items-center gap-1.5"><span className="size-2 rounded-[2px]" style={{ background: s.color }} />{s.label}</span>)}
				<span className="ml-auto tabular-nums">peak {fmt(max)}/{per}</span>
			</div>
			<div className="relative">
				<div className="flex items-end gap-[2px] border-b" style={{ height }} onMouseLeave={() => set_hover(null)}>
					{days.map((d, i) => (
						<div key={d.day} className="flex h-full min-w-0 flex-1 flex-col-reverse gap-[2px] hover:bg-accent/40" onMouseEnter={() => set_hover(i)}>
							{series.map((s) => {
								const v = Number(d[s.key] ?? 0);
								if (!v) return null;
								return <div key={s.key} className="w-full rounded-[2px]" style={{ background: s.color, height: `max(2px, ${(v / max) * 100}%)` }} />;
							})}
						</div>
					))}
				</div>
				<div className="mt-1 flex justify-between text-[11px] text-muted-foreground tabular-nums">
					<span>{days[0]?.day.slice(5)}</span><span>{days.at(-1)?.day.slice(5)}</span>
				</div>
				{h && (
					<div className="pointer-events-none absolute top-0 z-10 rounded-md border bg-popover px-3 py-2 text-[12px] shadow-md" style={{ left: `min(calc(${(hover! / days.length) * 100}% + 12px), calc(100% - 180px))` }}>
						<div className="mb-1 font-medium">{h.day}</div>
						{series.map(s => (
							<div key={s.key} className="flex items-center gap-2">
								<span className="size-2 rounded-[2px]" style={{ background: s.color }} />
								<span className="text-muted-foreground">{s.label}</span>
								<span className="ml-auto pl-4 tabular-nums">{fmt(Number(h[s.key] ?? 0))}</span>
							</div>
						))}
						<div className="mt-1 flex border-t pt-1"><span className="text-muted-foreground">Total</span><span className="ml-auto tabular-nums">{fmt(totals[hover!])}</span></div>
					</div>
				)}
			</div>
		</div>
	);
}

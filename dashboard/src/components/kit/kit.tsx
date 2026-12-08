import type { ReactNode } from 'react';
import { cn } from '@/lib/utils';

export function PageHeader({ title, meta, actions }: { title: ReactNode; meta?: ReactNode; actions?: ReactNode }) {
	return (
		<div className="mb-6 flex flex-wrap items-end gap-x-4 gap-y-2">
			<h1 className="text-[22px] font-semibold tracking-[-0.01em]">{title}</h1>
			{meta && <div className="pb-1 text-[12px] text-muted-foreground">{meta}</div>}
			{actions && <div className="ml-auto flex items-center gap-2">{actions}</div>}
		</div>
	);
}

/** A bordered section. `title` sits in a header row with optional `aside` (a status mark, a link). */
export function Panel({ title, aside, children, className, flush }: { title?: ReactNode; aside?: ReactNode; children: ReactNode; className?: string; flush?: boolean }) {
	return (
		<section className={cn('min-w-0 rounded-lg border bg-card', className)}>
			{(title || aside) && (
				<header className="flex items-center gap-3 border-b px-4 py-2.5">
					{title && <h2 className="text-[13px] font-medium">{title}</h2>}
					{aside && <div className="ml-auto flex items-center gap-2">{aside}</div>}
				</header>
			)}
			<div className={flush ? '' : 'px-4 py-3'}>{children}</div>
		</section>
	);
}

/** Label/value rows; rows whose value is `false` are dropped. */
export function KV({ rows }: { rows: ([ReactNode, ReactNode] | false | null | undefined)[] }) {
	return (
		<dl className="grid grid-cols-[minmax(0,max-content)_minmax(0,1fr)] gap-x-6 gap-y-1.5">
			{rows.filter(Boolean).map((row, i) => {
				const [k, v] = row as [ReactNode, ReactNode];
				return [
					<dt key={`k${i}`} className="text-muted-foreground">{k}</dt>,
					<dd key={`v${i}`} className="min-w-0 break-words">{v ?? <span className="text-muted-foreground">—</span>}</dd>
				];
			})}
		</dl>
	);
}

export type Tone = 'ok' | 'warn' | 'bad' | 'idle';
const TONE_DOT: Record<Tone, string> = { ok: 'bg-success', warn: 'bg-warning', bad: 'bg-destructive', idle: 'bg-muted-foreground/50' };
const TONE_TEXT: Record<Tone, string> = { ok: 'text-success', warn: 'text-warning', bad: 'text-destructive', idle: 'text-muted-foreground' };

/** A small dot and word: the house style for state, instead of filled pills. */
export function Mark({ tone, children }: { tone: Tone; children: ReactNode }) {
	return (
		<span className={cn('inline-flex items-center gap-1.5 whitespace-nowrap text-[12px]', TONE_TEXT[tone])}>
			<span className={cn('size-1.5 shrink-0 rounded-full', TONE_DOT[tone])} />
			{children}
		</span>
	);
}

export function Mono({ children, className }: { children: ReactNode; className?: string }) {
	return <span className={cn('font-mono text-[12px]', className)}>{children}</span>;
}

/** A thin usage bar. */
export function Meter({ value, tone = 'ok' }: { value: number; tone?: Tone }) {
	return (
		<div className="h-1 overflow-hidden rounded-full bg-muted">
			<div className={cn('h-full rounded-full', tone === 'bad' ? 'bg-destructive' : tone === 'warn' ? 'bg-warning' : 'bg-brand')} style={{ width: `${Math.min(100, Math.max(0, value * 100))}%` }} />
		</div>
	);
}

export function Empty({ children }: { children: ReactNode }) {
	return <div className="py-8 text-center text-muted-foreground">{children}</div>;
}

/** A headline number with a label, a line under it, and an optional meter. */
export function StatTile({ label, value, sub, children }: { label: ReactNode; value: ReactNode; sub?: ReactNode; children?: ReactNode }) {
	return (
		<div className="min-w-0 rounded-lg border bg-card p-3">
			<div className="text-[12px] text-muted-foreground">{label}</div>
			<div className="mt-1 text-[20px] font-medium tabular-nums">{value}</div>
			{sub && <div className="truncate text-[12px] text-muted-foreground">{sub}</div>}
			{children && <div className="mt-2">{children}</div>}
		</div>
	);
}

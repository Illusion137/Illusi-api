'use client';

import Link from 'next/link';
import { ChevronRightIcon } from 'lucide-react';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { Fragment, useCallback, useEffect, useRef, useState } from 'react';
import { Empty, Mono } from '@/components/kit/kit';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Switch } from '@/components/ui/switch';
import { admin } from '@/lib/client_api';
import { cn } from '@/lib/utils';

export interface LogFile { service: string; day: string; size: number; modified_at: string }
interface LogLine { line: number; entry: Record<string, unknown> }
interface LogsPage { lines: LogLine[]; has_more: boolean; last_line: number | null }

const TEXT_FILTERS = ['scope', 'request_id', 'user_id', 'q'] as const;
const TAIL_MS = 3000;
const LEVEL_TONE: Record<string, string> = { error: 'text-destructive', warn: 'text-warning', debug: 'text-muted-foreground' };

/** Filters live in the URL, so any view of the logs is a link. */
export function LogsView({ files }: { files: LogFile[] }) {
	const router = useRouter();
	const pathname = usePathname();
	const params = useSearchParams();
	const services = [...new Set(files.map(f => f.service))].sort();
	const service = params.get('service') ?? (services.includes('api') ? 'api' : services[0] ?? 'api');
	const days = files.filter(f => f.service === service).map(f => f.day);
	const day = params.get('day') ?? days[0] ?? new Date().toISOString().slice(0, 10);
	const level = params.get('level') ?? 'info';
	const access = params.get('access') === '1';
	const filters = Object.fromEntries(TEXT_FILTERS.map(k => [k, params.get(k) ?? ''])) as Record<typeof TEXT_FILTERS[number], string>;
	const is_today = day === days[0];

	const [lines, set_lines] = useState<LogLine[]>([]);
	const [has_more, set_has_more] = useState(false);
	const [error, set_error] = useState<string | null>(null);
	/** Which query `lines` answer; while it differs from the current one, a load is under way. */
	const [loaded_key, set_loaded_key] = useState<string | null>(null);
	const [tail, set_tail] = useState(true);
	const [open, set_open] = useState<Set<number>>(new Set());
	const last_line = useRef(0);
	const query = { service, day, level, access, ...filters, limit: 200 };
	const query_key = JSON.stringify(query);
	const loading = loaded_key !== query_key;

	const set_param = useCallback((changes: Record<string, string | null>) => {
		const next = new URLSearchParams(params);
		for (const [k, v] of Object.entries(changes)) {
			if (v) next.set(k, v);
			else next.delete(k);
		}
		router.replace(`${pathname}?${next}`, { scroll: false });
	}, [params, pathname, router]);

	useEffect(() => {
		const ctrl = new AbortController();
		admin<LogsPage>('/logs', { query: JSON.parse(query_key) as Record<string, string>, signal: ctrl.signal })
			.then((page) => {
				set_lines(page.lines);
				set_has_more(page.has_more);
				last_line.current = page.last_line ?? 0;
				set_error(null);
				set_open(new Set());
				set_loaded_key(query_key);
			})
			.catch((err: Error) => {
				if (err.name === 'AbortError') return;
				set_lines([]);
				set_error(err.message);
				set_loaded_key(query_key);
			});
		return () => ctrl.abort();
	}, [query_key]);

	// Live tail: today's file only, newer lines prepended.
	useEffect(() => {
		if (!tail || !is_today || loading || error) return;
		const timer = setInterval(() => {
			if (document.hidden) return;
			admin<LogsPage>('/logs', { query: { ...JSON.parse(query_key) as Record<string, string>, after: last_line.current } })
				.then((page) => {
					if (page.last_line) last_line.current = page.last_line;
					if (page.lines.length) set_lines(prev => [...page.lines, ...prev].slice(0, 2000));
				})
				.catch(() => undefined);
		}, TAIL_MS);
		return () => clearInterval(timer);
	}, [tail, is_today, loading, error, query_key]);

	const load_older = async () => {
		const oldest = lines.at(-1)?.line;
		if (!oldest) return;
		const page = await admin<LogsPage>('/logs', { query: { ...query, before: oldest } });
		set_lines(prev => [...prev, ...page.lines]);
		set_has_more(page.has_more);
	};

	const toggle = (line: number) => set_open((prev) => {
		const next = new Set(prev);
		if (next.has(line)) next.delete(line);
		else next.add(line);
		return next;
	});

	return (
		<>
			<div className="mb-3 flex flex-wrap items-center gap-2">
				<Select value={service} onValueChange={v => set_param({ service: v, day: null })}>
					<SelectTrigger size="sm" className="w-[120px]"><SelectValue /></SelectTrigger>
					<SelectContent>{(services.length ? services : [service]).map(s => <SelectItem key={s} value={s}>{s}</SelectItem>)}</SelectContent>
				</Select>
				<Select value={day} onValueChange={v => set_param({ day: v === days[0] ? null : v })}>
					<SelectTrigger size="sm" className="w-[130px]"><SelectValue /></SelectTrigger>
					<SelectContent>{(days.length ? days : [day]).map(d => <SelectItem key={d} value={d}>{d}</SelectItem>)}</SelectContent>
				</Select>
				<Select value={level} onValueChange={v => set_param({ level: v === 'info' ? null : v })}>
					<SelectTrigger size="sm" className="w-[100px]"><SelectValue /></SelectTrigger>
					<SelectContent>
						<SelectItem value="debug">debug+</SelectItem>
						<SelectItem value="info">info+</SelectItem>
						<SelectItem value="warn">warn+</SelectItem>
						<SelectItem value="error">error</SelectItem>
					</SelectContent>
				</Select>
				<label className="flex items-center gap-2 px-1 text-muted-foreground">
					<Switch size="sm" checked={access} onCheckedChange={v => set_param({ access: v ? '1' : null })} />
					Access log
				</label>
				<FilterInputs values={filters} onApply={changes => set_param(changes)} />
				{is_today && (
					<label className="ml-auto flex items-center gap-2 text-muted-foreground">
						<Switch size="sm" checked={tail} onCheckedChange={set_tail} />
						<span className="flex items-center gap-1.5">
							{tail && <span className="size-1.5 animate-pulse rounded-full bg-success" />}
							Follow
						</span>
					</label>
				)}
			</div>
			<div className="overflow-hidden rounded-lg border bg-card">
				{error
					? <Empty>{error}</Empty>
					: loading && lines.length === 0
						? <Empty>Loading…</Empty>
						: lines.length === 0
							? <Empty>No lines match.</Empty>
							: (
									<div className="overflow-x-auto">
										<table className="w-full font-mono text-[12px] leading-[18px]">
											<tbody>
												{lines.map(({ line, entry }) => (
													<Fragment key={line}>
														<LogRow entry={entry} open={open.has(line)} onToggle={() => toggle(line)} onFilter={(k, v) => set_param({ [k]: v })} />
														{open.has(line) && (
															<tr className="border-b bg-muted/40">
																<td colSpan={6} className="px-4 py-2">
																	<pre className="whitespace-pre-wrap break-all text-[12px]">{JSON.stringify(entry, null, 2)}</pre>
																	<div className="mt-1 text-muted-foreground">line {line}</div>
																</td>
															</tr>
														)}
													</Fragment>
												))}
											</tbody>
										</table>
									</div>
								)}
			</div>
			<div className="mt-3 text-center">
				{has_more
					? <Button variant="outline" size="sm" onClick={() => void load_older()}>Load older</Button>
					: lines.length > 0 && <span className="text-[12px] text-muted-foreground">Start of file</span>}
			</div>
		</>
	);
}

function FilterInputs({ values, onApply }: { values: Record<string, string>; onApply: (changes: Record<string, string | null>) => void }) {
	const [draft, set_draft] = useState(values);
	const [synced, set_synced] = useState(values);
	// Clicking a scope or id in a row changes the URL; show it in the inputs.
	if (JSON.stringify(values) !== JSON.stringify(synced)) {
		set_synced(values);
		set_draft(values);
	}
	const apply = () => onApply(Object.fromEntries(Object.entries(draft).map(([k, v]) => [k, v.trim() || null])));
	const field = (key: string, placeholder: string, width: string) => (
		<Input
			value={draft[key] ?? ''}
			placeholder={placeholder}
			onChange={e => set_draft({ ...draft, [key]: e.target.value })}
			onKeyDown={(e) => { if (e.key === 'Enter') apply(); }}
			className={cn('h-7 font-mono text-[12px]', width)}
		/>
	);
	return (
		<>
			{field('scope', 'scope', 'w-[100px]')}
			{field('request_id', 'request id', 'w-[140px]')}
			{field('user_id', 'user id', 'w-[140px]')}
			{field('q', 'contains…', 'w-[180px]')}
			<Button size="sm" variant="secondary" onClick={apply}>Apply</Button>
		</>
	);
}

function LogRow({ entry, open, onToggle, onFilter }: { entry: Record<string, unknown>; open: boolean; onToggle: () => void; onFilter: (key: string, value: string) => void }) {
	const level = String(entry.level ?? 'info');
	const time = typeof entry.time === 'string' ? entry.time : typeof entry.ts === 'string' ? entry.ts : null;
	const msg = entry.scope === 'access'
		? `${String(entry.method ?? '')} ${String(entry.path ?? entry.url ?? '')} ${String(entry.status ?? '')} ${entry.duration_ms ?? entry.ms ?? ''}${entry.duration_ms ?? entry.ms ? 'ms' : ''}`
		: String(entry.msg ?? entry.message ?? '');
	const err = entry.err as { message?: string } | string | undefined;
	const chip = (key: string) => {
		const v = entry[key];
		if (typeof v !== 'string' || !v) return null;
		return <button type="button" title={v} onClick={(e) => { e.stopPropagation(); onFilter(key, v); }} className="text-muted-foreground hover:text-foreground hover:underline">{key === 'scope' ? v : v.slice(0, 8)}</button>;
	};
	return (
		<tr onClick={onToggle} className={cn('cursor-pointer border-b align-top hover:bg-accent/40', open && 'bg-accent/40')}>
			<td className="w-4 py-1 pl-2"><ChevronRightIcon className={cn('size-3 text-muted-foreground transition-transform', open && 'rotate-90')} /></td>
			<td className="whitespace-nowrap px-2 py-1 text-muted-foreground">{time ? <Mono>{time.slice(11, 23)}</Mono> : null}</td>
			<td className={cn('w-12 px-2 py-1', LEVEL_TONE[level])}>{level}</td>
			<td className="whitespace-nowrap px-2 py-1">{chip('scope')}</td>
			<td className="w-full min-w-[320px] px-2 py-1">
				<span className="break-all">{msg}</span>
				{err && <span className="ml-2 break-all text-destructive">{typeof err === 'string' ? err : err.message}</span>}
			</td>
			<td className="whitespace-nowrap px-2 py-1 text-right">
				<span className="mr-2">
					{chip('request_id')}
					{typeof entry.request_id === 'string' && <Link href={`/logs/trace/${entry.request_id}`} onClick={e => e.stopPropagation()} className="ml-1 text-[11px] text-brand hover:underline" title="Trace this request">trace</Link>}
				</span>
				{chip('user_id')}
			</td>
		</tr>
	);
}

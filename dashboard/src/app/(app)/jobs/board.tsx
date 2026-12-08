'use client';

import { PauseIcon, PlayIcon, RotateCwIcon, SlidersHorizontalIcon } from 'lucide-react';
import Link from 'next/link';
import { useEffect, useState } from 'react';
import { toast } from 'sonner';
import { Mark } from '@/components/kit/kit';
import { Ago } from '@/components/kit/time';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { admin } from '@/lib/client_api';
import { cn } from '@/lib/utils';
import type { FailureGroup, JobRow, JobSetting } from './types';

const POLL_MS = 3_000;
/** Where a failed item of each job is looked at. */
const ITEM_PAGES: Record<string, string> = { animated_artwork: '/albums', analyzer: '/tracks', release_checks: '/artists' };

const TONE: Record<JobRow['state'], 'ok' | 'warn' | 'bad' | 'idle'> = { working: 'ok', waiting: 'idle', paused: 'warn', stopped: 'idle', error: 'bad', gone: 'bad', never: 'idle' };
const STATE_LABEL: Record<JobRow['state'], string> = { working: 'working', waiting: 'idle', paused: 'paused', stopped: 'stopped', error: 'error', gone: 'process gone', never: 'never ran' };

/** Polls the jobs while the tab is visible; actions refresh at once. */
export function JobsBoard({ initial_jobs, initial_failures }: { initial_jobs: JobRow[]; initial_failures: FailureGroup[] }) {
	const [jobs, set_jobs] = useState(initial_jobs);
	const [failures, set_failures] = useState(initial_failures);
	const reload = async () => {
		const [j, f] = await Promise.all([admin<{ jobs: JobRow[] }>('/jobs'), admin<{ groups: FailureGroup[] }>('/job_failures')]);
		set_jobs(j.jobs);
		set_failures(f.groups);
	};
	useEffect(() => {
		let stop = false;
		const tick = async () => {
			if (!stop && document.visibilityState === 'visible') await reload().catch(() => undefined);
			if (!stop) timer = setTimeout(() => void tick(), POLL_MS);
		};
		let timer = setTimeout(() => void tick(), POLL_MS);
		return () => { stop = true; clearTimeout(timer); };
	}, []);
	const act = async (what: string, fn: () => Promise<unknown>) => {
		try {
			await fn();
			toast.success(what);
			await reload();
		} catch (err) {
			toast.error((err as Error).message);
		}
	};

	return (
		<>
			<div className="grid items-start gap-3 lg:grid-cols-2">
				{jobs.map(j => <JobCard key={j.name} job={j} act={act} />)}
			</div>
			<h2 className="mt-8 mb-2 flex items-baseline gap-2 text-[13px] font-medium">
				Failure inbox <span className="font-normal text-muted-foreground">last 30 days, grouped by error</span>
			</h2>
			<div className="overflow-hidden rounded-lg border bg-card">
				{failures.length === 0
					? <p className="px-4 py-6 text-center text-muted-foreground">No failures.</p>
					: failures.map(f => <FailureRow key={`${f.job}:${f.error_key}`} group={f} act={act} />)}
			</div>
		</>
	);
}

/** "in 4 min" / "due now", from a server-computed number of seconds. */
function in_words(s: number) {
	if (s <= 5) return 'due now';
	return s < 90 ? `in ${s}s` : s < 5400 ? `in ${Math.round(s / 60)} min` : `in ${Math.round(s / 3600)} h`;
}

type Act = (what: string, fn: () => Promise<unknown>) => Promise<void>;

function JobCard({ job: j, act }: { job: JobRow; act: Act }) {
	const live = j.state !== 'never' && j.state !== 'gone' && j.state !== 'stopped';
	return (
		<div className={cn('rounded-lg border bg-card', j.state === 'error' || j.state === 'gone' ? 'border-destructive/50' : '')}>
			<div className="flex flex-wrap items-center gap-x-2 gap-y-1 border-b px-4 py-2.5">
				<span className="font-medium whitespace-nowrap">{j.label}</span>
				<Mark tone={TONE[j.state]}>{STATE_LABEL[j.state]}</Mark>
				{j.paused && j.state !== 'paused' && <Mark tone="warn">pause requested</Mark>}
				<div className="ml-auto flex items-center gap-1">
					{j.settings.length > 0 && <Tuning job={j} act={act} />}
					{j.runnable && (
						<Button size="xs" variant="ghost" disabled={!live || j.paused} title="Start a pass now" onClick={() => void act(`${j.label}: run requested`, () => admin(`/jobs/${j.name}/run`, { method: 'POST' }))}>
							<RotateCwIcon /><span className="max-sm:hidden">Run now</span>
						</Button>
					)}
					<Button
						size="xs"
						variant={j.paused ? 'default' : 'outline'}
						onClick={() => void act(`${j.label} ${j.paused ? 'resumed' : 'paused'}`, () => admin(`/jobs/${j.name}`, { method: 'PATCH', body: { paused: !j.paused } }))}
					>
						{j.paused ? <><PlayIcon /> Resume</> : <><PauseIcon /> Pause</>}
					</Button>
				</div>
			</div>
			<div className="px-4 py-3">
				<div className="min-h-5 truncate font-mono text-[12px]" title={j.current ?? undefined}>
					{j.current ?? <span className="text-muted-foreground">{j.state === 'waiting' && j.next_run_in_s != null ? `next pass ${in_words(j.next_run_in_s)}` : j.state === 'waiting' ? 'waiting for work' : '—'}</span>}
				</div>
				<dl className="mt-2 grid grid-cols-3 gap-x-4 gap-y-2 sm:grid-cols-5">
					<Stat label="queue" value={j.queue?.toLocaleString() ?? '—'} />
					<Stat label="done" value={j.processed.toLocaleString()} />
					<Stat label="failed" value={j.failed.toLocaleString()} bad={j.failed > 0} />
					<Stat label="per min" value={j.rate_per_min ? String(j.rate_per_min) : '—'} hint="last 15 minutes" />
					<Stat label="ETA" value={j.eta_min != null ? (j.eta_min < 90 ? `${j.eta_min} min` : `${Math.round(j.eta_min / 60)} h`) : '—'} />
				</dl>
				{j.last_error && (
					<div className="mt-3 rounded-md bg-destructive/10 px-2.5 py-1.5 text-[12px] text-destructive">
						<span className="line-clamp-2 break-all" title={j.last_error}>{j.last_error}</span>
						<span className="text-destructive/70"><Ago value={j.last_error_at} /></span>
					</div>
				)}
				<div className="mt-3 flex flex-wrap gap-x-4 gap-y-1 text-[11px] text-muted-foreground">
					{j.host && <span title="process running it">{j.host}</span>}
					{j.started_at && <span>started <Ago value={j.started_at} /></span>}
					{j.heartbeat_age_s != null && <span className={cn(j.state === 'gone' && 'text-destructive')}>seen {j.heartbeat_age_s < 60 ? `${j.heartbeat_age_s}s` : `${Math.round(j.heartbeat_age_s / 60)}m`} ago</span>}
					{j.failures_24h > 0 && <Link href={`/jobs?job=${j.name}#failures`} className="text-destructive hover:underline">{j.failures_24h} failures today</Link>}
					{j.settings.some(s => s.value != null) && <span className="text-warning">tuned</span>}
				</div>
			</div>
		</div>
	);
}

function Stat({ label, value, bad, hint }: { label: string; value: string; bad?: boolean; hint?: string }) {
	return (
		<div title={hint}>
			<dt className="text-[11px] text-muted-foreground">{label}</dt>
			<dd className={cn('font-mono text-[15px] tabular-nums', bad && 'text-destructive')}>{value}</dd>
		</div>
	);
}

function Tuning({ job: j, act }: { job: JobRow; act: Act }) {
	const [draft, set_draft] = useState<Record<string, string>>({});
	const value_of = (s: JobSetting) => draft[s.key] ?? (s.value != null ? String(s.value) : '');
	const save = () => {
		const settings = Object.fromEntries(j.settings.filter(s => s.key in draft).map(s => [s.key, draft[s.key].trim() === '' ? null : Number(draft[s.key])]));
		if (Object.keys(settings).length === 0) return;
		void act(`${j.label}: settings saved`, () => admin(`/jobs/${j.name}`, { method: 'PATCH', body: { settings } })).then(() => set_draft({}));
	};
	return (
		<Popover>
			<PopoverTrigger asChild><Button size="xs" variant="ghost" title="Tune"><SlidersHorizontalIcon /></Button></PopoverTrigger>
			<PopoverContent align="end" className="w-[300px] space-y-3">
				{j.settings.map(s => (
					<label key={s.key} className="block text-[12px]">
						<span className="text-muted-foreground">{s.label}</span>
						<Input
							type="number"
							min={s.min}
							max={s.max}
							value={value_of(s)}
							placeholder={`default ${s.default}`}
							onChange={e => set_draft({ ...draft, [s.key]: e.target.value })}
							onKeyDown={(e) => { if (e.key === 'Enter') save(); }}
							className="mt-1 h-7 font-mono"
						/>
					</label>
				))}
				<p className="text-[11px] text-muted-foreground">Empty goes back to the default. Applies from the next batch.</p>
				<Button size="sm" className="w-full" onClick={save}>Save</Button>
			</PopoverContent>
		</Popover>
	);
}

function FailureRow({ group: f, act }: { group: FailureGroup; act: Act }) {
	const body = { job: f.job, error_key: f.error_key };
	return (
		<div className="flex flex-wrap items-start gap-3 border-b px-4 py-2.5 last:border-0">
			<div className="min-w-0 flex-1">
				<div className="flex flex-wrap items-baseline gap-2">
					<Mark tone="bad">{f.job}</Mark>
					<span className="font-mono text-[12px]">{f.error_key}</span>
				</div>
				<div className="mt-0.5 line-clamp-2 font-mono text-[11px] break-all text-muted-foreground" title={f.sample_error}>{f.sample_error}</div>
				<div className="mt-1 flex flex-wrap gap-x-3 text-[11px] text-muted-foreground">
					<span>{f.n}× on {f.items} item{f.items === 1 ? '' : 's'}</span>
					<span>last <Ago value={f.last_at} /></span>
					<span>first <Ago value={f.first_at} /></span>
					{f.sample_items?.slice(0, 4).map((i) => {
						const href = ITEM_PAGES[f.job] && /^[0-9a-f-]{36}$/u.test(i) ? `${ITEM_PAGES[f.job]}/${i}` : null;
						return href ? <Link key={i} href={href} className="font-mono hover:underline">{i.slice(0, 8)}</Link> : <span key={i} className="font-mono">{i.slice(0, 24)}</span>;
					})}
				</div>
			</div>
			<div className="flex gap-1">
				{f.retryable && <Button size="xs" variant="secondary" onClick={() => void act('Queued again', () => admin('/job_failures/retry', { method: 'POST', body }))}>Retry</Button>}
				<Button size="xs" variant="ghost" onClick={() => void act('Dismissed', () => admin('/job_failures/dismiss', { method: 'POST', body }))}>Dismiss</Button>
			</div>
		</div>
	);
}

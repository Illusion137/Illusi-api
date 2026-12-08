'use client';

import Link from 'next/link';
import type { ReactNode } from 'react';
import { KV, Mark, Meter, Mono, PageHeader, Panel } from '@/components/kit/kit';
import type { Tone } from '@/components/kit/kit';
import { Ago } from '@/components/kit/time';
import { useLive } from '@/components/live/live_provider';
import { bytes, duration, sum } from '@/lib/format';
import type { SystemStatus } from '@/lib/types';

export function StatusView() {
	const { status: s } = useLive();
	if (!s) return <><PageHeader title="Status" /><p className="text-muted-foreground">The API is unreachable.</p></>;
	const checks = health_checks(s);
	const failing = checks.filter(c => c.tone !== 'ok');
	return (
		<>
			<PageHeader
				title={failing.length === 0 ? 'All systems normal' : `${failing.length} ${failing.length === 1 ? 'thing needs' : 'things need'} attention`}
				meta={<>v{s.process.version} · {s.process.environment} · updated <Ago value={s.time} /></>}
			/>
			<div className="mb-6 flex flex-wrap gap-x-6 gap-y-2 rounded-lg border bg-card px-4 py-3">
				{checks.map(c => <Mark key={c.label} tone={c.tone}><span className="text-foreground">{c.label}</span> <span>{c.detail}</span></Mark>)}
			</div>
			<div className="grid items-start gap-4 lg:grid-cols-2 2xl:grid-cols-3">
				<DiskPanel s={s} />
				<BackupsPanel s={s} />
				<QueuesPanel s={s} />
				<Panel title="Database" aside={<Mark tone={s.database.ok ? 'ok' : 'bad'}>{s.database.ok ? `${s.database.latency_ms} ms` : 'down'}</Mark>}>
					<KV rows={[
						['Size', `${s.database.size_gb} GB`],
						['Pool', `${s.database.pool.total} open · ${s.database.pool.idle} idle · ${s.database.pool.waiting} waiting`],
						!!s.database.error && ['Error', <span key="e" className="text-destructive">{s.database.error}</span>]
					]} />
				</Panel>
				<Panel title="API process" aside={<Mark tone={s.process.draining ? 'warn' : 'ok'}>{s.process.draining ? 'draining' : 'serving'}</Mark>}>
					<KV rows={[
						['Host', <Mono key="h">{s.process.host}</Mono>],
						['Uptime', duration(s.process.uptime_s)],
						['Memory', `${s.process.memory_mb.rss} MB RSS · ${s.process.memory_mb.heap_used} MB heap`],
						['Node', s.process.node],
						['Background jobs', s.process.background_services ? 'on' : 'off']
					]} />
					<p className="mt-3 text-[12px] text-muted-foreground">The replica that answered; the database figures cover every process.</p>
				</Panel>
				<Panel title="Analyzer" aside={<Mark tone={s.analyzer.ok ? 'ok' : 'bad'}>{s.analyzer.ok ? `${s.analyzer.latency_ms} ms` : 'unreachable'}</Mark>}>
					<KV rows={[['URL', <Mono key="u">{s.analyzer.url}</Mono>]]} />
				</Panel>
				<Panel title="Leader roles" flush>
					<table className="w-full">
						<tbody>
							{s.leaders.map(l => (
								<tr key={l.role} className="border-b last:border-0">
									<td className="px-4 py-2">{l.role.replaceAll('_', ' ')}</td>
									<td className="px-4 py-2">{l.held ? <Mono>{l.client_addr ?? 'local'}</Mono> : <Mark tone={l.role === 'background_services' && !s.process.background_services ? 'idle' : 'bad'}>nobody</Mark>}</td>
									<td className="px-4 py-2 text-right text-muted-foreground">{l.held && <Ago value={l.since} />}</td>
								</tr>
							))}
						</tbody>
					</table>
				</Panel>
				<Panel title="Log activity today" aside={<Link href="/logs" className="text-[12px] text-muted-foreground hover:text-foreground">Logs →</Link>} flush>
					{s.logs.length === 0
						? <p className="px-4 py-3 text-muted-foreground">No log files yet today.</p>
						: (
								<table className="w-full">
									<tbody>
										{s.logs.map((l) => {
											const stale = new Date(s.time).getTime() - new Date(l.last_write).getTime() > 30 * 60_000;
											return (
												<tr key={l.service} className="border-b last:border-0">
													<td className="px-4 py-2"><Link href={`/logs?service=${l.service}`} className="hover:underline">{l.service}</Link></td>
													<td className="px-4 py-2">{stale ? <Mark tone="warn"><Ago value={l.last_write} /></Mark> : <Ago value={l.last_write} className="text-muted-foreground" />}</td>
													<td className="px-4 py-2 text-right font-mono text-[12px] text-muted-foreground">{bytes(l.size)}</td>
												</tr>
											);
										})}
									</tbody>
								</table>
							)}
				</Panel>
				<Panel title="Connections by process" className="lg:col-span-2 2xl:col-span-3" flush>
					<div className="overflow-x-auto">
						<table className="w-full">
							<thead className="text-left text-[12px] text-muted-foreground">
								<tr className="border-b"><Th>Application</Th><Th>Address</Th><Th right>Connections</Th><Th right>Active</Th><Th right>Oldest</Th></tr>
							</thead>
							<tbody>
								{s.database.connections.map(c => (
									<tr key={`${c.application_name}${c.client_addr}`} className="border-b last:border-0">
										<td className="px-4 py-2"><Mono>{c.application_name}</Mono></td>
										<td className="px-4 py-2"><Mono className="text-muted-foreground">{c.client_addr ?? 'local'}</Mono></td>
										<td className="px-4 py-2 text-right tabular-nums">{c.connections}</td>
										<td className="px-4 py-2 text-right tabular-nums">{c.active}</td>
										<td className="px-4 py-2 text-right text-muted-foreground"><Ago value={c.since} /></td>
									</tr>
								))}
							</tbody>
						</table>
					</div>
				</Panel>
			</div>
		</>
	);
}

function Th({ children, right }: { children: ReactNode; right?: boolean }) {
	return <th className={`px-4 py-2 font-normal ${right ? 'text-right' : ''}`}>{children}</th>;
}

function health_checks(s: SystemStatus): { label: string; tone: Tone; detail: string }[] {
	const d = s.disk;
	const leaderless = s.leaders.filter(l => !l.held && !(l.role === 'background_services' && !s.process.background_services));
	return [
		{ label: 'API', tone: s.process.draining ? 'warn' : 'ok', detail: s.process.draining ? 'draining' : 'serving' },
		{ label: 'Database', tone: s.database.ok ? 'ok' : 'bad', detail: s.database.ok ? `${s.database.latency_ms} ms` : 'down' },
		{ label: 'Analyzer', tone: s.analyzer.ok ? 'ok' : 'bad', detail: s.analyzer.ok ? 'reachable' : 'unreachable' },
		{ label: 'Disk', tone: d.error || d.uploads_refused ? 'bad' : d.ok ? 'ok' : 'warn', detail: d.error ? 'unknown' : `${d.free_gb} GB free` },
		{ label: 'Backups', tone: s.backups.ok ? 'ok' : 'bad', detail: s.backups.ok ? 'current' : s.backups.last_run?.ok === false ? 'failing' : 'stale' },
		{ label: 'Leaders', tone: leaderless.length ? 'bad' : 'ok', detail: leaderless.length ? `${leaderless.length} unheld` : 'held' }
	];
}

function DiskPanel({ s }: { s: SystemStatus }) {
	const d = s.disk;
	const used = d.total_gb && d.free_gb != null ? (d.total_gb - d.free_gb) / d.total_gb : 0;
	const tone: Tone = d.error || d.uploads_refused ? 'bad' : d.ok ? 'ok' : 'warn';
	return (
		<Panel title="Disk" aside={<Mark tone={tone}>{d.error ? 'unknown' : d.uploads_refused ? 'uploads refused' : d.ok ? 'ok' : 'low'}</Mark>}>
			{d.error
				? <p className="text-destructive">{d.error}</p>
				: (
						<>
							<div className="mb-1 flex items-baseline justify-between">
								<span className="text-[20px] font-medium tabular-nums">{d.free_gb} <span className="text-[13px] font-normal text-muted-foreground">GB free of {d.total_gb}</span></span>
								<span className="font-mono text-[12px] text-muted-foreground">{Math.round(used * 100)}%</span>
							</div>
							<Meter value={used} tone={tone} />
							<div className="mt-3"><KV rows={[['Alert below', `${d.warn_below_gb} GB`], ['Uploads refused below', `${d.uploads_refused_below_gb} GB`], ['Path', <Mono key="p">{d.path}</Mono>]]} /></div>
						</>
					)}
		</Panel>
	);
}

function BackupsPanel({ s }: { s: SystemStatus }) {
	const b = s.backups;
	const last = b.last_run;
	return (
		<Panel title="Database backups" aside={<Link href="/backups" className="text-[12px] text-muted-foreground hover:text-foreground">All backups →</Link>}>
			<KV rows={[
				['Newest dump', b.newest ? <span key="n"><Ago value={b.newest.taken_at} /> <span className="text-muted-foreground">· {bytes(b.newest.size)}</span></span> : <span key="n" className="text-destructive">none</span>],
				['Last run', last ? <span key="l" className="inline-flex gap-2"><Mark tone={last.ok ? 'ok' : 'bad'}>{last.ok ? 'ok' : `exit ${last.exit_code}`}</Mark><Ago value={last.finished_at} className="text-muted-foreground" /></span> : 'not recorded'],
				!!last && !last.ok && ['Error', <Mono key="e" className="text-destructive">{last.message}</Mono>]
			]} />
			<p className="mt-3 text-[12px] text-muted-foreground">Daily at 02:30. Stale after {b.stale_after_hours} h.</p>
		</Panel>
	);
}

function QueuesPanel({ s }: { s: SystemStatus }) {
	const q = s.queues;
	const review = sum(Object.values(q.review));
	return (
		<Panel title="Work queues">
			<KV rows={[
				['Open review items', <Link key="r" href="/review" className="tabular-nums hover:underline">{review.toLocaleString()}</Link>],
				...Object.entries(q.review).map(([kind, n]) => [<span key={kind} className="pl-3">{kind.toLowerCase().replaceAll('_', ' ')}</span>, <span key="n" className="tabular-nums text-muted-foreground">{n}</span>] as [ReactNode, ReactNode]),
				['Service id conflicts', `${q.service_id_conflicts.open ?? 0} open · ${q.service_id_conflicts.deferred ?? 0} deferred`],
				['Backpacked tracks', <Link key="b" href="/backpack" className="tabular-nums hover:underline">{q.backpacked_tracks.toLocaleString()}</Link>],
				['Exports', `${q.exports.PENDING ?? 0} pending · ${q.exports.RUNNING ?? 0} running · ${q.exports.FAILED ?? 0} failed`],
				['Animated covers', `${(q.animated_artwork.found ?? 0).toLocaleString()} found · ${(q.animated_artwork.none ?? 0).toLocaleString()} none · ${q.animated_artwork.failed ?? 0} failed`],
				['Users', <Link key="u" href="/users" className="tabular-nums hover:underline">{q.users.total} ({q.users.unverified} unverified)</Link>]
			]} />
		</Panel>
	);
}

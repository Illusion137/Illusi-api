import type { Metadata } from 'next';
import Link from 'next/link';
import { DailyStack } from '@/components/charts/daily_stack';
import { Empty, Mark, Mono, PageHeader, Panel, StatTile } from '@/components/kit/kit';
import { UrlFields } from '@/components/kit/url_controls';
import { api } from '@/lib/server/api';
import { cn } from '@/lib/utils';

export const metadata: Metadata = { title: 'Analytics' };

const TABS = { usage: 'Usage', catalog: 'Catalog', top: 'Top charts', clients: 'Clients' } as const;
type Tab = keyof typeof TABS;

interface Usage {
	series: { day: string; active: number; plays: number; signups: number; sign_ins: number }[];
	now: { dau: number; wau: number; mau: number; users: number };
	retention: { cohort: string; size: number; weeks: number[] }[];
}
interface Catalog { series: { day: string; tracks: number; imported: number; albums: number; artists: number }[]; totals: { tracks: number; imported: number; albums: number; artists: number } }
interface ChartRow { id: string; title: string; artists?: string | null; plays: number; in_libraries?: number; tracks?: number }
interface Top { period: string; tracks: ChartRow[]; albums: ChartRow[]; artists: ChartRow[]; trending: { id: string; title: string; artists: string | null; this_week: number; last_week: number }[] }
interface Clients {
	day: string;
	clients: { client: string; requests: number; users: number; errors: number; client_errors: number; p50: number | null; p95: number | null; uploads: number; upload_failures: number; syncs: number; sync_failures: number; slow: { route: string; n: number; p50: number | null; p95: number | null }[] }[];
}

const DAYS = [30, 90, 180, 365];

export default async function AnalyticsPage({ searchParams }: PageProps<'/analytics'>) {
	const sp = await searchParams;
	const tab = (typeof sp.tab === 'string' && sp.tab in TABS ? sp.tab : 'usage') as Tab;
	const days = DAYS.includes(Number(sp.days)) ? Number(sp.days) : 90;
	const href = (params: Record<string, string | number>) => `/analytics?${new URLSearchParams({ tab, days: String(days), ...Object.fromEntries(Object.entries(params).map(([k, v]) => [k, String(v)])) })}`;
	return (
		<>
			<PageHeader title="Analytics" meta="refreshed every 5 minutes" />
			<div className="mb-4 flex flex-wrap items-center gap-1 border-b">
				{(Object.keys(TABS) as Tab[]).map(t => (
					<Link key={t} href={`/analytics?tab=${t}&days=${days}`} className={cn('-mb-px border-b-2 px-3 py-2 text-[13px]', t === tab ? 'border-brand text-foreground' : 'border-transparent text-muted-foreground hover:text-foreground')}>{TABS[t]}</Link>
				))}
				{(tab === 'usage' || tab === 'catalog') && (
					<div className="ml-auto flex gap-1 pb-1">
						{DAYS.map(d => <Link key={d} href={href({ days: d })} className={cn('rounded px-2 py-0.5 text-[12px]', d === days ? 'bg-accent text-foreground' : 'text-muted-foreground hover:text-foreground')}>{d} days</Link>)}
					</div>
				)}
			</div>
			{tab === 'usage' && <UsageTab days={days} />}
			{tab === 'catalog' && <CatalogTab days={days} />}
			{tab === 'top' && <TopTab period={typeof sp.period === 'string' && ['7d', '30d', 'all'].includes(sp.period) ? sp.period : '7d'} />}
			{tab === 'clients' && <ClientsTab day={typeof sp.day === 'string' && /^\d{4}-\d{2}-\d{2}$/u.test(sp.day) ? sp.day : new Date().toISOString().slice(0, 10)} />}
		</>
	);
}

async function UsageTab({ days }: { days: number }) {
	const u = await api<Usage>('/admin/analytics/usage', { query: { days } });
	const sum = (k: 'plays' | 'signups' | 'sign_ins') => u.series.reduce((a, d) => a + d[k], 0);
	return (
		<>
			<div className="mb-4 grid gap-2 sm:grid-cols-3 xl:grid-cols-5">
				<StatTile label="Active today" value={u.now.dau.toLocaleString()} sub="played or synced in 24 h" />
				<StatTile label="Active this week" value={u.now.wau.toLocaleString()} sub="7 days" />
				<StatTile label="Active this month" value={u.now.mau.toLocaleString()} sub={`of ${u.now.users.toLocaleString()} accounts`} />
				<StatTile label="Stickiness" value={u.now.mau ? `${Math.round((u.now.dau / u.now.mau) * 100)}%` : '—'} sub="daily ÷ monthly active" />
				<StatTile label={`Signups (${days} days)`} value={sum('signups').toLocaleString()} sub={`${sum('sign_ins').toLocaleString()} sign-ins`} />
			</div>
			<div className="mb-4 grid items-start gap-4 xl:grid-cols-2">
				<Panel title="Active users per day"><DailyStack days={u.series} series={[{ key: 'active', label: 'Active users', color: 'var(--chart-1)' }]} unit="count" height={140} /></Panel>
				<Panel title={`Plays per day (${sum('plays').toLocaleString()} in ${days} days)`}><DailyStack days={u.series} series={[{ key: 'plays', label: 'Plays', color: 'var(--chart-5)' }]} unit="count" height={140} /></Panel>
				<Panel title="Signups and sign-ins per day"><DailyStack days={u.series} series={[{ key: 'signups', label: 'Signups', color: 'var(--chart-3)' }, { key: 'sign_ins', label: 'Sign-ins (new devices)', color: 'var(--chart-4)' }]} unit="count" height={140} /></Panel>
				<Panel title="Retention by signup week" flush>
					{u.retention.length === 0
						? <Empty>No signups in the last 8 weeks.</Empty>
						: (
								<div className="overflow-x-auto">
									<table className="w-full text-[12px]">
										<thead className="text-muted-foreground">
											<tr className="border-b">
												<th className="px-4 py-2 text-left font-normal">Week of</th>
												<th className="px-2 py-2 text-right font-normal">Signups</th>
												{Array.from({ length: 8 }, (_, i) => <th key={i} className="px-1 py-2 text-center font-normal">W{i}</th>)}
											</tr>
										</thead>
										<tbody>
											{u.retention.map((c) => {
												const elapsed = Math.floor((Date.parse(u.series.at(-1)!.day) - Date.parse(c.cohort)) / (7 * 86_400_000));
												return (
													<tr key={c.cohort} className="border-b last:border-0">
														<td className="px-4 py-1.5 tabular-nums">{c.cohort}</td>
														<td className="px-2 py-1.5 text-right tabular-nums">{c.size}</td>
														{c.weeks.map((n, i) => {
															const pct = c.size ? n / c.size : 0;
															return (
																<td key={i} className="px-1 py-1">
																	{i <= elapsed
																		? <div className="rounded-[3px] py-1 text-center tabular-nums" style={{ background: `color-mix(in oklab, var(--chart-1) ${Math.round(pct * 85)}%, transparent)` }} title={`${n} of ${c.size} active in week ${i}`}>{Math.round(pct * 100)}%</div>
																		: null}
																</td>
															);
														})}
													</tr>
												);
											})}
										</tbody>
									</table>
								</div>
							)}
				</Panel>
			</div>
			<p className="text-[12px] text-muted-foreground">Active means the account played something or synced that day. Days are UTC.</p>
		</>
	);
}

async function CatalogTab({ days }: { days: number }) {
	const c = await api<Catalog>('/admin/analytics/catalog', { query: { days } });
	const added = (k: keyof Catalog['totals']) => c.series.reduce((a, d) => a + d[k], 0);
	return (
		<>
			<div className="mb-4 grid gap-2 sm:grid-cols-2 xl:grid-cols-4">
				<StatTile label="Catalog tracks" value={c.totals.tracks.toLocaleString()} sub={`+${added('tracks').toLocaleString()} in ${days} days`} />
				<StatTile label="Imported tracks" value={c.totals.imported.toLocaleString()} sub={`+${added('imported').toLocaleString()} in ${days} days`} />
				<StatTile label="Albums" value={c.totals.albums.toLocaleString()} sub={`+${added('albums').toLocaleString()} in ${days} days`} />
				<StatTile label="Artists" value={c.totals.artists.toLocaleString()} sub={`+${added('artists').toLocaleString()} in ${days} days`} />
			</div>
			<Panel title="Added per day" className="mb-4">
				<DailyStack
					days={c.series}
					series={[
						{ key: 'tracks', label: 'Catalog tracks', color: 'var(--chart-1)' },
						{ key: 'imported', label: 'Imported tracks', color: 'var(--chart-2)' },
						{ key: 'albums', label: 'Albums', color: 'var(--chart-3)' },
						{ key: 'artists', label: 'Artists', color: 'var(--chart-4)' }
					]}
					unit="count"
					height={180}
				/>
			</Panel>
			<p className="text-[12px] text-muted-foreground">What’s still missing (media, lyrics, analysis, artwork) is on the <Link href="/coverage" className="text-brand hover:underline">Coverage</Link> page.</p>
		</>
	);
}

async function TopTab({ period }: { period: string }) {
	const t = await api<Top>('/admin/analytics/top', { query: { period, limit: 25 } });
	const PERIODS: [string, string][] = [['7d', '7 days'], ['30d', '30 days'], ['all', 'All time']];
	return (
		<>
			<div className="mb-4 flex gap-1">
				{PERIODS.map(([p, label]) => <Link key={p} href={`/analytics?tab=top&period=${p}`} className={cn('rounded px-2 py-0.5 text-[12px]', p === period ? 'bg-accent text-foreground' : 'text-muted-foreground hover:text-foreground')}>{label}</Link>)}
			</div>
			<div className="grid items-start gap-4 xl:grid-cols-2">
				<Chart title="Tracks" rows={t.tracks} href={r => `/tracks/${r.id}`} extra={r => (r.in_libraries ? `in ${r.in_libraries} librar${r.in_libraries === 1 ? 'y' : 'ies'}` : '')} />
				<Panel title="Trending this week" flush>
					{t.trending.length === 0
						? <Empty>Nothing gained plays over last week (at least 5 this week).</Empty>
						: (
								<table className="w-full text-[13px]">
									<tbody>
										{t.trending.map((r, i) => (
											<tr key={r.id} className="border-b last:border-0 hover:bg-accent/40">
												<td className="w-8 px-4 py-1.5 text-right text-[12px] text-muted-foreground tabular-nums">{i + 1}</td>
												<td className="px-2 py-1.5"><Link href={`/tracks/${r.id}`} className="hover:underline">{r.title}</Link><div className="truncate text-[12px] text-muted-foreground">{r.artists}</div></td>
												<td className="px-4 py-1.5 text-right whitespace-nowrap tabular-nums">{r.this_week} <span className="text-[11px] text-success">+{r.this_week - r.last_week}</span></td>
											</tr>
										))}
									</tbody>
								</table>
							)}
				</Panel>
				<Chart title="Albums" rows={t.albums} href={r => `/albums/${r.id}`} />
				<Chart title="Artists" rows={t.artists} href={r => `/artists/${r.id}`} extra={r => (r.tracks ? `${r.tracks} track${r.tracks === 1 ? '' : 's'}` : '')} />
			</div>
		</>
	);
}

function Chart({ title, rows, href, extra }: { title: string; rows: ChartRow[]; href: (r: ChartRow) => string; extra?: (r: ChartRow) => string }) {
	const max = Math.max(1, ...rows.map(r => r.plays));
	return (
		<Panel title={title} flush>
			{rows.length === 0
				? <Empty>No plays in this period.</Empty>
				: (
						<table className="w-full text-[13px]">
							<tbody>
								{rows.map((r, i) => (
									<tr key={r.id} className="border-b last:border-0 hover:bg-accent/40">
										<td className="w-8 px-4 py-1.5 text-right text-[12px] text-muted-foreground tabular-nums">{i + 1}</td>
										<td className="px-2 py-1.5">
											<Link href={href(r)} className="hover:underline">{r.title}</Link>
											<div className="truncate text-[12px] text-muted-foreground">{[r.artists, extra?.(r)].filter(Boolean).join(' · ')}</div>
										</td>
										<td className="w-[30%] px-4 py-1.5">
											<div className="flex items-center gap-2">
												<div className="h-1.5 flex-1 overflow-hidden rounded-full bg-muted"><div className="h-full rounded-full bg-brand" style={{ width: `${(r.plays / max) * 100}%` }} /></div>
												<span className="w-12 text-right tabular-nums">{r.plays.toLocaleString()}</span>
											</div>
										</td>
									</tr>
								))}
							</tbody>
						</table>
					)}
		</Panel>
	);
}

async function ClientsTab({ day }: { day: string }) {
	const c = await api<Clients>('/admin/analytics/clients', { query: { day } });
	const identified = c.clients.some(x => x.client !== 'unknown');
	return (
		<>
			<div className="mb-4 flex flex-wrap items-center gap-2"><UrlFields fields={[{ name: 'day', placeholder: 'YYYY-MM-DD', width: 'w-[140px]', mono: true }]} /><span className="text-[12px] text-muted-foreground">API access logs for {day} (UTC), app traffic only</span></div>
			{!identified && c.clients.length > 0 && (
				<p className="mb-4 rounded-lg border bg-card px-4 py-2 text-[13px] text-muted-foreground">
					No request on this day said which app sent it. The API logs the <Mono>x-illusi-client</Mono> header (e.g. <Mono>ios/1.4.2</Mono>) or the User-Agent’s first word; have the app send the header to split this by version.
				</p>
			)}
			{c.clients.length === 0
				? <Panel><Empty>No app requests logged on {day}.</Empty></Panel>
				: (
						<div className="space-y-4">
							{c.clients.map(x => (
								<Panel key={x.client} title={<Mono>{x.client}</Mono>} aside={<span className="text-[12px] text-muted-foreground">{x.users.toLocaleString()} user{x.users === 1 ? '' : 's'}</span>} flush>
									<div className="grid gap-x-6 gap-y-2 px-4 py-3 text-[13px] sm:grid-cols-3 xl:grid-cols-6">
										<Metric label="Requests" value={x.requests.toLocaleString()} />
										<Metric label="Server errors" value={x.errors ? <Mark tone="bad">{x.errors} · {pct(x.errors, x.requests)}</Mark> : '0'} />
										<Metric label="Client errors" value={x.client_errors ? <Mark tone="warn">{x.client_errors} · {pct(x.client_errors, x.requests)}</Mark> : '0'} />
										<Metric label="Latency p50 / p95" value={`${x.p50 ?? '—'} / ${x.p95 ?? '—'} ms`} />
										<Metric label="Upload failures" value={x.uploads ? (x.upload_failures ? <Mark tone="bad">{x.upload_failures} of {x.uploads}</Mark> : `0 of ${x.uploads}`) : '—'} />
										<Metric label="Sync failures" value={x.syncs ? (x.sync_failures ? <Mark tone="bad">{x.sync_failures} of {x.syncs}</Mark> : `0 of ${x.syncs}`) : '—'} />
									</div>
									{x.slow.length > 0 && (
										<table className="w-full border-t text-[12px]">
											<tbody>
												{x.slow.map(s => (
													<tr key={s.route} className="border-b last:border-0">
														<td className="px-4 py-1 font-mono">{s.route}</td>
														<td className="px-2 py-1 text-right text-muted-foreground tabular-nums">{s.n} calls</td>
														<td className="px-4 py-1 text-right tabular-nums">p50 {s.p50} ms · p95 {s.p95} ms</td>
													</tr>
												))}
											</tbody>
										</table>
									)}
								</Panel>
							))}
						</div>
					)}
		</>
	);
}

const pct = (n: number, of: number) => `${((n / Math.max(1, of)) * 100).toFixed(1)}%`;

function Metric({ label, value }: { label: string; value: React.ReactNode }) {
	return <div><div className="text-[12px] text-muted-foreground">{label}</div><div className="tabular-nums">{value}</div></div>;
}

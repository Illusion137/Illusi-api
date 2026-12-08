import type { Metadata } from 'next';
import Link from 'next/link';
import { MinuteSeries } from '@/components/charts/minute_series';
import { Mark, Mono, PageHeader, Panel } from '@/components/kit/kit';
import { Ago } from '@/components/kit/time';
import { UrlSelect } from '@/components/kit/url_controls';
import { api } from '@/lib/server/api';
import { cron_monitors, recent_issues, sentry_configured } from '@/lib/server/sentry';
import { cn } from '@/lib/utils';

export const metadata: Metadata = { title: 'Metrics' };

interface Route { method: string; route: string; n: number; errors: number; client_errors: number; error_rate: number; p50: number | null; p95: number | null; p99: number | null; max: number | null }
interface Metrics {
	service: string; day: string; total: number; errors: number; statuses: Record<string, number>;
	latency: { p50: number | null; p95: number | null; p99: number | null };
	per_minute: { minute: string; n: number; errors: number }[]; routes: Route[];
}
interface LogFile { service: string; day: string }

const SORTS: [string, string][] = [['n', 'Most requests'], ['p95', 'Slowest (p95)'], ['errors', 'Most 5xx']];

export default async function MetricsPage({ searchParams }: PageProps<'/metrics'>) {
	const sp = await searchParams;
	const { files } = await api<{ files: LogFile[] }>('/admin/logs/files').catch(() => ({ files: [] as LogFile[] }));
	const days = [...new Set(files.filter(f => f.service === 'api').map(f => f.day))];
	const day = typeof sp.day === 'string' && days.includes(sp.day) ? sp.day : days[0];
	const sort = SORTS.some(([k]) => k === sp.sort) ? String(sp.sort) : 'n';
	const [m, issues, monitors] = await Promise.all([
		day ? api<Metrics>('/admin/metrics', { query: { day, service: 'api' } }) : null,
		recent_issues().catch((err: unknown) => (err as Error).message),
		cron_monitors().catch((err: unknown) => (err as Error).message)
	]);
	const routes = m ? [...m.routes].sort((a, b) => sort === 'p95' ? (b.p95 ?? -1) - (a.p95 ?? -1) : sort === 'errors' ? b.errors - a.errors : b.n - a.n).slice(0, 40) : [];
	const error_rate = m && m.total ? m.errors / m.total : 0;
	return (
		<>
			<PageHeader title="Metrics" meta="from the API's access log" />
			<div className="mb-4 flex flex-wrap items-center gap-2">
				<UrlSelect name="day" options={days.slice(0, 30).map(d => [d, d])} />
				<UrlSelect name="sort" options={SORTS} />
			</div>
			{!m
				? <p className="text-muted-foreground">No access logs.</p>
				: (
						<>
							<div className="mb-4 grid grid-cols-2 gap-2 sm:grid-cols-3 xl:grid-cols-6">
								<Tile label="Requests" value={m.total.toLocaleString()} />
								<Tile label="5xx" value={`${(error_rate * 100).toFixed(2)}%`} sub={`${m.errors} error${m.errors === 1 ? "" : "s"}`} bad={error_rate > 0.01} />
								<Tile label="4xx" value={(m.statuses['4xx'] ?? 0).toLocaleString()} />
								<Tile label="p50" value={ms(m.latency.p50)} />
								<Tile label="p95" value={ms(m.latency.p95)} />
								<Tile label="p99" value={ms(m.latency.p99)} />
							</div>
							<div className="grid gap-4">
								<Panel title="Requests per minute">
									<MinuteSeries points={m.per_minute.map(p => ({ minute: p.minute, value: p.n }))} color="var(--brand)" unit="requests" />
								</Panel>
								{m.errors > 0 && (
									<Panel title="5xx responses per minute">
										<MinuteSeries points={m.per_minute.map(p => ({ minute: p.minute, value: p.errors }))} color="var(--destructive)" unit="errors" height={110} />
									</Panel>
								)}
								<Panel title="Routes" flush>
									<div className="overflow-x-auto">
										<table className="w-full text-[13px]">
											<thead className="text-left text-[12px] text-muted-foreground">
												<tr className="border-b">
													<th className="px-4 py-2 font-normal">Route</th>
													{['Requests', '5xx', '4xx', 'p50', 'p95', 'p99', 'max'].map(h => <th key={h} className="px-2 py-2 text-right font-normal">{h}</th>)}
													<th className="px-4 py-2" />
												</tr>
											</thead>
											<tbody>
												{routes.map(r => (
													<tr key={`${r.method} ${r.route}`} className="border-b last:border-0 hover:bg-accent/40">
														<td className="px-4 py-1.5"><Mono className="mr-2 text-muted-foreground">{r.method}</Mono><Mono>{r.route}</Mono></td>
														<td className="px-2 py-1.5 text-right tabular-nums">{r.n.toLocaleString()}</td>
														<td className={cn('px-2 py-1.5 text-right tabular-nums', r.errors > 0 && 'text-destructive')}>{r.errors || '—'}</td>
														<td className="px-2 py-1.5 text-right tabular-nums text-muted-foreground">{r.client_errors || '—'}</td>
														<td className="px-2 py-1.5 text-right font-mono tabular-nums">{ms(r.p50)}</td>
														<td className={cn('px-2 py-1.5 text-right font-mono tabular-nums', (r.p95 ?? 0) > 1000 && 'text-warning')}>{ms(r.p95)}</td>
														<td className="px-2 py-1.5 text-right font-mono tabular-nums">{ms(r.p99)}</td>
														<td className="px-2 py-1.5 text-right font-mono tabular-nums text-muted-foreground">{ms(r.max)}</td>
														<td className="px-4 py-1.5 text-right"><Link href={`/logs?${new URLSearchParams({ service: 'api', day: m.day, q: `"route":"${r.route}"` })}`} className="text-[12px] text-muted-foreground hover:underline">logs</Link></td>
													</tr>
												))}
											</tbody>
										</table>
									</div>
								</Panel>
							</div>
						</>
					)}
			<div className="mt-4 grid items-start gap-4 xl:grid-cols-2">
				<Panel title="Sentry issues (24 h, unresolved)">
					{!sentry_configured()
						? <p className="text-muted-foreground">Not configured: set SENTRY_AUTH_TOKEN (read-only), SENTRY_ORG and SENTRY_PROJECT on the dashboard.</p>
						: typeof issues === 'string'
							? <p className="text-destructive">{issues}</p>
							: !issues?.length
								? <p className="text-muted-foreground">No unresolved issues today.</p>
								: issues.map(i => (
										<a key={i.id} href={i.permalink} target="_blank" rel="noopener noreferrer" className="flex items-baseline gap-2 border-b py-1.5 last:border-0 hover:bg-accent/40">
											<Mark tone={i.level === 'error' || i.level === 'fatal' ? 'bad' : 'warn'}>{i.shortId}</Mark>
											<span className="min-w-0 flex-1 truncate">{i.title}</span>
											<span className="text-[12px] whitespace-nowrap text-muted-foreground">{i.count}× · <Ago value={i.lastSeen} /></span>
										</a>
									))}
				</Panel>
				<Panel title="Cron monitors">
					{!sentry_configured()
						? <p className="text-muted-foreground">Not configured.</p>
						: typeof monitors === 'string'
							? <p className="text-destructive">{monitors}</p>
							: !monitors?.length
								? <p className="text-muted-foreground">No monitors.</p>
								: monitors.flatMap(mo => mo.environments.map(e => (
										<div key={`${mo.slug}:${e.name}`} className="flex items-baseline gap-2 border-b py-1.5 last:border-0">
											<Mark tone={e.status === 'ok' ? 'ok' : e.status === 'active' ? 'idle' : 'bad'}>{e.status}</Mark>
											<span className="flex-1">{mo.name} <span className="text-muted-foreground">{e.name}</span></span>
											<span className="text-[12px] text-muted-foreground">last <Ago value={e.lastCheckIn} /></span>
										</div>
									)))}
				</Panel>
			</div>
		</>
	);
}

function ms(v: number | null) {
	return v == null ? '—' : v >= 1000 ? `${(v / 1000).toFixed(1)} s` : `${v} ms`;
}

function Tile({ label, value, sub, bad }: { label: string; value: string; sub?: string; bad?: boolean }) {
	return (
		<div className="rounded-lg border bg-card px-3 py-2.5">
			<div className="text-[12px] text-muted-foreground">{label}</div>
			<div className={cn('font-mono text-[20px] tabular-nums', bad && 'text-destructive')}>{value}</div>
			{sub && <div className="text-[11px] text-muted-foreground">{sub}</div>}
		</div>
	);
}

import type { Metadata } from 'next';
import Link from 'next/link';
import { Empty, KV, Mark, Meter, Mono, PageHeader, Panel, StatTile } from '@/components/kit/kit';
import { ago, bytes } from '@/lib/format';
import { api } from '@/lib/server/api';
import { cn } from '@/lib/utils';
import { ActivityPanel, ResetStatements, VacuumButton } from './actions';
import type { Overview, Session, Statement } from './types';

export const metadata: Metadata = { title: 'Database' };

const ORDERS = { total: 'Total time', mean: 'Mean time', calls: 'Calls' } as const;
/** Autovacuum freezes long before 2^31; past this something is holding it back. */
const XID_WARN = 500_000_000;

export default async function DatabasePage({ searchParams }: PageProps<'/database'>) {
	const sp = await searchParams;
	const order = (typeof sp.order === 'string' && sp.order in ORDERS ? sp.order : 'total') as keyof typeof ORDERS;
	const [o, statements, activity] = await Promise.all([
		api<Overview>('/admin/database'),
		api<{ available: boolean; statements: Statement[] }>('/admin/database/statements', { query: { order } }),
		api<{ sessions: Session[] }>('/admin/database/activity')
	]);
	const total_conns = o.connections.reduce((a, c) => a + c.n, 0);
	const dead_ratio = (t: Overview['tables'][number]) => (t.live || t.dead ? (t.dead ?? 0) / Math.max(1, (t.live ?? 0) + (t.dead ?? 0)) : 0);

	return (
		<>
			<PageHeader title="Database" meta={o.version.split(' on ')[0]} />
			<div className="mb-4 grid gap-2 sm:grid-cols-2 xl:grid-cols-5">
				<StatTile label="Size" value={bytes(o.size)} sub={`${o.tables.length} tables`} />
				<StatTile label="Cache hit rate" value={o.cache_hit == null ? '—' : `${o.cache_hit}%`} sub={o.stats_reset ? `since ${ago(o.stats_reset)}` : 'since start'}>
					{o.cache_hit != null && <Meter value={o.cache_hit / 100} tone={o.cache_hit > 99 ? 'ok' : o.cache_hit > 95 ? 'warn' : 'bad'} />}
				</StatTile>
				<StatTile label="Connections" value={`${total_conns} / ${o.max_connections}`} sub={o.connections.map(c => `${c.n} ${c.state}`).join(' · ')}>
					<Meter value={total_conns / o.max_connections} tone={total_conns / o.max_connections > 0.8 ? 'bad' : total_conns / o.max_connections > 0.6 ? 'warn' : 'ok'} />
				</StatTile>
				<StatTile label="Transaction id age" value={`${(o.xid_age / 1e6).toFixed(1)} M`} sub={o.xid_age > XID_WARN ? <Mark tone="warn">vacuum is falling behind</Mark> : 'wraparound at 2,147 M'} />
				<StatTile label="Migrations" value={o.migrations.pending.length ? <Mark tone="warn">{o.migrations.pending.length} pending</Mark> : `${o.migrations.applied} applied`} sub={o.migrations.latest ? `last ${ago(o.migrations.latest.applied_at)}` : '—'} />
			</div>
			<div className="mb-4"><ActivityPanel initial={activity.sessions} /></div>
			<Panel
				className="mb-4"
				flush
				title="Slowest statements"
				aside={statements.available && (
					<>
						{Object.entries(ORDERS).map(([k, label]) => (
							<Link key={k} href={`/database?order=${k}`} className={cn('rounded px-2 py-0.5 text-[12px]', k === order ? 'bg-accent text-foreground' : 'text-muted-foreground hover:text-foreground')}>{label}</Link>
						))}
						<ResetStatements />
					</>
				)}
			>
				{!statements.available
					? <Empty>pg_stat_statements isn’t loaded on this server (shared_preload_libraries). compose.yaml loads it in production.</Empty>
					: statements.statements.length === 0
						? <Empty>No statements recorded since the last reset.</Empty>
						: (
								<div className="overflow-x-auto">
									<table className="w-full text-[13px]">
										<thead className="text-left text-[12px] text-muted-foreground">
											<tr className="border-b">
												<th className="px-4 py-2 font-normal">Statement</th>
												<th className="px-2 py-2 text-right font-normal">Calls</th>
												<th className="px-2 py-2 text-right font-normal">Total</th>
												<th className="px-2 py-2 text-right font-normal">Mean</th>
												<th className="px-2 py-2 text-right font-normal">Max</th>
												<th className="px-2 py-2 text-right font-normal">Rows</th>
												<th className="px-4 py-2 text-right font-normal">Cache</th>
											</tr>
										</thead>
										<tbody>
											{statements.statements.map(s => (
												<tr key={s.id} className="border-b align-top last:border-0 hover:bg-accent/40">
													<td className="max-w-[640px] px-4 py-2">
														<details>
															<summary className="cursor-pointer truncate font-mono text-[11px]">{s.query.replace(/\s+/gu, ' ')}</summary>
															<pre className="mt-1 max-h-60 overflow-auto font-mono text-[11px] whitespace-pre-wrap text-muted-foreground">{s.query}</pre>
															<Link href={`/sql?q=${encodeURIComponent(s.query)}`} className="text-[12px] text-brand hover:underline">Open in SQL console</Link>
														</details>
													</td>
													<td className="px-2 py-2 text-right tabular-nums">{s.calls.toLocaleString()}</td>
													<td className="px-2 py-2 text-right whitespace-nowrap tabular-nums">{ms(s.total_ms)}</td>
													<td className="px-2 py-2 text-right whitespace-nowrap tabular-nums">{ms(s.mean_ms)}</td>
													<td className="px-2 py-2 text-right whitespace-nowrap tabular-nums text-muted-foreground">{ms(s.max_ms)}</td>
													<td className="px-2 py-2 text-right tabular-nums text-muted-foreground">{Number(s.rows).toLocaleString()}</td>
													<td className="px-4 py-2 text-right tabular-nums text-muted-foreground">{s.hit_pct == null ? '—' : `${s.hit_pct}%`}</td>
												</tr>
											))}
										</tbody>
									</table>
								</div>
							)}
			</Panel>
			<Panel title="Tables" flush className="mb-4">
				<div className="overflow-x-auto">
					<table className="w-full text-[13px] whitespace-nowrap">
						<thead className="text-left text-[12px] text-muted-foreground">
							<tr className="border-b">
								<th className="px-4 py-2 font-normal">Table</th>
								<th className="px-2 py-2 text-right font-normal">Rows</th>
								<th className="px-2 py-2 text-right font-normal">Total</th>
								<th className="px-2 py-2 text-right font-normal">Data</th>
								<th className="px-2 py-2 text-right font-normal">Indexes</th>
								<th className="px-2 py-2 text-right font-normal">Dead rows</th>
								<th className="px-2 py-2 text-right font-normal">Seq / index scans</th>
								<th className="px-2 py-2 font-normal">Vacuumed</th>
								<th className="px-2 py-2 font-normal">Analyzed</th>
								<th className="px-4 py-2" />
							</tr>
						</thead>
						<tbody>
							{o.tables.map((t) => {
								const dead = dead_ratio(t);
								return (
									<tr key={t.name} className="border-b last:border-0 hover:bg-accent/40">
										<td className="px-4 py-1.5">
											<Link href={`/tables/${t.name}`} className="hover:underline"><Mono>{t.name}</Mono></Link>
											{t.unlogged && <span className="ml-2 text-[11px] text-muted-foreground">unlogged</span>}
										</td>
										<td className="px-2 py-1.5 text-right tabular-nums">{Math.max(0, Number(t.live ?? t.rows_estimate)).toLocaleString()}</td>
										<td className="px-2 py-1.5 text-right tabular-nums">{bytes(Number(t.total_bytes))}</td>
										<td className="px-2 py-1.5 text-right tabular-nums text-muted-foreground">{bytes(Number(t.table_bytes) + Number(t.toast_bytes))}</td>
										<td className="px-2 py-1.5 text-right tabular-nums text-muted-foreground">{bytes(Number(t.index_bytes))}</td>
										<td className="px-2 py-1.5 text-right tabular-nums">{t.dead ? <span className={cn(dead > 0.2 && Number(t.dead) > 10_000 && 'text-warning')}>{Number(t.dead).toLocaleString()} <span className="text-[11px] text-muted-foreground">{Math.round(dead * 100)}%</span></span> : <span className="text-muted-foreground">0</span>}</td>
										<td className="px-2 py-1.5 text-right tabular-nums text-muted-foreground">{Number(t.seq_scan ?? 0).toLocaleString()} / {Number(t.idx_scan ?? 0).toLocaleString()}</td>
										<td className="px-2 py-1.5 text-muted-foreground">{t.last_vacuum ? ago(t.last_vacuum) : 'never'}</td>
										<td className="px-2 py-1.5 text-muted-foreground">{t.last_analyze ? ago(t.last_analyze) : 'never'}</td>
										<td className="px-4 py-1.5 text-right"><VacuumButton table={t.name} /></td>
									</tr>
								);
							})}
						</tbody>
					</table>
				</div>
			</Panel>
			<div className="grid items-start gap-4 xl:grid-cols-2">
				<Panel title="Indexes no query has used (over 1 MB)" flush>
					{o.unused_indexes.length === 0
						? <Empty>Every index over 1 MB has been used since statistics were reset.</Empty>
						: (
								<table className="w-full text-[13px]">
									<tbody>
										{o.unused_indexes.map(i => (
											<tr key={i.index} className="border-b last:border-0">
												<td className="px-4 py-1.5"><Mono>{i.index}</Mono><div className="text-[12px] text-muted-foreground">{i.table}</div></td>
												<td className="px-4 py-1.5 text-right tabular-nums">{bytes(Number(i.bytes))}</td>
											</tr>
										))}
									</tbody>
								</table>
							)}
				</Panel>
				<Panel title="Migrations">
					<KV rows={[
						['Applied', `${o.migrations.applied}`],
						['Shipped with this API', `${o.migrations.shipped}`],
						['Pending', o.migrations.pending.length ? <span key="p" className="text-warning">{o.migrations.pending.join(', ')}</span> : 'none']
					]}
					/>
					<div className="mt-3 border-t pt-2">
						{o.migrations.recent.map(m => (
							<div key={m.name} className="flex justify-between gap-4 py-0.5 text-[12px]"><Mono>{m.name}</Mono><span className="text-muted-foreground">{ago(m.applied_at)}</span></div>
						))}
					</div>
				</Panel>
			</div>
		</>
	);
}

function ms(v: number) {
	return v >= 1000 ? `${(v / 1000).toFixed(v >= 10_000 ? 0 : 1)} s` : `${v < 10 ? v.toFixed(1) : Math.round(v)} ms`;
}

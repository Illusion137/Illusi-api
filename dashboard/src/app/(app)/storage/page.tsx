import type { Metadata } from 'next';
import Link from 'next/link';
import { DailyStack } from '@/components/charts/daily_stack';
import { Empty, KV, Mark, Meter, PageHeader, Panel } from '@/components/kit/kit';
import { Pager } from '@/components/kit/pager';
import { Button } from '@/components/ui/button';
import { api } from '@/lib/server/api';
import { bytes } from '@/lib/format';
import { cn } from '@/lib/utils';
import { OrphanLists } from './orphans';
import type { Orphans, StorageKind, StorageSummary } from './types';

export const metadata: Metadata = { title: 'Storage' };

const COLORS: Record<StorageKind, string> = { audio: 'var(--chart-1)', artwork: 'var(--chart-2)', avatars: 'var(--chart-3)', animated: 'var(--chart-4)' };
const LIMIT = 100;

export default async function StoragePage({ searchParams }: PageProps<'/storage'>) {
	const sp = await searchParams;
	const summary = await api<StorageSummary>('/admin/storage', { query: { refresh: sp.refresh === '1' ? 1 : undefined } });
	const kind = summary.kinds.find(k => k.kind === sp.kind) ?? summary.kinds.find(k => k.orphan_files || k.missing) ?? summary.kinds[0];
	const page = Math.max(1, Number(sp.page ?? 1) || 1);
	const orphans = await api<Orphans>(`/admin/storage/${kind.kind}/orphans`, { query: { page, limit: LIMIT } });
	const used = summary.disk ? 1 - summary.disk.free / summary.disk.total : 0;
	const local = summary.kinds.reduce((a, k) => a + k.local.bytes, 0);
	const remote = summary.kinds.reduce((a, k) => a + k.remote.bytes, 0);

	return (
		<>
			<PageHeader
				title="Storage"
				meta={`Scanned ${summary.scan_age_s < 60 ? 'just now' : `${Math.round(summary.scan_age_s / 60)} min ago`}`}
				actions={<Button asChild size="sm" variant="outline"><Link href={`/storage?kind=${kind.kind}&refresh=1`} prefetch={false}>Rescan</Link></Button>}
			/>
			<div className="mb-4 grid gap-2 sm:grid-cols-2 xl:grid-cols-4">
				<Tile label="Disk" value={summary.disk ? `${bytes(summary.disk.free)} free` : '—'} sub={summary.disk ? `of ${bytes(summary.disk.total)}` : 'unknown'}>
					{summary.disk && <Meter value={used} tone={used > 0.9 ? 'bad' : used > 0.8 ? 'warn' : 'ok'} />}
				</Tile>
				<Tile label="Database" value={bytes(summary.database_bytes)} sub="pg_database_size" />
				<Tile label="Media on this disk" value={bytes(local)} sub={`${summary.kinds.reduce((a, k) => a + k.local.files, 0).toLocaleString()} files`} />
				<Tile label="Media bucket" value={summary.remote.configured ? bytes(remote) : 'not configured'} sub={summary.remote.error ? <Mark tone="bad">{summary.remote.error}</Mark> : summary.remote.configured ? `${summary.kinds.reduce((a, k) => a + k.remote.files, 0).toLocaleString()} files${summary.remote.other.files ? `, ${summary.remote.other.files} other` : ''}` : 'media stays on disk'} />
			</div>
			<div className="mb-4 grid items-start gap-4 xl:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]">
				<Panel title="Added per day (last 30 days)">
					<DailyStack days={summary.growth} series={summary.kinds.map(k => ({ key: k.kind, label: k.label, color: COLORS[k.kind] }))} />
				</Panel>
				<Panel title="Folders">
					<KV rows={summary.folders.map(f => [<span key={f.name} title={f.path}>{f.name}</span>, <span key="v" className="tabular-nums">{bytes(f.bytes)} <span className="text-[12px] text-muted-foreground">· {f.files.toLocaleString()} files</span></span>])} />
				</Panel>
			</div>
			<Panel title="Files by kind" flush className="mb-4">
				<div className="overflow-x-auto">
					<table className="w-full text-[13px] whitespace-nowrap">
						<thead className="text-left text-[12px] text-muted-foreground">
							<tr className="border-b">
								<th className="px-4 py-2 font-normal">Kind</th>
								<th className="px-2 py-2 text-right font-normal">Here</th>
								<th className="px-2 py-2 text-right font-normal">In bucket</th>
								<th className="px-2 py-2 text-right font-normal">Rows use</th>
								<th className="px-2 py-2 text-right font-normal">Unused files</th>
								<th className="px-4 py-2 text-right font-normal">Missing files</th>
							</tr>
						</thead>
						<tbody>
							{summary.kinds.map(k => (
								<tr key={k.kind} className={cn('border-b last:border-0 hover:bg-accent/40', k.kind === kind.kind && 'bg-accent/30')}>
									<td className="px-4 py-2"><Link href={`/storage?kind=${k.kind}`} className="inline-flex items-center gap-2 font-medium hover:underline"><span className="size-2 rounded-[2px]" style={{ background: COLORS[k.kind] }} />{k.label}</Link></td>
									<td className="px-2 py-2 text-right tabular-nums">{k.local.files.toLocaleString()} <span className="text-[12px] text-muted-foreground">{bytes(k.local.bytes)}</span></td>
									<td className="px-2 py-2 text-right tabular-nums">{summary.remote.configured ? <>{k.remote.files.toLocaleString()} <span className="text-[12px] text-muted-foreground">{bytes(k.remote.bytes)}</span></> : '—'}</td>
									<td className="px-2 py-2 text-right tabular-nums">{k.referenced.toLocaleString()}</td>
									<td className="px-2 py-2 text-right tabular-nums">{k.orphan_files ? <Mark tone="warn">{k.orphan_files.toLocaleString()} · {bytes(k.orphan_bytes)}</Mark> : <span className="text-muted-foreground">0</span>}</td>
									<td className="px-4 py-2 text-right tabular-nums">{!k.can_tell_missing ? <span className="text-muted-foreground">can’t tell</span> : k.missing ? <Mark tone="bad">{k.missing.toLocaleString()}</Mark> : <span className="text-muted-foreground">0</span>}</td>
								</tr>
							))}
						</tbody>
					</table>
				</div>
			</Panel>
			{kind.orphan_files === 0 && kind.missing === 0
				? <Panel title={kind.label}><Empty>Every {kind.label.toLowerCase()} file is used, and every row’s file is there. Files and rows under a day old are left out.</Empty></Panel>
				: (
						<>
							<p className="mb-2 text-[12px] text-muted-foreground">Files and rows under a day old are left out (an upload writes its file before its row). {kind.label} rows whose file is gone: {kind.fix}.</p>
							<OrphanLists key={`${kind.kind}-${page}-${orphans.scanned_at}`} data={orphans} label={kind.label} />
							<div className="mt-3"><Pager page={page} has_more={page * LIMIT < Math.max(orphans.files.total, orphans.missing.total)} /></div>
						</>
					)}
		</>
	);
}

function Tile({ label, value, sub, children }: { label: string; value: React.ReactNode; sub?: React.ReactNode; children?: React.ReactNode }) {
	return (
		<div className="rounded-lg border bg-card p-3">
			<div className="text-[12px] text-muted-foreground">{label}</div>
			<div className="mt-1 text-[20px] font-medium tabular-nums">{value}</div>
			{sub && <div className="text-[12px] text-muted-foreground">{sub}</div>}
			{children && <div className="mt-2">{children}</div>}
		</div>
	);
}

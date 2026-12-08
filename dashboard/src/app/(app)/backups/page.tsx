import type { Metadata } from 'next';
import type { ReactNode } from 'react';
import { Empty, KV, Mark, Mono, PageHeader, Panel } from '@/components/kit/kit';
import { RefreshOnStatus } from '@/components/kit/refresh_on';
import { Ago } from '@/components/kit/time';
import { api } from '@/lib/server/api';
import { bytes, datetime } from '@/lib/format';
import type { BackupFile, BackupsOverview } from '@/lib/types';

export const metadata: Metadata = { title: 'Backups' };

export default async function BackupsPage() {
	const b = await api<BackupsOverview>('/admin/backups');
	const bucket_files = b.bucket.files ?? [];
	const in_bucket = new Set(bucket_files.map(f => f.name));
	const local_names = new Set(b.local.map(f => f.name));
	const only_in_bucket = bucket_files.filter(f => !local_names.has(f.name));
	return (
		<>
			<RefreshOnStatus pick="backups" />
			<PageHeader
				title="Backups"
				meta={b.ok ? <Mark tone="ok">current</Mark> : <Mark tone="bad">{b.last_run?.ok === false ? 'last run failed' : `no dump in ${b.stale_after_hours} h`}</Mark>}
			/>
			<div className="mb-4 grid gap-4 lg:grid-cols-3">
				<RunPanel title="Daily backup" run={b.last_run} note="pg_dump at 02:30, encrypted, copied to the bucket." />
				<RunPanel title="Restore test" run={b.restore_test} note="Restores the newest dump into a throwaway database weekly." />
				<Panel title="Storage">
					<KV rows={[
						['On the server', <span key="l">{b.local.length} dumps · {bytes(b.local.reduce((a, f) => a + f.size, 0))}</span>],
						['Folder', <Mono key="d">{b.dir}</Mono>],
						['Bucket', b.bucket.configured
							? b.bucket.error
								? <span key="b" className="text-destructive">{b.bucket.error}</span>
								: <span key="b">{bucket_files.length} dumps · {bytes(bucket_files.reduce((a, f) => a + f.size, 0))}</span>
							: <span key="b" className="text-muted-foreground">not configured</span>],
						!!b.bucket.bucket && ['Bucket name', <Mono key="n">{b.bucket.bucket}</Mono>]
					]} />
				</Panel>
			</div>
			<Panel title="On the server" aside={<span className="text-[12px] text-muted-foreground">newest first</span>} flush>
				{b.local.length === 0 ? <Empty>No dumps in {b.dir}.</Empty> : <DumpTable files={b.local} extra={f => in_bucket.has(f.name) ? <Mark tone="ok">in bucket</Mark> : b.bucket.configured ? <Mark tone="warn">server only</Mark> : null} />}
			</Panel>
			{only_in_bucket.length > 0 && (
				<Panel title="Only in the bucket" className="mt-4" aside={<span className="text-[12px] text-muted-foreground">older dumps the server no longer keeps</span>} flush>
					<DumpTable files={only_in_bucket} />
				</Panel>
			)}
		</>
	);
}

function RunPanel({ title, run, note }: { title: string; run: BackupsOverview['last_run']; note: string }) {
	return (
		<Panel title={title} aside={run ? <Mark tone={run.ok ? 'ok' : 'bad'}>{run.ok ? 'ok' : `exit ${run.exit_code}`}</Mark> : <Mark tone="idle">no record</Mark>}>
			{run
				? <KV rows={[['Finished', <span key="f" title={datetime(run.finished_at)}><Ago value={run.finished_at} /></span>], ['Result', <span key="m" className={run.ok ? '' : 'text-destructive'}>{run.message}</span>]]} />
				: <p className="text-muted-foreground">Hasn&apos;t run since status recording began.</p>}
			<p className="mt-3 text-[12px] text-muted-foreground">{note}</p>
		</Panel>
	);
}

function DumpTable({ files, extra }: { files: BackupFile[]; extra?: (f: BackupFile) => ReactNode }) {
	return (
		<div className="overflow-x-auto">
			<table className="w-full">
				<thead className="text-left text-[12px] text-muted-foreground">
					<tr className="border-b">
						<th className="px-4 py-2 font-normal">File</th>
						<th className="px-4 py-2 font-normal">Taken</th>
						<th className="px-4 py-2 text-right font-normal">Size</th>
						<th className="px-4 py-2 font-normal">Kind</th>
						{extra && <th className="px-4 py-2 font-normal">Copy</th>}
					</tr>
				</thead>
				<tbody>
					{files.map((f, i) => {
						const prev = files[i + 1];
						const change = prev && prev.size > 0 ? (f.size - prev.size) / prev.size : null;
						return (
							<tr key={f.name} className="border-b last:border-0 hover:bg-accent/40">
								<td className="px-4 py-2"><Mono>{f.name}</Mono></td>
								<td className="whitespace-nowrap px-4 py-2"><span title={datetime(f.taken_at)}><Ago value={f.taken_at} /></span></td>
								<td className="whitespace-nowrap px-4 py-2 text-right font-mono text-[12px]">
									{bytes(f.size)}
									{change !== null && Math.abs(change) >= 0.005 && (
										<span className={`ml-2 ${change < -0.2 ? 'text-destructive' : 'text-muted-foreground'}`}>{change > 0 ? '+' : ''}{(change * 100).toFixed(1)}%</span>
									)}
								</td>
								<td className="px-4 py-2 text-muted-foreground">{f.scheduled ? 'daily' : 'manual'}{f.encrypted ? ' · encrypted' : ''}</td>
								{extra && <td className="px-4 py-2">{extra(f)}</td>}
							</tr>
						);
					})}
				</tbody>
			</table>
		</div>
	);
}

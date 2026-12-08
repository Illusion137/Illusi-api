'use client';

import { RotateCcwIcon, ScrollTextIcon } from 'lucide-react';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { toast } from 'sonner';
import { ConfirmButton } from '@/components/kit/confirm';
import { Empty, Mark, Mono, Panel } from '@/components/kit/kit';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import type { AgentRun } from '@/lib/server/agent';
import { cn } from '@/lib/utils';
import { RunDialog, start_run } from './run_view';

export interface Container { id: string; name: string; service: string | null; image: string; state: string; status: string; cpu: string | null; mem: string | null; mem_perc: string | null; net: string | null; block: string | null }

const RESTARTABLE = new Set(['api', 'worker', 'analyzer', 'dashboard', 'nginx']);
const OP_LABEL: Record<string, string> = { backup: 'Backup', 'restore-test': 'Restore test', deploy: 'Deploy', rollback: 'Rollback', 'container-restart': 'Restart', 'dump-inspect': 'Inspect dump', 'container-logs': 'Logs' };

export function HostView({ containers, runs, current_tag, previous_tag, dumps }: { containers: Container[]; runs: AgentRun[]; current_tag: string | null; previous_tag: string | null; dumps: string[] }) {
	const router = useRouter();
	const [open, set_open] = useState<{ id: string; title: string; initial?: AgentRun } | null>(null);
	const [tag, set_tag] = useState('');
	const [dump, set_dump] = useState(dumps[0] ?? '');
	const launch = async (op: string, args: Record<string, unknown>, title: string) => {
		const run = await start_run(op, args);
		set_open({ id: run.id, title, initial: run.status === 'running' ? undefined : run });
		router.refresh();
	};
	const fire = (op: string, args: Record<string, unknown>, title: string) => void launch(op, args, title).catch((err: Error) => toast.error(err.message));
	const running = runs.find(r => r.status === 'running');

	return (
		<>
			{running && (
				<button type="button" onClick={() => set_open({ id: running.id, title: OP_LABEL[running.op] ?? running.op })} className="mb-4 flex w-full items-center gap-2 rounded-lg border border-warning/50 bg-warning/10 px-4 py-2 text-left">
					<Mark tone="warn">running</Mark> {OP_LABEL[running.op] ?? running.op} <Mono className="text-muted-foreground">{JSON.stringify(running.args)}</Mono>
					<span className="ml-auto text-[12px] text-muted-foreground">follow output</span>
				</button>
			)}
			<div className="grid items-start gap-4 xl:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]">
				<Panel title={`Containers (${containers.length})`} flush>
					{containers.length === 0
						? <Empty>No containers.</Empty>
						: (
								<div className="overflow-x-auto">
									<table className="w-full text-[13px]">
										<thead className="text-left text-[12px] text-muted-foreground">
											<tr className="border-b">
												<th className="px-4 py-2 font-normal">Container</th>
												<th className="px-2 py-2 font-normal">State</th>
												<th className="px-2 py-2 text-right font-normal">CPU</th>
												<th className="px-2 py-2 text-right font-normal">Memory</th>
												<th className="px-2 py-2 font-normal">Net / disk</th>
												<th className="px-4 py-2" />
											</tr>
										</thead>
										<tbody>
											{containers.map(c => (
												<tr key={c.id} className="border-b align-top last:border-0">
													<td className="px-4 py-2">
														<div className="font-medium">{c.service ?? c.name}</div>
														<div className="max-w-[280px] truncate font-mono text-[11px] text-muted-foreground" title={c.image}>{c.image}</div>
													</td>
													<td className="px-2 py-2">
														<Mark tone={c.state === 'running' ? (/unhealthy/u.test(c.status) ? 'bad' : 'ok') : c.state === 'exited' ? 'idle' : 'warn'}>{c.state}</Mark>
														<div className="text-[11px] text-muted-foreground">{c.status}</div>
													</td>
													<td className="px-2 py-2 text-right font-mono tabular-nums">{c.cpu ?? '—'}</td>
													<td className="px-2 py-2 text-right font-mono whitespace-nowrap tabular-nums">{c.mem?.split(' / ')[0] ?? '—'}<div className="text-[11px] text-muted-foreground">{c.mem_perc}</div></td>
													<td className="px-2 py-2 font-mono text-[11px] whitespace-nowrap text-muted-foreground">{c.net}<div>{c.block}</div></td>
													<td className="px-4 py-2 text-right whitespace-nowrap">
														{c.service && <Button size="xs" variant="ghost" title="Last 300 log lines" onClick={() => fire('container-logs', { service: c.service }, `${c.service} logs`)}><ScrollTextIcon /></Button>}
														{c.service && RESTARTABLE.has(c.service) && (
															<ConfirmButton size="xs" variant="ghost" title={`Restart ${c.service}`} confirm_label="Restart" destructive preview={<p>Restarts every <Mono>{c.service}</Mono> container through compose. Requests in flight on it fail; clients retry.</p>} onConfirm={() => launch('container-restart', { service: c.service }, `Restart ${c.service}`)}>
																<RotateCcwIcon />
															</ConfirmButton>
														)}
													</td>
												</tr>
											))}
										</tbody>
									</table>
								</div>
							)}
				</Panel>
				<div className="space-y-4">
					<Panel title="Deploy">
						<div className="mb-3 text-[13px]">Running <Mono>{current_tag ?? 'unknown'}</Mono></div>
						<div className="flex gap-2">
							<Input value={tag} onChange={e => set_tag(e.target.value.trim())} placeholder="image tag or commit" className="h-8 font-mono text-[12px]" />
							<ConfirmButton size="sm" disabled={!/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/u.test(tag)} title={`Deploy ${tag}`} confirm_label="Deploy" preview={<p>Runs <Mono>scripts/deploy.sh {tag}</Mono>: pulls the images, migrates, rolls the API without downtime, recreates worker and analyzer, then checks health. Migrations can&apos;t be rolled back by a later rollback.</p>} onConfirm={() => launch('deploy', { tag }, `Deploy ${tag}`)}>
								Deploy
							</ConfirmButton>
						</div>
						<div className="mt-3 flex items-center gap-2 border-t pt-3 text-[13px]">
							<span className="text-muted-foreground">Previous good deploy</span><Mono>{previous_tag ?? '—'}</Mono>
							<ConfirmButton size="sm" variant="outline" className="ml-auto" disabled={!previous_tag} destructive title={`Roll back to ${previous_tag}`} confirm_label="Roll back" preview={<p>Deploys <Mono>{previous_tag}</Mono> again with <Mono>scripts/deploy.sh</Mono>. Database migrations made since stay applied (they&apos;re backward compatible by rule).</p>} onConfirm={() => launch('rollback', {}, `Roll back to ${previous_tag}`)}>
								Roll back
							</ConfirmButton>
						</div>
					</Panel>
					<Panel title="Backups">
						<div className="flex flex-wrap gap-2">
							<ConfirmButton size="sm" title="Back up the database now" confirm_label="Back up" preview={<p>Runs <Mono>scripts/backup.sh</Mono>: a pg_dump, encrypted, checked, copied to the bucket, then old dumps pruned by the usual retention.</p>} onConfirm={() => launch('backup', {}, 'Backup')}>Back up now</ConfirmButton>
							<ConfirmButton size="sm" variant="outline" title="Restore test" confirm_label="Run test" preview={<p>Restores the newest local dump into a throwaway Postgres container and compares row counts with the live database (read-only on live). Takes a few minutes.</p>} onConfirm={() => launch('restore-test', {}, 'Restore test')}>Restore test</ConfirmButton>
							<Button size="sm" variant="ghost" onClick={() => fire('backup-list', {}, 'Dumps')}>List dumps</Button>
						</div>
						{dumps.length > 0 && (
							<div className="mt-3 flex gap-2 border-t pt-3">
								<select value={dump} onChange={e => set_dump(e.target.value)} className="h-8 min-w-0 flex-1 rounded-md border bg-transparent px-2 font-mono text-[12px]">
									{dumps.map(d => <option key={d} value={d}>{d}</option>)}
								</select>
								<Button size="sm" variant="secondary" disabled={!dump} onClick={() => fire('dump-inspect', { file: dump }, `Contents of ${dump}`)}>Inspect</Button>
							</div>
						)}
					</Panel>
				</div>
			</div>
			<Panel title="History" className="mt-4" flush>
				{runs.length === 0
					? <Empty>No operations yet.</Empty>
					: (
							<table className="w-full text-[13px]">
								<tbody>
									{runs.map(r => (
										<tr key={r.id} onClick={() => set_open({ id: r.id, title: OP_LABEL[r.op] ?? r.op })} className="cursor-pointer border-b last:border-0 hover:bg-accent/40">
											<td className="px-4 py-1.5 whitespace-nowrap text-muted-foreground">{new Date(r.started_at * 1000).toLocaleString()}</td>
											<td className="px-2 py-1.5">{OP_LABEL[r.op] ?? r.op} <Mono className="text-muted-foreground">{Object.entries(r.args).map(([k, v]) => `${k.replace(/^_/u, '')}=${String(v)}`).join(' ')}</Mono></td>
											<td className="px-2 py-1.5"><Mark tone={r.status === 'ok' ? 'ok' : r.status === 'failed' ? 'bad' : 'warn'}>{r.status}</Mark></td>
											<td className={cn('px-2 py-1.5 text-right font-mono tabular-nums text-muted-foreground')}>{r.finished_at ? `${Math.round(r.finished_at - r.started_at)} s` : ''}</td>
											<td className="px-4 py-1.5 text-right font-mono text-[11px] text-muted-foreground">{r.admin.slice(0, 8)}</td>
										</tr>
									))}
								</tbody>
							</table>
						)}
			</Panel>
			<RunDialog key={open?.id ?? 'none'} run_id={open?.id ?? null} initial={open?.initial} title={open?.title ?? ''} onClose={() => set_open(null)} onDone={() => router.refresh()} />
		</>
	);
}

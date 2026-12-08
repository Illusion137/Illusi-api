'use client';

import { useRouter } from 'next/navigation';
import { useEffect, useState } from 'react';
import { toast } from 'sonner';
import { ConfirmButton } from '@/components/kit/confirm';
import { Empty, Mark, Mono, Panel } from '@/components/kit/kit';
import { duration } from '@/lib/format';
import type { Session } from './types';

async function post(path: string) {
	const res = await fetch(`/api/admin/${path}`, { method: 'POST' });
	if (!res.ok) throw new Error((await res.json().catch(() => ({})) as { error?: string }).error ?? `failed (${res.status})`);
	return res.status === 204 ? {} : await res.json() as Record<string, unknown>;
}

export function VacuumButton({ table }: { table: string }) {
	const router = useRouter();
	return (
		<ConfirmButton size="xs" variant="ghost" title={`Vacuum ${table}`} confirm_label="Vacuum" preview={<p>Runs <Mono>VACUUM (ANALYZE) {table}</Mono>: reclaims dead rows for reuse and refreshes the planner&apos;s statistics. It doesn&apos;t lock out reads or writes, but it does use I/O while it runs.</p>} onConfirm={async () => {
			const r = await post(`database/tables/${table}/vacuum`);
			toast.success(`Vacuumed ${table} in ${(Number(r.ms) / 1000).toFixed(1)} s`);
			router.refresh();
		}}
		>
			Vacuum
		</ConfirmButton>
	);
}

export function ResetStatements() {
	const router = useRouter();
	return (
		<ConfirmButton size="xs" variant="ghost" destructive title="Reset query statistics" confirm_label="Reset" preview={<p>Clears pg_stat_statements, so timings start again from now. Useful after a fix, to see whether a query got faster.</p>} onConfirm={async () => {
			await post('database/statements/reset');
			router.refresh();
		}}
		>
			Reset
		</ConfirmButton>
	);
}

/** Sessions doing something right now, refreshed every 5 s, with cancel and terminate. */
export function ActivityPanel({ initial }: { initial: Session[] }) {
	const [sessions, set_sessions] = useState(initial);
	useEffect(() => {
		const timer = setInterval(() => {
			if (document.hidden) return;
			void fetch('/api/admin/database/activity', { cache: 'no-store' }).then(r => r.ok ? r.json() as Promise<{ sessions: Session[] }> : null).then(d => d && set_sessions(d.sessions)).catch(() => undefined);
		}, 5000);
		return () => clearInterval(timer);
	}, []);
	const signal = async (pid: number, mode: 'cancel' | 'terminate') => {
		const r = await post(`database/sessions/${pid}/${mode}`);
		toast[r.ok ? 'success' : 'error'](r.ok ? `${mode === 'cancel' ? 'Cancelled' : 'Terminated'} ${pid}` : `Postgres didn't ${mode} ${pid}`);
	};
	return (
		<Panel title={`Active sessions (${sessions.length})`} aside={<span className="text-[12px] text-muted-foreground">every 5 s</span>} flush>
			{sessions.length === 0
				? <Empty>Nothing running.</Empty>
				: (
						<div className="divide-y">
							{sessions.map(s => (
								<div key={s.pid} className="px-4 py-2 text-[13px]">
									<div className="flex flex-wrap items-center gap-x-3 gap-y-1">
										<Mono>{s.pid}</Mono>
										<span className="font-medium">{s.application_name || s.backend_type}</span>
										<Mark tone={s.blocked_by.length ? 'bad' : s.state === 'idle in transaction' ? 'warn' : s.state === 'active' ? 'ok' : 'idle'}>{s.blocked_by.length ? `blocked by ${s.blocked_by.join(', ')}` : s.state ?? s.backend_type}</Mark>
										{s.wait_event && <span className="text-[12px] text-muted-foreground">waits on {s.wait_event_type}/{s.wait_event}</span>}
										<span className="ml-auto text-[12px] text-muted-foreground tabular-nums">{s.query_s != null ? `query ${duration(Math.round(s.query_s))}` : ''}{s.xact_s != null ? ` · transaction ${duration(Math.round(s.xact_s))}` : ''}</span>
										{s.backend_type === 'client backend' && (
											<span className="flex gap-1">
												<ConfirmButton size="xs" variant="ghost" title={`Cancel the query of ${s.pid}`} confirm_label="Cancel query" preview={<p>Asks Postgres to cancel the running statement (pg_cancel_backend). The session stays; its client gets an error.</p>} onConfirm={() => signal(s.pid, 'cancel')}>Cancel</ConfirmButton>
												<ConfirmButton size="xs" variant="ghost" destructive title={`Terminate ${s.pid}`} confirm_label="Terminate" preview={<p>Ends the whole session (pg_terminate_backend): its transaction rolls back and the client reconnects.</p>} onConfirm={() => signal(s.pid, 'terminate')}>Terminate</ConfirmButton>
											</span>
										)}
									</div>
									{s.waiting_for && <div className="text-[12px] text-destructive">waiting for {s.waiting_for}</div>}
									<pre className="mt-1 max-h-24 overflow-auto font-mono text-[11px] whitespace-pre-wrap text-muted-foreground">{s.query}</pre>
								</div>
							))}
						</div>
					)}
		</Panel>
	);
}

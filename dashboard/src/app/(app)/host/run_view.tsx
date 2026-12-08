'use client';

import { useEffect, useRef, useState } from 'react';
import { toast } from 'sonner';
import { Mark } from '@/components/kit/kit';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import type { AgentRun } from '@/lib/server/agent';

/** POSTs a host operation; resolves to the run (finished for quick reads, running for the rest). */
export async function start_run(op: string, args: Record<string, unknown> = {}): Promise<AgentRun> {
	const res = await fetch('/api/host/runs', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ op, args }) });
	const body = await res.json() as AgentRun & { error?: string };
	if (!res.ok) throw new Error(body.error ?? `failed (${res.status})`);
	return body;
}

const tone = (s: AgentRun['status']) => (s === 'ok' ? 'ok' : s === 'failed' ? 'bad' : 'warn');

/** A run's output, following it live while it runs. */
export function RunDialog({ run_id, initial, title, onClose, onDone }: { run_id: string | null; initial?: AgentRun | null; title: string; onClose: () => void; onDone?: (run: AgentRun) => void }) {
	const [run, set_run] = useState<AgentRun | null>(initial ?? null);
	const [output, set_output] = useState(initial?.output ?? '');
	const offset = useRef(initial?.next_offset ?? 0);
	const box = useRef<HTMLPreElement>(null);

	useEffect(() => {
		if (!run_id || (initial && initial.status !== 'running')) return;
		let stop = false;
		let timer: ReturnType<typeof setTimeout>;
		const poll = async () => {
			try {
				const res = await fetch(`/api/host/runs/${run_id}?offset=${offset.current}`, { cache: 'no-store' });
				const r = await res.json() as AgentRun & { error?: string };
				if (!res.ok) throw new Error(r.error ?? 'failed');
				if (stop) return;
				offset.current = r.next_offset ?? offset.current;
				if (r.output) set_output(o => o + r.output);
				set_run(r);
				if (r.status !== 'running') {
					onDone?.(r);
					return;
				}
			} catch (err) {
				toast.error((err as Error).message);
			}
			if (!stop) timer = setTimeout(() => void poll(), 1000);
		};
		void poll();
		return () => { stop = true; clearTimeout(timer); };
	// eslint-disable-next-line react-hooks/exhaustive-deps -- follows one run for the dialog's life
	}, [run_id]);
	useEffect(() => {
		const el = box.current;
		if (el && el.scrollHeight - el.scrollTop - el.clientHeight < 80) el.scrollTop = el.scrollHeight;
	}, [output]);

	return (
		<Dialog open={!!run_id} onOpenChange={o => !o && onClose()}>
			<DialogContent className="sm:max-w-[900px]">
				<DialogHeader>
					<DialogTitle className="flex items-center gap-2">{title} {run && <Mark tone={tone(run.status)}>{run.status}{run.code != null && run.status === 'failed' ? ` (exit ${run.code})` : ''}</Mark>}</DialogTitle>
					<DialogDescription className="font-mono text-[11px]">{run_id}</DialogDescription>
				</DialogHeader>
				<pre ref={box} className="max-h-[60vh] min-h-[200px] overflow-auto rounded-md bg-muted/60 p-3 font-mono text-[11px] leading-[16px] whitespace-pre-wrap">
					{output || (run?.status === 'running' ? 'Starting…' : 'No output.')}
				</pre>
				{run?.truncated && <p className="text-[12px] text-warning">Output was cut at 2 MB.</p>}
				<div className="flex justify-end"><Button variant="outline" onClick={onClose}>Close</Button></div>
			</DialogContent>
		</Dialog>
	);
}

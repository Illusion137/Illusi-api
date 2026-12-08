'use client';

import { BookmarkIcon, DownloadIcon, PlayIcon, Trash2Icon } from 'lucide-react';
import { useRouter } from 'next/navigation';
import { useCallback, useEffect, useRef, useState } from 'react';
import { toast } from 'sonner';
import { ConfirmButton } from '@/components/kit/confirm';
import { Empty, Mark, Panel } from '@/components/kit/kit';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { ago } from '@/lib/format';
import { cn } from '@/lib/utils';

export interface SavedQuery { id: number; name: string; description: string | null; sql: string; modified_at: string }
export interface RecentQuery { id: number; created_at: string; sql: string; rows: number | null; ms: number; error: string | null }
interface Result {
	fields: { name: string; type: number }[]; rows: unknown[][]; truncated: boolean; plan?: string;
	error: { message: string; code: string | null; position: number | null } | null; ms: number;
}

const LIMITS = [100, 500, 1000, 5000];

function show(v: unknown): string {
	if (v === null) return 'null';
	if (typeof v === 'object') return JSON.stringify(v);
	return String(v);
}

function csv(result: Result): string {
	const esc = (v: unknown) => {
		const s = v === null ? '' : show(v);
		return /[",\n\r]/u.test(s) ? `"${s.replace(/"/gu, '""')}"` : s;
	};
	return [result.fields.map(f => esc(f.name)).join(','), ...result.rows.map(r => r.map(esc).join(','))].join('\n');
}

/** Line and column of a 1-based character position. */
function line_col(text: string, position: number) {
	const before = text.slice(0, position - 1).split('\n');
	return { line: before.length, col: before.at(-1)!.length + 1 };
}

export function SqlConsole({ saved, recent, initial }: { saved: SavedQuery[]; recent: RecentQuery[]; initial: { sql: string; saved_id: number | null } }) {
	const router = useRouter();
	const [text, set_text] = useState(initial.sql);
	const [loaded, set_loaded] = useState<SavedQuery | null>(saved.find(s => s.id === initial.saved_id) ?? null);
	const [limit, set_limit] = useState(500);
	const [timeout_s, set_timeout] = useState(10);
	const [busy, set_busy] = useState(false);
	const [result, set_result] = useState<Result | null>(null);
	const [ran, set_ran] = useState('');
	const [save_open, set_save_open] = useState(false);
	const editor = useRef<HTMLTextAreaElement>(null);

	const run = useCallback(async (explain: 'plan' | 'analyze' | null = null) => {
		const el = editor.current;
		// A selection runs on its own, like most SQL tools.
		const selected = el && el.selectionStart !== el.selectionEnd ? text.slice(el.selectionStart, el.selectionEnd) : text;
		if (!selected.trim()) return;
		set_busy(true);
		try {
			const res = await fetch('/api/admin/sql', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ sql: selected, limit, timeout_s, explain }) });
			const body = await res.json() as Result & { error?: Result['error'] | string };
			if (!res.ok) throw new Error(typeof body.error === 'string' ? body.error : `failed (${res.status})`);
			set_result(body);
			set_ran(selected);
			router.refresh();
		} catch (err) {
			toast.error((err as Error).message);
		} finally {
			set_busy(false);
		}
	}, [text, limit, timeout_s, router]);

	useEffect(() => {
		const key = (e: KeyboardEvent) => {
			if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
				e.preventDefault();
				void run(e.shiftKey ? 'plan' : null);
			}
		};
		window.addEventListener('keydown', key);
		return () => window.removeEventListener('keydown', key);
	}, [run]);

	const download = () => {
		if (!result) return;
		const url = URL.createObjectURL(new Blob([csv(result)], { type: 'text/csv' }));
		const a = Object.assign(document.createElement('a'), { href: url, download: `${loaded?.name.replace(/\W+/gu, '_') ?? 'query'}.csv` });
		a.click();
		URL.revokeObjectURL(url);
	};

	const error_at = result?.error?.position ? line_col(ran, result.error.position) : null;

	return (
		<div className="grid items-start gap-4 xl:grid-cols-[260px_minmax(0,1fr)]">
			<aside className="space-y-4 xl:sticky xl:top-4">
				<Panel title={`Saved (${saved.length})`} flush>
					{saved.length === 0
						? <p className="px-4 py-3 text-[12px] text-muted-foreground">Save a query to share it with the other admins.</p>
						: (
								<ul className="max-h-[40vh] overflow-auto py-1">
									{saved.map(s => (
										<li key={s.id}>
											<button type="button" onClick={() => { set_text(s.sql); set_loaded(s); set_result(null); }} className={cn('w-full px-4 py-1.5 text-left text-[13px] hover:bg-accent/40', loaded?.id === s.id && 'bg-accent/50')}>
												<div className="truncate">{s.name}</div>
												{s.description && <div className="truncate text-[11px] text-muted-foreground">{s.description}</div>}
											</button>
										</li>
									))}
								</ul>
							)}
				</Panel>
				<Panel title="Recent" flush>
					{recent.length === 0
						? <p className="px-4 py-3 text-[12px] text-muted-foreground">Queries you run show here.</p>
						: (
								<ul className="max-h-[40vh] overflow-auto py-1">
									{recent.map(r => (
										<li key={r.id}>
											<button type="button" onClick={() => { set_text(r.sql); set_loaded(null); }} className="w-full px-4 py-1.5 text-left hover:bg-accent/40">
												<div className="truncate font-mono text-[11px]">{r.sql.replace(/\s+/gu, ' ')}</div>
												<div className="text-[11px] text-muted-foreground">{ago(r.created_at)} · {r.error ? <span className="text-destructive">error</span> : `${r.rows ?? 0} rows`} · {r.ms} ms</div>
											</button>
										</li>
									))}
								</ul>
							)}
				</Panel>
			</aside>
			<div className="min-w-0 space-y-3">
				<div className="overflow-hidden rounded-lg border bg-card">
					{loaded && (
						<div className="flex items-center gap-2 border-b px-3 py-1.5 text-[12px]">
							<BookmarkIcon className="size-3.5 text-brand" /><span className="font-medium">{loaded.name}</span>
							{text !== loaded.sql && <span className="text-muted-foreground">edited</span>}
							<ConfirmButton size="xs" variant="ghost" className="ml-auto" destructive title={`Delete “${loaded.name}”`} confirm_label="Delete" preview={<p>Removes the saved query for every admin.</p>} onConfirm={async () => {
								const res = await fetch(`/api/admin/sql/saved/${loaded.id}`, { method: 'DELETE' });
								if (!res.ok) throw new Error('could not delete');
								set_loaded(null);
								router.refresh();
							}}
							>
								<Trash2Icon />
							</ConfirmButton>
						</div>
					)}
					<Textarea
						ref={editor}
						value={text}
						onChange={e => set_text(e.target.value)}
						onKeyDown={(e) => {
							if (e.key === 'Tab' && !e.shiftKey) {
								e.preventDefault();
								const el = e.currentTarget;
								const { selectionStart: a, selectionEnd: b } = el;
								set_text(text.slice(0, a) + '\t' + text.slice(b));
								requestAnimationFrame(() => el.setSelectionRange(a + 1, a + 1));
							}
						}}
						spellCheck={false}
						placeholder="select id, title from tracks_table order by created_at desc"
						className="min-h-[180px] resize-y rounded-none border-0 font-mono text-[12px] leading-[18px] shadow-none focus-visible:ring-0"
						style={{ tabSize: 4 }}
					/>
					<div className="flex flex-wrap items-center gap-2 border-t px-3 py-2">
						<Button size="sm" onClick={() => void run()} disabled={busy}><PlayIcon />Run</Button>
						<Button size="sm" variant="outline" onClick={() => void run('plan')} disabled={busy}>Explain</Button>
						<Button size="sm" variant="ghost" onClick={() => void run('analyze')} disabled={busy} title="Runs the query and reports where the time went">Explain analyze</Button>
						<span className="hidden text-[11px] text-muted-foreground sm:inline">⌘↵ run · ⇧⌘↵ explain · a selection runs alone</span>
						<div className="ml-auto flex items-center gap-2 text-[12px] text-muted-foreground">
							<label className="flex items-center gap-1">rows
								<select value={limit} onChange={e => set_limit(Number(e.target.value))} className="h-7 rounded-md border bg-transparent px-1 text-foreground">{LIMITS.map(l => <option key={l} value={l}>{l}</option>)}</select>
							</label>
							<label className="flex items-center gap-1">timeout
								<select value={timeout_s} onChange={e => set_timeout(Number(e.target.value))} className="h-7 rounded-md border bg-transparent px-1 text-foreground">{[5, 10, 30].map(t => <option key={t} value={t}>{t} s</option>)}</select>
							</label>
							<Button size="sm" variant="ghost" onClick={() => set_save_open(true)} disabled={!text.trim()}><BookmarkIcon />{loaded ? 'Save…' : 'Save as…'}</Button>
						</div>
					</div>
				</div>
				<p className="text-[12px] text-muted-foreground">Read-only, as its own database role: password and token columns can’t be read, nothing can be changed, and every query is in the audit log.</p>
				{result && <ResultView result={result} error_at={error_at} onDownload={download} />}
			</div>
			{save_open && <SaveDialog key={loaded?.id ?? 'new'} open onOpenChange={set_save_open} sql={text} loaded={loaded} onSaved={(q) => { set_loaded(q); router.refresh(); }} />}
		</div>
	);
}

function ResultView({ result, error_at, onDownload }: { result: Result; error_at: { line: number; col: number } | null; onDownload: () => void }) {
	if (result.error) {
		return (
			<div className="rounded-lg border border-destructive/50 bg-destructive/5 px-4 py-3 text-[13px]">
				<div className="font-medium text-destructive">{result.error.message}</div>
				<div className="mt-1 text-[12px] text-muted-foreground">{result.error.code && <>SQLSTATE {result.error.code}</>}{error_at && <> · line {error_at.line}, column {error_at.col}</>} · {result.ms} ms</div>
			</div>
		);
	}
	if (result.plan !== undefined) {
		return (
			<Panel title={`Plan · ${result.ms} ms`} flush>
				<pre className="overflow-auto p-4 font-mono text-[11px] leading-[16px]">{result.plan}</pre>
			</Panel>
		);
	}
	return (
		<Panel
			flush
			title={<>{result.rows.length.toLocaleString()} row{result.rows.length === 1 ? '' : 's'}{result.truncated && <Mark tone="warn">more not shown</Mark>} <span className="font-normal text-muted-foreground">· {result.ms} ms</span></>}
			aside={result.rows.length > 0 && (
				<>
					<Button size="xs" variant="ghost" onClick={() => void navigator.clipboard.writeText(result.rows.map(r => r.map(show).join('\t')).join('\n')).then(() => toast.success('Copied as tab-separated'))}>Copy</Button>
					<Button size="xs" variant="ghost" onClick={onDownload}><DownloadIcon />CSV</Button>
				</>
			)}
		>
			{result.fields.length === 0
				? <Empty>No columns.</Empty>
				: (
						<div className="max-h-[65vh] overflow-auto">
							<table className="w-full text-[12px]">
								<thead className="sticky top-0 bg-card text-left">
									<tr className="border-b">
										<th className="px-2 py-1.5 text-right font-normal text-muted-foreground">#</th>
										{result.fields.map((f, i) => <th key={i} className="px-2 py-1.5 font-medium whitespace-nowrap">{f.name}</th>)}
									</tr>
								</thead>
								<tbody className="font-mono">
									{result.rows.map((r, i) => (
										<tr key={i} className="border-b last:border-0 hover:bg-accent/40">
											<td className="px-2 py-1 text-right text-muted-foreground tabular-nums">{i + 1}</td>
											{r.map((v, j) => <td key={j} className={cn('max-w-[420px] truncate px-2 py-1', v === null && 'text-muted-foreground/60 italic')} title={show(v).length > 60 ? show(v).slice(0, 2000) : undefined}>{show(v)}</td>)}
										</tr>
									))}
								</tbody>
							</table>
						</div>
					)}
		</Panel>
	);
}

function SaveDialog({ open, onOpenChange, sql, loaded, onSaved }: { open: boolean; onOpenChange: (o: boolean) => void; sql: string; loaded: SavedQuery | null; onSaved: (q: SavedQuery) => void }) {
	const [name, set_name] = useState(loaded?.name ?? '');
	const [description, set_description] = useState(loaded?.description ?? '');
	const [busy, set_busy] = useState(false);
	const save = async (as_new: boolean) => {
		set_busy(true);
		try {
			const update = loaded && !as_new;
			const res = await fetch(update ? `/api/admin/sql/saved/${loaded.id}` : '/api/admin/sql/saved', {
				method: update ? 'PUT' : 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name, description: description || null, sql })
			});
			const body = await res.json() as SavedQuery & { error?: string };
			if (!res.ok) throw new Error(body.error ?? 'could not save');
			toast.success(`Saved “${body.name}”`);
			onSaved(body);
			onOpenChange(false);
		} catch (err) {
			toast.error((err as Error).message);
		} finally {
			set_busy(false);
		}
	};
	return (
		<Dialog open={open} onOpenChange={onOpenChange}>
			<DialogContent className="sm:max-w-[480px]">
				<DialogHeader><DialogTitle>{loaded ? 'Save query' : 'Save as a shared query'}</DialogTitle></DialogHeader>
				<div className="space-y-2">
					<Input value={name} onChange={e => set_name(e.target.value)} placeholder="Name" maxLength={120} />
					<Input value={description} onChange={e => set_description(e.target.value)} placeholder="What it answers (optional)" />
				</div>
				<DialogFooter>
					{loaded && <Button variant="outline" disabled={busy || !name.trim() || name === loaded.name} onClick={() => void save(true)}>Save as new</Button>}
					<Button disabled={busy || !name.trim()} onClick={() => void save(false)}>{loaded ? 'Update' : 'Save'}</Button>
				</DialogFooter>
			</DialogContent>
		</Dialog>
	);
}

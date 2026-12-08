'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useEffect, useState } from 'react';
import { toast } from 'sonner';
import { ServiceIds } from '@/components/entity/entity';
import { ConfirmButton } from '@/components/kit/confirm';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Input } from '@/components/ui/input';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from '@/components/ui/sheet';
import { Textarea } from '@/components/ui/textarea';
import { admin } from '@/lib/client_api';
import { datetime } from '@/lib/format';
import type { EntityKind } from '@/lib/services';
import { cn } from '@/lib/utils';
import { FkLink } from './fk_link';
import type { Column, TableMeta } from './types';

type Row = Record<string, unknown>;
type Key = Record<string, unknown>;
interface DeletePreview { dependents: { table: string; action: 'delete' | 'unlink' | 'blocks'; rows: number }[]; blocked: boolean; soft_delete_column: string | null }
interface Draft { text: string; is_null: boolean }

const structured = (c: Column) => c.kind === 'json' || c.kind === 'array' || c.kind === 'vector';

function field_text(c: Column, v: unknown): string {
	if (v === null || v === undefined) return '';
	if (structured(c)) return JSON.stringify(v, null, 2);
	return String(v);
}

function field_value(c: Column, text: string): unknown {
	switch (c.kind) {
		case 'integer': case 'number': {
			if (text.trim() === '') throw new Error(`${c.name}: enter a number or tick NULL`);
			const n = Number(text);
			if (!Number.isFinite(n)) throw new Error(`${c.name}: not a number`);
			return n;
		}
		case 'boolean': return text === 'true';
		case 'json': case 'array':
			try {
				return JSON.parse(text);
			} catch {
				throw new Error(`${c.name}: not valid JSON`);
			}
		default: return text;
	}
}

const path = (table: TableMeta, suffix: string) => `/tables/${encodeURIComponent(table.name)}/${suffix}`;

/** Edits the row with `row_key`, or fills in a new row when it is null. */
export function RowSheet({ table, row_key, kind, onClose, onSaved }: {
	table: TableMeta; row_key: Key | null; kind: EntityKind | null; onClose: () => void; onSaved: (row: Row) => void;
}) {
	const router = useRouter();
	const inserting = row_key === null;
	const [row, set_row] = useState<Row | null>(null);
	const [error, set_error] = useState<string | null>(null);
	const [drafts, set_drafts] = useState<Record<string, Draft>>(() => inserting ? Object.fromEntries(table.columns.map(c => [c.name, { text: c.kind === 'enum' ? c.enum_values?.[0] ?? '' : c.kind === 'boolean' ? 'false' : '', is_null: true }])) : {});
	const [ids, set_ids] = useState<{ service_ids: Record<string, unknown> | null; kind: EntityKind | null; youtube_uploads: { youtube_id: string; unavailable_at: string | null }[] } | null>(null);
	const [del, set_del] = useState<DeletePreview | null>(null);

	const reset_from = (r: Row) => {
		set_row(r);
		set_drafts(Object.fromEntries(table.columns.map(c => [c.name, { text: field_text(c, r[c.name]), is_null: r[c.name] === null }])));
	};

	useEffect(() => {
		if (inserting) return;
		let live = true;
		admin<Row>(path(table, 'row'), { method: 'POST', body: { key: row_key } })
			.then((r) => { if (live) reset_from(r); }, (err: Error) => { if (live) set_error(err.message); });
		if (kind && row_key.id) {
			admin<NonNullable<typeof ids>>(`/service_ids/${encodeURIComponent(String(row_key.id))}`).then((d) => { if (live) set_ids(d); }, () => undefined);
		}
		admin<DeletePreview>(path(table, 'delete_preview'), { method: 'POST', body: { key: row_key } }).then((d) => { if (live) set_del(d); }, () => undefined);
		return () => { live = false; };
		// eslint-disable-next-line react-hooks/exhaustive-deps -- once per row; the sheet is keyed by it
	}, []);

	const editable = (c: Column) => !c.redacted && (inserting ? c.insertable : table.editable && c.editable);
	const toggle_label = (c: Column) => (inserting ? (c.has_default ? 'default' : c.nullable ? 'NULL' : null) : c.nullable ? 'NULL' : null);
	const changed = (c: Column) => {
		if (!editable(c)) return false;
		const d = drafts[c.name];
		if (!d) return false;
		if (inserting) return !d.is_null || !toggle_label(c);
		const was_null = row?.[c.name] === null;
		return d.is_null !== was_null || (!d.is_null && d.text !== field_text(c, row?.[c.name]));
	};
	const collect = (): Record<string, unknown> => {
		const values: Record<string, unknown> = {};
		for (const c of table.columns) if (changed(c)) values[c.name] = drafts[c.name].is_null && toggle_label(c) ? null : field_value(c, drafts[c.name].text);
		return values;
	};
	let pending: Record<string, unknown> = {};
	let pending_error: string | null = null;
	try {
		pending = collect();
	} catch (err) {
		pending_error = (err as Error).message;
	}
	const pending_names = Object.keys(pending);

	const save = async () => {
		if (pending_error) throw new Error(pending_error);
		const updated = await admin<Row>(path(table, 'rows'), { method: 'PATCH', body: { key: row_key, values: pending } });
		toast.success('Row saved');
		reset_from(updated);
		onSaved(updated);
	};
	const insert = async () => {
		if (pending_error) throw new Error(pending_error);
		const created = await admin<Row>(path(table, 'rows'), { method: 'POST', body: { values: pending } });
		toast.success('Row inserted');
		onClose();
		router.refresh();
		return created;
	};
	const remove = async () => {
		await admin(path(table, 'rows'), { method: 'DELETE', body: { key: row_key } });
		toast.success('Row deleted');
		onClose();
		router.refresh();
	};

	return (
		<Sheet open onOpenChange={o => !o && onClose()}>
			<SheetContent className="w-full gap-0 sm:max-w-[560px]">
				<SheetHeader className="border-b">
					<SheetTitle className="font-mono">{inserting ? `New row in ${table.name}` : table.name}</SheetTitle>
					<SheetDescription className="font-mono text-[12px]">
						{inserting ? 'Columns left on “default” get their database default.' : Object.entries(row_key).map(([k, v]) => `${k} = ${String(v)}`).join(' · ')}
					</SheetDescription>
				</SheetHeader>
				<div className="flex-1 overflow-y-auto px-4 py-3">
					{ids && (
						<div className="mb-4 rounded-md border bg-muted/40 px-3 py-2">
							<div className="mb-1.5 flex items-baseline justify-between text-[12px]">
								<span className="font-medium">Service ids</span>
								<span className="flex gap-3">
									{kind === 'track' && <Link href={`/tracks/${String(row_key?.id)}`} className="text-brand-2 hover:underline">Track page</Link>}
									{ids.service_ids && <Link href={`/tables/service_ids_table?illusi_id=${String(row_key?.id)}&open=1`} className="text-brand-2 hover:underline">Edit row</Link>}
								</span>
							</div>
							<ServiceIds ids={ids.service_ids} kind={ids.kind} />
							{ids.youtube_uploads.length > 0 && (
								<div className="mt-2 text-[12px] text-muted-foreground">
									Kept YouTube uploads: {ids.youtube_uploads.map(u => <span key={u.youtube_id} className={cn('mr-2 font-mono', u.unavailable_at && 'line-through')} title={u.unavailable_at ? `dead since ${datetime(u.unavailable_at)}` : 'live'}>{u.youtube_id}</span>)}
								</div>
							)}
						</div>
					)}
					{error
						? <p className="text-destructive">{error}</p>
						: !inserting && !row
							? <p className="text-muted-foreground">Loading…</p>
							: (
									<div className="space-y-3">
										{table.columns.map(c => (
											<Field
												key={c.name}
												column={c}
												original={row?.[c.name]}
												inserting={inserting}
												editable={editable(c)}
												toggle={toggle_label(c)}
												draft={drafts[c.name]}
												dirty={changed(c)}
												onChange={d => set_drafts(prev => ({ ...prev, [c.name]: d }))}
											/>
										))}
										{inserting && table.columns.some(c => !c.insertable) && (
											<p className="text-[12px] text-muted-foreground">Set automatically: {table.columns.filter(c => !c.insertable).map(c => c.name).join(', ')}</p>
										)}
									</div>
								)}
				</div>
				<div className="flex flex-wrap items-center gap-2 border-t px-4 py-3">
					{inserting
						? (
								<ConfirmButton
									size="sm"
									disabled={!!pending_error}
									title={`Insert into ${table.name}`}
									confirm_label="Insert"
									onConfirm={async () => { await insert(); }}
									preview={<Diff values={pending} />}
								>
									Insert row
								</ConfirmButton>
							)
						: table.editable
							? (
									<>
										<ConfirmButton
											size="sm"
											disabled={pending_names.length === 0 || !!pending_error}
											title={`Save ${pending_names.length} change${pending_names.length === 1 ? '' : 's'}`}
											confirm_label="Save"
											onConfirm={save}
											preview={<Diff values={pending} before={row ?? {}} />}
										>
											Save{pending_names.length ? ` ${pending_names.length} change${pending_names.length === 1 ? '' : 's'}` : ''}
										</ConfirmButton>
										{pending_names.length > 0 && <Button size="sm" variant="ghost" onClick={() => row && reset_from(row)}>Reset</Button>}
										<ConfirmButton
											size="sm"
											variant="ghost"
											className="ml-auto text-destructive"
											disabled={!!table.delete_blocked || !del || del.blocked}
											title={`Delete from ${table.name}`}
											confirm_label="Delete row"
											destructive
											onConfirm={remove}
											preview={del && <DeleteSummary preview={del} />}
										>
											Delete row
										</ConfirmButton>
									</>
								)
							: <p className="text-[12px] text-muted-foreground">This table is read-only.</p>}
					{pending_error && <p className="w-full text-[12px] text-destructive">{pending_error}</p>}
					{!inserting && (table.delete_blocked || del?.blocked) && (
						<p className="w-full text-[12px] text-muted-foreground">
							{table.delete_blocked ?? `Can't delete: other rows still point here (${del!.dependents.filter(d => d.action === 'blocks').map(d => `${d.rows} in ${d.table}`).join(', ')}).`}
						</p>
					)}
				</div>
			</SheetContent>
		</Sheet>
	);
}

function Field({ column: c, original, inserting, editable, toggle, draft, dirty, onChange }: {
	column: Column; original: unknown; inserting: boolean; editable: boolean; toggle: string | null; draft: Draft | undefined; dirty: boolean; onChange: (d: Draft) => void;
}) {
	const label = (
		<div className="mb-1 flex flex-wrap items-baseline gap-x-2">
			<span className={cn('font-mono text-[12px] font-medium', dirty && 'text-brand')}>{c.name}</span>
			<span className="text-[11px] text-muted-foreground">{c.sql_type}{c.nullable ? '' : ' · not null'}{c.primary_key ? ' · key' : ''}{!inserting && !c.editable && !c.redacted ? ' · read-only' : ''}</span>
			{!inserting && c.references && original != null && <FkLink ref_={c.references} value={original}><span className="text-[11px]">open {c.references.table.replace(/_table$/u, '')} ↗</span></FkLink>}
		</div>
	);
	if (c.redacted) return <div>{label}<p className="text-[12px] text-muted-foreground">Hidden: never sent to the dashboard.</p></div>;
	if (!editable) {
		const text = field_text(c, original);
		return (
			<div>
				{label}
				{original === null || original === undefined
					? <p className="font-mono text-[12px] text-muted-foreground/60">NULL</p>
					: <pre className="max-h-48 overflow-auto whitespace-pre-wrap break-all rounded bg-muted/50 px-2 py-1 font-mono text-[12px]">{text}</pre>}
			</div>
		);
	}
	const d = draft ?? { text: '', is_null: false };
	const disabled = !!toggle && d.is_null;
	const set_text = (text: string) => onChange({ ...d, text });
	let input;
	if (c.kind === 'enum' || c.kind === 'boolean') {
		const options = c.kind === 'enum' ? c.enum_values ?? [] : ['true', 'false'];
		input = (
			<Select value={d.text || options[0]} onValueChange={set_text} disabled={disabled}>
				<SelectTrigger size="sm" className="w-full font-mono text-[12px]"><SelectValue /></SelectTrigger>
				<SelectContent>{options.map(o => <SelectItem key={o} value={o} className="font-mono text-[12px]">{o}</SelectItem>)}</SelectContent>
			</Select>
		);
	} else if (structured(c) || c.sql_type === 'text' || d.text.length > 80) {
		input = <Textarea value={d.text} disabled={disabled} onChange={e => set_text(e.target.value)} rows={Math.min(14, Math.max(2, d.text.split('\n').length + 1))} className="font-mono text-[12px]" />;
	} else {
		input = <Input value={d.text} disabled={disabled} onChange={e => set_text(e.target.value)} placeholder={c.kind === 'timestamp' ? '2026-01-31T12:00:00Z' : c.kind === 'date' ? '2026-01-31' : ''} className={cn('h-7 text-[12px]', c.kind !== 'text' && 'font-mono')} />;
	}
	return (
		<div>
			{label}
			{input}
			{toggle && (
				<label className="mt-1 flex items-center gap-1.5 text-[12px] text-muted-foreground">
					<Checkbox checked={d.is_null} onCheckedChange={v => onChange({ ...d, is_null: v === true })} /> {toggle}
				</label>
			)}
		</div>
	);
}

function show(v: unknown): string {
	if (v === null || v === undefined) return 'NULL';
	return typeof v === 'object' ? JSON.stringify(v) : String(v);
}

function Diff({ values, before }: { values: Record<string, unknown>; before?: Row }) {
	const entries = Object.entries(values);
	if (entries.length === 0) return <p className="text-muted-foreground">Every column gets its database default.</p>;
	return (
		<>
			<table className="w-full font-mono text-[12px]">
				<tbody>
					{entries.map(([k, v]) => (
						<tr key={k} className="align-top">
							<td className="py-0.5 pr-3 text-muted-foreground">{k}</td>
							{before && <td className="max-w-[160px] break-all py-0.5 pr-2 text-destructive line-through">{show(before[k])}</td>}
							<td className="break-all py-0.5">{before ? '→ ' : ''}{show(v)}</td>
						</tr>
					))}
				</tbody>
			</table>
			<p className="text-muted-foreground">Written to the audit log.</p>
		</>
	);
}

function DeleteSummary({ preview }: { preview: DeletePreview }) {
	const effects = preview.dependents.filter(d => d.action !== 'blocks');
	return (
		<>
			<p>Delete this row permanently.</p>
			{effects.length > 0 && (
				<ul className="list-disc pl-5">
					{effects.map(d => <li key={d.table}>{d.action === 'delete' ? 'deletes' : 'clears the link in'} {d.rows} row{d.rows === 1 ? '' : 's'} {d.action === 'delete' ? 'in' : 'of'} <span className="font-mono">{d.table}</span></li>)}
				</ul>
			)}
			{preview.soft_delete_column && <p className="text-warning">The apps learn about deletions here through its <span className="font-mono">{preview.soft_delete_column}</span> column. Setting it to true instead keeps them in sync.</p>}
			<p className="text-muted-foreground">The deleted row is kept in the audit log.</p>
		</>
	);
}

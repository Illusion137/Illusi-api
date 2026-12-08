'use client';

import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { toast } from 'sonner';
import { ConfirmButton } from '@/components/kit/confirm';
import { Empty, Mono, Panel } from '@/components/kit/kit';
import { Checkbox } from '@/components/ui/checkbox';
import { ago, bytes } from '@/lib/format';
import type { Orphans } from './types';

async function post(path: string, files: string[]) {
	const res = await fetch(`/api/admin/${path}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ files }) });
	const body = await res.json() as { error?: string; deleted?: number; bytes?: number; changed?: number; skipped?: string[] | number };
	if (!res.ok) throw new Error(body.error ?? `failed (${res.status})`);
	return body;
}

/** Files no row names (delete them) and rows whose file is gone (fix them), for one kind. */
export function OrphanLists({ data, label }: { data: Orphans; label: string }) {
	const router = useRouter();
	const [picked, set_picked] = useState<Set<string>>(new Set());
	const [picked_missing, set_picked_missing] = useState<Set<string>>(new Set());
	const toggle = (set: Set<string>, update: (s: Set<string>) => void, file: string) => {
		const next = new Set(set);
		if (next.has(file)) next.delete(file); else next.add(file);
		update(next);
	};
	const files = picked.size ? [...picked] : data.files.items.map(f => f.file);
	const files_bytes = data.files.items.filter(f => files.includes(f.file)).reduce((a, f) => a + f.size, 0);
	const missing = picked_missing.size ? [...picked_missing] : data.missing.items.map(m => m.file);

	return (
		<div className="grid items-start gap-4 xl:grid-cols-2">
			<Panel
				title={`${label}: files no row uses (${data.files.total.toLocaleString()}, ${bytes(data.files.bytes)})`}
				flush
				aside={data.files.items.length > 0 && (
					<ConfirmButton
						size="xs"
						variant="outline"
						destructive
						title={`Delete ${files.length.toLocaleString()} file${files.length === 1 ? '' : 's'}`}
						confirm_label="Delete"
						preview={(
							<>
								<p>Deletes {picked.size ? 'the selected' : 'every listed'} file ({bytes(files_bytes)}) here and in the media bucket. Each is checked again first: a file a row has started using since the scan stays.</p>
								<p className="text-muted-foreground">Can&apos;t be undone: the audit log records which files went.</p>
							</>
						)}
						onConfirm={async () => {
							const r = await post(`storage/${data.kind}/orphans/delete`, files);
							toast.success(`Deleted ${r.deleted ?? 0} file${r.deleted === 1 ? '' : 's'} (${bytes(r.bytes ?? 0)})${Array.isArray(r.skipped) && r.skipped.length ? `, kept ${r.skipped.length}` : ''}`);
							set_picked(new Set());
							router.refresh();
						}}
					>
						{picked.size ? `Delete ${picked.size} selected` : 'Delete all listed'}
					</ConfirmButton>
				)}
			>
				{data.files.items.length === 0
					? <Empty>No orphan files.</Empty>
					: (
							<table className="w-full text-[13px]">
								<tbody>
									{data.files.items.map(f => (
										<tr key={f.file} className="border-b last:border-0 hover:bg-accent/40">
											<td className="w-8 py-1.5 pl-4"><Checkbox checked={picked.has(f.file)} onCheckedChange={() => toggle(picked, set_picked, f.file)} aria-label={`Select ${f.file}`} /></td>
											<td className="px-2 py-1.5"><Mono>{f.file}</Mono></td>
											<td className="px-2 py-1.5 text-[12px] text-muted-foreground">{f.where.join(' + ')}</td>
											<td className="px-2 py-1.5 text-right whitespace-nowrap text-muted-foreground">{ago(f.modified_at)}</td>
											<td className="px-4 py-1.5 text-right font-mono tabular-nums">{bytes(f.size)}</td>
										</tr>
									))}
								</tbody>
							</table>
						)}
			</Panel>
			<Panel
				title={`${label}: rows whose file is gone (${data.missing.total.toLocaleString()})`}
				flush
				aside={data.missing.items.length > 0 && (
					<ConfirmButton
						size="xs"
						variant="outline"
						title={`Fix ${missing.length.toLocaleString()} row${missing.length === 1 ? '' : 's'}`}
						confirm_label="Fix"
						preview={(
							<>
								<p>For each file that is still missing: {data.fix}.</p>
								<p className="text-muted-foreground">Each change is in the audit log and can be undone there for 7 days.</p>
							</>
						)}
						onConfirm={async () => {
							const r = await post(`storage/${data.kind}/missing/fix`, missing);
							toast.success(`Changed ${r.changed ?? 0} row${r.changed === 1 ? '' : 's'}`);
							set_picked_missing(new Set());
							router.refresh();
						}}
					>
						{picked_missing.size ? `Fix ${picked_missing.size} selected` : 'Fix all listed'}
					</ConfirmButton>
				)}
			>
				{!data.can_tell_missing
					? <Empty>{data.remote_error ? `The media bucket couldn’t be listed (${data.remote_error}),` : 'Media is served from a bucket this API can’t list,'} so a file that isn’t here may be there.</Empty>
					: data.missing.items.length === 0
						? <Empty>Every row’s file is there.</Empty>
						: (
								<table className="w-full text-[13px]">
									<tbody>
										{data.missing.items.map(m => (
											<tr key={m.file} className="border-b last:border-0 hover:bg-accent/40">
												<td className="w-8 py-1.5 pl-4"><Checkbox checked={picked_missing.has(m.file)} onCheckedChange={() => toggle(picked_missing, set_picked_missing, m.file)} aria-label={`Select ${m.file}`} /></td>
												<td className="px-2 py-1.5"><Mono>{m.file}</Mono></td>
												<td className="px-4 py-1.5 text-right whitespace-nowrap text-muted-foreground">row from {ago(m.created_at)}</td>
											</tr>
										))}
									</tbody>
								</table>
							)}
			</Panel>
		</div>
	);
}

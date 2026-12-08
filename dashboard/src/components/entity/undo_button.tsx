'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { admin } from '@/lib/client_api';
import { JsonView } from './entity';

interface UndoPreview {
	id: number; action: string; effect: string | null; undoable: boolean; undo: unknown;
	blocked: { reason: string; later?: { id: number; action: string; created_at: string }[] } | null;
}

/** Undo for one audit entry: the preview (what reverts, or what's in the way) loads when the dialog opens. */
export function UndoButton({ id, action }: { id: number; action: string }) {
	const router = useRouter();
	const [open, set_open] = useState(false);
	const [preview, set_preview] = useState<UndoPreview | null>(null);
	const [busy, set_busy] = useState(false);
	const show = async () => {
		set_open(true);
		set_preview(null);
		try {
			set_preview(await admin<UndoPreview>(`/audit/${id}/undo`));
		} catch (err) {
			toast.error((err as Error).message);
			set_open(false);
		}
	};
	const go = async () => {
		set_busy(true);
		try {
			await admin(`/audit/${id}/undo`, { method: 'POST' });
			toast.success(`Undid ${action} #${id}`);
			set_open(false);
			router.refresh();
		} catch (err) {
			toast.error((err as Error).message);
		} finally {
			set_busy(false);
		}
	};
	return (
		<Dialog open={open} onOpenChange={o => !busy && set_open(o)}>
			<Button size="xs" variant="ghost" onClick={() => void show()}>Undo</Button>
			<DialogContent className="sm:max-w-[620px]">
				<DialogHeader>
					<DialogTitle>Undo {action} #{id}</DialogTitle>
					<DialogDescription asChild>
						<div className="space-y-2 text-[13px] text-foreground/90">
							{!preview
								? <p className="text-muted-foreground">Checking…</p>
								: (
										<>
											<p>{preview.effect}.</p>
											{preview.blocked && (
												<div className="rounded-md border border-destructive/40 bg-destructive/10 p-2 text-destructive">
													Can&apos;t undo: {preview.blocked.reason}.
													{preview.blocked.later?.map(l => (
														<div key={l.id}><Link href={`/audit?${new URLSearchParams({ before_id: String(l.id + 1) })}`} className="underline">#{l.id} {l.action}</Link></div>
													))}
												</div>
											)}
											<details>
												<summary className="cursor-pointer text-muted-foreground">Recorded undo data</summary>
												<JsonView value={preview.undo} className="mt-1 max-h-[280px] overflow-auto" />
											</details>
										</>
									)}
						</div>
					</DialogDescription>
				</DialogHeader>
				<DialogFooter>
					<Button variant="outline" onClick={() => set_open(false)} disabled={busy}>Cancel</Button>
					<Button variant="destructive" onClick={() => void go()} disabled={busy || !preview?.undoable}>{busy ? 'Undoing…' : 'Undo'}</Button>
				</DialogFooter>
			</DialogContent>
		</Dialog>
	);
}

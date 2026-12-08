'use client';

import { useState } from 'react';
import type { ComponentProps, ReactNode } from 'react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, DialogTrigger } from '@/components/ui/dialog';

/**
 * A button that opens a preview of exactly what will change and runs `onConfirm` only after a second, explicit click.
 * Errors show as a toast and keep the dialog open.
 */
export function ConfirmButton({ children, title, preview, confirm_label, destructive, onConfirm, ...button }: Omit<ComponentProps<typeof Button>, 'onClick' | 'title'> & {
	title: string;
	preview: ReactNode;
	confirm_label: string;
	destructive?: boolean;
	onConfirm: () => Promise<void>;
}) {
	const [open, set_open] = useState(false);
	const [busy, set_busy] = useState(false);
	const go = async () => {
		set_busy(true);
		try {
			await onConfirm();
			set_open(false);
		} catch (err) {
			toast.error((err as Error).message);
		} finally {
			set_busy(false);
		}
	};
	return (
		<Dialog open={open} onOpenChange={o => !busy && set_open(o)}>
			<DialogTrigger asChild><Button {...button}>{children}</Button></DialogTrigger>
			<DialogContent className="sm:max-w-[560px]">
				<DialogHeader>
					<DialogTitle>{title}</DialogTitle>
					<DialogDescription asChild><div className="space-y-2 text-[13px] text-foreground/90">{preview}</div></DialogDescription>
				</DialogHeader>
				<DialogFooter>
					<Button variant="outline" onClick={() => set_open(false)} disabled={busy}>Cancel</Button>
					<Button variant={destructive ? 'destructive' : 'default'} onClick={() => void go()} disabled={busy}>{busy ? 'Working…' : confirm_label}</Button>
				</DialogFooter>
			</DialogContent>
		</Dialog>
	);
}

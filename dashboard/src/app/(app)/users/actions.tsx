'use client';

import { MoreHorizontalIcon } from 'lucide-react';
import { useRouter } from 'next/navigation';
import { useEffect, useState } from 'react';
import type { ReactNode } from 'react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from '@/components/ui/dropdown-menu';
import { Input } from '@/components/ui/input';
import { admin } from '@/lib/client_api';

export interface AdminUser {
	id: string; username: string; email: string; role: 'ADMIN' | 'USER';
	email_verified_at: string | null; created_at: string; active_sessions: number; last_seen_at: string | null;
}

type Pending = { title: string; body: ReactNode; label: string; destructive?: boolean; typed?: string; run: () => Promise<unknown>; done: string };

/** What deleting the account takes with it, loaded when the confirmation opens. */
function DeletePreview({ user_id, email }: { user_id: string; email: string }) {
	const [counts, set_counts] = useState<Record<string, number> | null>(null);
	useEffect(() => {
		let live = true;
		void admin<{ counts: Record<string, number> }>(`/users/${user_id}/delete_preview`).then(r => live && set_counts(r.counts)).catch(() => undefined);
		return () => { live = false; };
	}, [user_id]);
	const rows: [string, string][] = [['library', 'library tracks'], ['playlists', 'playlists'], ['plays', 'plays'], ['uploads', 'uploaded files'], ['sessions', 'signed-in devices'], ['searches', 'recent searches']];
	return (
		<div className="space-y-2">
			<p>Deletes the account and all their personal data. This cannot be undone.</p>
			<ul className="grid grid-cols-2 gap-x-4 text-[12px] text-muted-foreground">
				{rows.map(([k, label]) => <li key={k}><span className="text-foreground tabular-nums">{counts ? (counts[k] ?? 0).toLocaleString() : '…'}</span> {label}</li>)}
			</ul>
			<p className="text-[12px] text-muted-foreground">Catalog tracks they contributed stay. Type <span className="font-mono text-foreground">{email}</span> to confirm.</p>
		</div>
	);
}

export function UserActions({ user: u, self, on_deleted }: { user: AdminUser; self: boolean; on_deleted?: () => void }) {
	const router = useRouter();
	const [pending, set_pending] = useState<Pending | null>(null);
	const [typed, set_typed] = useState('');
	const [busy, set_busy] = useState(false);
	const ask = (p: Pending) => { set_typed(''); set_pending(p); };
	const patch = (body: Record<string, unknown>) => () => admin(`/users/${u.id}`, { method: 'PATCH', body });
	const action = (name: string) => () => admin(`/users/${u.id}/actions`, { method: 'POST', body: { action: name } });

	const confirm = async () => {
		if (!pending) return;
		set_busy(true);
		try {
			await pending.run();
			toast.success(pending.done);
			const deleted = pending.label === 'Delete account';
			set_pending(null);
			if (deleted && on_deleted) on_deleted();
			else router.refresh();
		} catch (err) {
			toast.error((err as Error).message);
		} finally {
			set_busy(false);
		}
	};

	return (
		<>
			<DropdownMenu>
				<DropdownMenuTrigger asChild><Button variant="ghost" size="icon-sm" aria-label={`Actions for ${u.username}`}><MoreHorizontalIcon /></Button></DropdownMenuTrigger>
				<DropdownMenuContent align="end" className="w-52">
					{u.role === 'ADMIN'
						? <DropdownMenuItem disabled={self} onSelect={() => ask({ title: 'Remove admin role', body: <p>{u.username} loses access to this dashboard and every admin route.</p>, label: 'Remove admin', run: patch({ role: 'USER' }), done: 'Admin role removed' })}>Remove admin</DropdownMenuItem>
						: <DropdownMenuItem onSelect={() => ask({ title: 'Make admin', body: <p>{u.username} ({u.email}) gets full access to this dashboard and every admin route.</p>, label: 'Make admin', run: patch({ role: 'ADMIN' }), done: 'Promoted to admin' })}>Make admin</DropdownMenuItem>}
					{u.email_verified_at
						? <DropdownMenuItem onSelect={() => ask({ title: 'Mark unverified', body: <p>{u.username} must confirm their email again before using the app.</p>, label: 'Mark unverified', run: patch({ email_verified: false }), done: 'Marked unverified' })}>Mark unverified</DropdownMenuItem>
						: <DropdownMenuItem onSelect={() => ask({ title: 'Mark verified', body: <p>Treat {u.email} as confirmed without the email link.</p>, label: 'Mark verified', run: patch({ email_verified: true }), done: 'Marked verified' })}>Mark verified</DropdownMenuItem>}
					<DropdownMenuItem disabled={u.active_sessions === 0} onSelect={() => ask({ title: 'Sign out everywhere', body: <p>End all {u.active_sessions} of {u.username}&apos;s sessions. Their devices have to sign in again.</p>, label: 'Sign out', run: () => admin(`/users/${u.id}/revoke_sessions`, { method: 'POST' }), done: 'Sessions revoked' })}>Sign out everywhere</DropdownMenuItem>
					<DropdownMenuSeparator />
					{!u.email_verified_at && <DropdownMenuItem onSelect={() => ask({ title: 'Send verification email', body: <p>Emails {u.email} a new confirmation link.</p>, label: 'Send', run: action('send_verification'), done: 'Verification email sent' })}>Send verification email</DropdownMenuItem>}
					<DropdownMenuItem onSelect={() => ask({ title: 'Send password reset code', body: <p>Emails {u.email} a code to choose a new password in the app. Their current password keeps working until they do.</p>, label: 'Send', run: action('send_reset'), done: 'Reset code sent' })}>Send password reset code</DropdownMenuItem>
					<DropdownMenuItem onSelect={() => ask({ title: 'Start a data export', body: <p>Prepares an archive of everything personal for {u.username}, as if they asked in the app. They download it from their account settings.</p>, label: 'Start export', run: action('start_export'), done: 'Export started' })}>Start data export</DropdownMenuItem>
					<DropdownMenuSeparator />
					<DropdownMenuItem
						variant="destructive"
						disabled={self}
						onSelect={() => ask({
							title: `Delete ${u.username}`,
							body: <DeletePreview user_id={u.id} email={u.email} />,
							label: 'Delete account',
							destructive: true,
							typed: u.email,
							run: () => admin(`/users/${u.id}`, { method: 'DELETE' }),
							done: 'User deleted'
						})}
					>
						Delete account…
					</DropdownMenuItem>
				</DropdownMenuContent>
			</DropdownMenu>
			<Dialog open={pending !== null} onOpenChange={o => !busy && !o && set_pending(null)}>
				<DialogContent className="sm:max-w-[480px]">
					<DialogHeader>
						<DialogTitle>{pending?.title}</DialogTitle>
						<DialogDescription asChild><div className="text-[13px] text-foreground/90">{pending?.body}</div></DialogDescription>
					</DialogHeader>
					{pending?.typed && <Input autoFocus value={typed} onChange={e => set_typed(e.target.value)} placeholder={pending.typed} className="font-mono" />}
					<DialogFooter>
						<Button variant="outline" onClick={() => set_pending(null)} disabled={busy}>Cancel</Button>
						<Button
							variant={pending?.destructive ? 'destructive' : 'default'}
							disabled={busy || (!!pending?.typed && typed.trim().toLowerCase() !== pending.typed.toLowerCase())}
							onClick={() => void confirm()}
						>
							{busy ? 'Working…' : pending?.label}
						</Button>
					</DialogFooter>
				</DialogContent>
			</Dialog>
		</>
	);
}

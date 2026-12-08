'use client';

import { MoreHorizontalIcon } from 'lucide-react';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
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

export function UserActions({ user: u, self }: { user: AdminUser; self: boolean }) {
	const router = useRouter();
	const [pending, set_pending] = useState<Pending | null>(null);
	const [typed, set_typed] = useState('');
	const [busy, set_busy] = useState(false);
	const ask = (p: Pending) => { set_typed(''); set_pending(p); };
	const patch = (body: Record<string, unknown>) => () => admin(`/users/${u.id}`, { method: 'PATCH', body });

	const confirm = async () => {
		if (!pending) return;
		set_busy(true);
		try {
			await pending.run();
			toast.success(pending.done);
			set_pending(null);
			router.refresh();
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
					<DropdownMenuItem
						variant="destructive"
						disabled={self}
						onSelect={() => ask({
							title: `Delete ${u.username}`,
							body: <p>Deletes the account and all their personal data: library, playlists, uploads, sessions. This cannot be undone. Type <span className="font-mono">{u.email}</span> to confirm.</p>,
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

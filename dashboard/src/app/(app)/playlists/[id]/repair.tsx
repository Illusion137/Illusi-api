'use client';

import { useRouter } from 'next/navigation';
import { toast } from 'sonner';
import { ConfirmButton } from '@/components/kit/confirm';
import { admin } from '@/lib/client_api';

const COPY = {
	drop_dead_rules: { label: 'Drop dead rules', title: 'Drop rules that inherit nothing', body: 'Removes the rules that inherit a deleted playlist, the way the app removes a rule. Each removal is in the audit log and can be undone there.' },
	resync: { label: 'Resync', title: 'Make devices load this playlist again', body: 'Marks the playlist changed, so the owner’s devices pull it on their next sync, and drops the server’s cached resolution.' }
} as const;

export function RepairButton({ playlist_id, repair }: { playlist_id: string; repair: keyof typeof COPY }) {
	const router = useRouter();
	const c = COPY[repair];
	return (
		<ConfirmButton size="xs" variant="outline" title={c.title} confirm_label={c.label} preview={<p>{c.body}</p>} onConfirm={async () => {
			const r = await admin<{ changed: number }>(`/playlists/${playlist_id}/repair`, { method: 'POST', body: { repair } });
			toast.success(repair === 'resync' ? 'Marked for resync' : `Dropped ${r.changed} rule${r.changed === 1 ? '' : 's'}`);
			router.refresh();
		}}
		>
			{c.label}
		</ConfirmButton>
	);
}

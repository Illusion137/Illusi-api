'use client';

import { useRouter } from 'next/navigation';
import { ConfirmButton } from '@/components/kit/confirm';
import { admin } from '@/lib/client_api';
import { UserActions } from '../actions';
import type { AdminUser } from '../actions';

export function UserPageActions({ user, self }: { user: AdminUser; self: boolean }) {
	const router = useRouter();
	return <UserActions user={user} self={self} on_deleted={() => router.push('/users')} />;
}

export function RevokeSession({ user_id, family_id, device }: { user_id: string; family_id: string; device: string }) {
	const router = useRouter();
	return (
		<ConfirmButton size="xs" variant="ghost" destructive title={`Sign out ${device}`} confirm_label="Sign out" preview={<p>Ends this device&apos;s session: it has to sign in again. Other devices stay signed in.</p>} onConfirm={async () => {
			await admin(`/users/${user_id}/actions`, { method: 'POST', body: { action: 'revoke_session', session_family: family_id } });
			router.refresh();
		}}
		>
			Sign out
		</ConfirmButton>
	);
}

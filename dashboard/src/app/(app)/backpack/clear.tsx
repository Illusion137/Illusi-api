'use client';

import { useRouter } from 'next/navigation';
import { toast } from 'sonner';
import { ConfirmButton } from '@/components/kit/confirm';
import { admin } from '@/lib/client_api';

export function ClearBackpacked({ id, title }: { id: string; title: string }) {
	const router = useRouter();
	return (
		<ConfirmButton
			variant="ghost"
			size="sm"
			title="Clear backpacked flag"
			confirm_label="Clear"
			onConfirm={async () => {
				await admin(`/entities/tracks/${id}`, { method: 'PATCH', body: { backpacked: false } });
				toast.success('Cleared');
				router.refresh();
			}}
			preview={<p>Clear the backpacked flag on “{title}”. Clients will try to play it again; another failure backpacks it anew.</p>}
		>
			Clear
		</ConfirmButton>
	);
}

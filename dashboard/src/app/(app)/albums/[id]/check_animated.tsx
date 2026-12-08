'use client';

import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { admin } from '@/lib/client_api';

const RESULT: Record<string, string> = { found: 'Animated cover stored', none: 'Apple has no animated cover for it', missing: 'Apple Music doesn\'t know this album', failed: 'Lookup failed; see the error' };

export function CheckAnimated({ album_id, disabled }: { album_id: string; disabled: boolean }) {
	const router = useRouter();
	const [busy, set_busy] = useState(false);
	const run = async () => {
		set_busy(true);
		try {
			const { result } = await admin<{ result: string }>(`/albums/${album_id}/animated_artwork/check`, { method: 'POST' });
			(result === 'failed' ? toast.error : toast.success)(RESULT[result] ?? result);
			router.refresh();
		} catch (err) {
			toast.error((err as Error).message);
		} finally {
			set_busy(false);
		}
	};
	return (
		<Button size="sm" variant="outline" disabled={disabled || busy} onClick={() => void run()} title="Asks Apple now, one request per second like the background job">
			{busy ? 'Asking Apple…' : 'Look up now'}
		</Button>
	);
}

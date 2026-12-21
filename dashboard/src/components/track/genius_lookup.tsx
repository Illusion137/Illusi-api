'use client';

import { SearchIcon } from 'lucide-react';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { admin } from '@/lib/client_api';

const OUTCOMES: Record<string, string> = {
	stored: 'Stored lyrics from Genius',
	not_found: 'Not on Genius',
	rejected: 'Genius song didn\'t match the track (sent to review)',
	skipped: 'Genius is rate-limited or cooling down; try later',
	failed: 'Genius lookup failed (see the api logs)',
	pending: 'Still looking; it stores in the background'
};

/** Runs the server's Genius lookup for this track now (curl-impersonate, or the browser sidecar; 409 when server Genius is off). */
export function GeniusLookup({ track_id }: { track_id: string }) {
	const router = useRouter();
	const [busy, set_busy] = useState(false);
	const run = async () => {
		set_busy(true);
		try {
			const r = await admin<{ outcome: string }>(`/tracks/${track_id}/lyrics/genius`, { method: 'POST' });
			const message = OUTCOMES[r.outcome] ?? r.outcome;
			if (r.outcome === 'stored' || r.outcome === 'not_found') toast.success(message);
			else toast.warning(message);
			router.refresh();
		} catch (err) {
			toast.error((err as Error).message);
		} finally {
			set_busy(false);
		}
	};
	return <Button variant="ghost" size="xs" disabled={busy} onClick={() => void run()}><SearchIcon />{busy ? 'Genius…' : 'Genius'}</Button>;
}

'use client';

import { useRouter } from 'next/navigation';
import { useEffect, useRef } from 'react';
import { useLive } from '@/components/live/live_provider';

/** Re-renders the server page when `pick(status)` changes (e.g. a new backup finished). */
export function RefreshOnStatus({ pick }: { pick: 'backups' | 'review' | 'backpack' }) {
	const { status } = useLive();
	const router = useRouter();
	const key = !status
		? null
		: pick === 'backups'
			? `${status.backups.newest?.name}|${status.backups.last_run?.finished_at}`
			: pick === 'review'
				? JSON.stringify(status.queues.review)
				: String(status.queues.backpacked_tracks);
	const first = useRef(key);
	useEffect(() => {
		if (key !== null && first.current !== null && key !== first.current) router.refresh();
		first.current = key;
	}, [key, router]);
	return null;
}

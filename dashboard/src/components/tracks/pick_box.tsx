'use client';

import { Checkbox } from '@/components/ui/checkbox';
import type { TrackSummary } from '@/lib/types';
import { toggle_pick, useMergePicks } from './merge_store';

export function PickBox({ track }: { track: TrackSummary }) {
	const { tracks } = useMergePicks();
	return <Checkbox aria-label="Select for merging" checked={tracks.some(t => t.id === track.id)} onCheckedChange={v => toggle_pick(track, v === true)} />;
}

export function PickAll({ items }: { items: TrackSummary[] }) {
	const { tracks } = useMergePicks();
	const picked = items.filter(i => tracks.some(t => t.id === i.id)).length;
	return (
		<Checkbox
			aria-label="Select every result for merging"
			checked={picked === items.length ? true : picked > 0 ? 'indeterminate' : false}
			onCheckedChange={(v) => { for (const t of items) toggle_pick(t, v === true); }}
		/>
	);
}

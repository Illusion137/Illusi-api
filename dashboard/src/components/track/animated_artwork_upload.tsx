'use client';

import { Trash2Icon, UploadIcon } from 'lucide-react';
import { useRouter } from 'next/navigation';
import { useRef, useState } from 'react';
import { toast } from 'sonner';
import { ConfirmButton } from '@/components/kit/confirm';
import { Button } from '@/components/ui/button';
import { admin } from '@/lib/client_api';
import { track_length } from '@/lib/format_media';
import type { TrackAnimatedArtwork } from '@/lib/types';
import { is_synced_animated_artwork } from '@/components/entity/artwork';

const MAX_BYTES = 200 * 1024 * 1024;

/**
 * Uploads a video as the track's own animated artwork (replacing any earlier one). The API encodes it to H.264, which
 * can take a while for a long one.
 */
export function AnimatedArtworkUpload({ track_id, duration_ms, replacing }: { track_id: string; duration_ms: number | null; replacing: boolean }) {
	const router = useRouter();
	const input = useRef<HTMLInputElement>(null);
	const [busy, set_busy] = useState(false);
	const upload = async (file: File | undefined) => {
		if (!file) return;
		if (file.size > MAX_BYTES) {
			toast.error('That file is over 200 MB');
			return;
		}
		set_busy(true);
		const pending = toast.loading(`Uploading and encoding ${file.name}…`);
		try {
			const body = new FormData();
			body.set('file', file);
			const r = await admin<{ animated_artwork: TrackAnimatedArtwork }>(`/tracks/${track_id}/animated_artwork`, { method: 'PUT', body });
			const a = r.animated_artwork;
			const synced = is_synced_animated_artwork(a.duration_ms, duration_ms);
			toast.success(`Stored ${a.width ?? '?'}×${a.height ?? '?'}, ${track_length(a.duration_ms)}: ${synced ? 'plays in step with the track' : 'loops'}`, { id: pending });
			router.refresh();
		} catch (err) {
			toast.error((err as Error).message, { id: pending });
		} finally {
			set_busy(false);
			if (input.current) input.current.value = '';
		}
	};
	return (
		<>
			<input ref={input} type="file" accept="video/mp4,video/quicktime,video/webm,image/gif,.mp4,.mov,.m4v,.webm,.gif" className="hidden" onChange={e => void upload(e.target.files?.[0])} />
			<Button variant="ghost" size="xs" disabled={busy} onClick={() => input.current?.click()} title="MP4, MOV, WebM or GIF; one about as long as the track plays in step with it">
				<UploadIcon />{replacing ? 'Replace animated' : 'Upload animated'}
			</Button>
		</>
	);
}

export function RemoveAnimatedArtwork({ track_id }: { track_id: string }) {
	const router = useRouter();
	return (
		<ConfirmButton
			variant="ghost"
			size="icon-xs"
			aria-label="Remove animated artwork"
			title="Remove animated artwork"
			destructive
			confirm_label="Remove"
			preview={<p>The uploaded video is deleted, and the album&apos;s animated cover (if any) shows again.</p>}
			onConfirm={async () => {
				await admin(`/tracks/${track_id}/animated_artwork`, { method: 'DELETE' });
				toast.success('Animated artwork removed');
				router.refresh();
			}}
		>
			<Trash2Icon />
		</ConfirmButton>
	);
}

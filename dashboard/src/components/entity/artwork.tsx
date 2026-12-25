import { cn } from '@/lib/utils';
import type { AnimatedArtwork, Thumbnail, TrackAnimatedArtwork } from '@/lib/types';

/** The largest thumbnail no bigger than `size` px (or the largest there is). */
export function pick_thumbnail(thumbnails: Thumbnail[], size: number): Thumbnail | null {
	if (thumbnails.length === 0) return null;
	const sized = [...thumbnails].sort((a, b) => (b.width ?? 0) - (a.width ?? 0));
	return sized.find(t => (t.width ?? 0) <= size * 2) ?? sized.at(-1) ?? null;
}

export function animated_url(file_id: string): string {
	return `/api/stream/animated_artwork/${file_id}`;
}

/** A user's uploaded artwork (a track's or a playlist's), through the admin relay so private ones show too. */
export function uploaded_artwork_url(artwork_id: string): string {
	return `/api/admin/artwork/${encodeURIComponent(artwork_id)}`;
}

/**
 * Whether a track's animated artwork is about as long as the track, so the app plays it in step with the track like a
 * music video instead of looping it. Same rule as lib-origin's `is_synced_animated_artwork`.
 */
export function is_synced_animated_artwork(video_ms: number, track_ms: number | null | undefined): boolean {
	if (!track_ms || track_ms <= 0) return false;
	return Math.abs(video_ms - track_ms) <= Math.max(2_000, track_ms * 0.02);
}

export interface AnimatedShapeFile {
	file_id: string;
	width: number | null;
	height: number | null;
}

/** One animated cover shape (`square` or `tall`), looping muted video at its natural aspect ratio. */
export function AnimatedShape({
	label, file, width = 140, bg_color, rounded = 'rounded-md', className, labelClassName
}: {
	label: string;
	file: AnimatedShapeFile;
	width?: number;
	bg_color?: string | null;
	rounded?: string;
	className?: string;
	labelClassName?: string;
}) {
	const height = file.width && file.height ? Math.round((width * file.height) / file.width) : width;
	return (
		<a href={animated_url(file.file_id)} target="_blank" rel="noopener noreferrer" className={cn('group block', className)}>
			<video
				src={animated_url(file.file_id)}
				autoPlay
				muted
				loop
				playsInline
				className={cn('bg-muted object-cover', rounded)}
				style={{ width, height, background: bg_color ? `#${bg_color}` : undefined }}
			/>
			<div className={cn('mt-1 font-mono text-[11px] text-muted-foreground group-hover:text-foreground', labelClassName)}>
				{label} · {file.width ?? '?'}×{file.height ?? '?'}
			</div>
		</a>
	);
}

/**
 * Cover art, the way the app picks it: the track's own animated artwork, then the album's animated square cover (both
 * muted, looping), then a user's uploaded artwork, then the best thumbnail.
 */
export function Cover({ thumbnails, animated, track_animated, artwork_id, size, className, rounded = 'rounded-md' }: {
	thumbnails: Thumbnail[];
	animated?: AnimatedArtwork | null;
	track_animated?: TrackAnimatedArtwork | null;
	artwork_id?: string | null;
	size: number;
	className?: string;
	rounded?: string;
}) {
	const best = pick_thumbnail(thumbnails, size);
	const thumb = artwork_id ? { url: uploaded_artwork_url(artwork_id) } : best;
	const style = { width: size, height: size, background: animated?.bg_color ? `#${animated.bg_color}` : undefined };
	const video = track_animated?.file_id ?? animated?.square?.file_id;
	if (video) {
		return (
			<video
				src={animated_url(video)}
				poster={thumb?.url}
				autoPlay
				muted
				loop
				playsInline
				className={cn('shrink-0 bg-muted object-cover', rounded, className)}
				style={style}
			/>
		);
	}
	if (!thumb) return <div className={cn('grid shrink-0 place-items-center bg-muted text-[11px] text-muted-foreground', rounded, className)} style={style}>{size >= 64 ? 'no art' : null}</div>;
	// eslint-disable-next-line @next/next/no-img-element -- remote art from many hosts; no optimizer in front of it
	return <img src={thumb.url} alt="" width={size} height={size} loading="lazy" className={cn('shrink-0 bg-muted object-cover', rounded, className)} style={style} />;
}

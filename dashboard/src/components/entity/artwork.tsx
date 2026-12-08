import { cn } from '@/lib/utils';
import type { AnimatedArtwork, Thumbnail } from '@/lib/types';

/** The largest thumbnail no bigger than `size` px (or the largest there is). */
export function pick_thumbnail(thumbnails: Thumbnail[], size: number): Thumbnail | null {
	if (thumbnails.length === 0) return null;
	const sized = [...thumbnails].sort((a, b) => (b.width ?? 0) - (a.width ?? 0));
	return sized.find(t => (t.width ?? 0) <= size * 2) ?? sized.at(-1) ?? null;
}

export function animated_url(file_id: string): string {
	return `/api/stream/animated_artwork/${file_id}`;
}

/** Cover art: the animated square cover when there is one (muted, looping), else the best thumbnail. */
export function Cover({ thumbnails, animated, size, className, rounded = 'rounded-md' }: { thumbnails: Thumbnail[]; animated?: AnimatedArtwork | null; size: number; className?: string; rounded?: string }) {
	const thumb = pick_thumbnail(thumbnails, size);
	const style = { width: size, height: size, background: animated?.bg_color ? `#${animated.bg_color}` : undefined };
	if (animated?.square) {
		return (
			<video
				src={animated_url(animated.square.file_id)}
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

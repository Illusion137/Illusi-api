import { cn } from '@/lib/utils';

/** "illusi" in the dashboard's own face (the app's display font, with its heart dots, sits oddly beside Plex); the last letter carries the brand color. */
export function Wordmark({ className }: { className?: string }) {
	return (
		<span className={cn('font-sans font-semibold leading-none tracking-[-0.03em] text-foreground', className)} aria-label="Illusi">
			illus<span className="text-brand">i</span>
		</span>
	);
}

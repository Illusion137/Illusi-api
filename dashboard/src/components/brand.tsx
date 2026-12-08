import { cn } from '@/lib/utils';

/** "illusi" in the app's own display face; the dot of the last i carries the brand gradient. */
export function Wordmark({ className }: { className?: string }) {
	return (
		<span className={cn('font-brand leading-none tracking-tight text-foreground', className)} aria-label="Illusi">
			illus<span className="bg-gradient-to-b from-brand-2 to-brand bg-clip-text text-transparent">i</span>
		</span>
	);
}

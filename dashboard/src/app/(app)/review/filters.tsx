'use client';

import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Switch } from '@/components/ui/switch';

export const REVIEW_KINDS = ['FIELD_CONFLICT', 'SERVICE_ID_CONFLICT', 'LYRICS_PARSE_FAILURE', 'GENIUS_MATCH_REJECTED', 'AUTO_MERGE', 'AUTO_SPLIT'] as const;
export const kind_label = (k: string) => k.toLowerCase().replaceAll('_', ' ');

export function ReviewFilters({ status, kind, sort, show_auto }: { status: string; kind: string; sort: string; show_auto: boolean }) {
	const router = useRouter();
	const pathname = usePathname();
	const params = useSearchParams();
	const set = (changes: Record<string, string | null>) => {
		const next = new URLSearchParams(params);
		next.delete('page');
		for (const [k, v] of Object.entries(changes)) {
			if (v) next.set(k, v);
			else next.delete(k);
		}
		router.push(`${pathname}?${next}`);
	};
	return (
		<div className="mb-4 flex flex-wrap items-center gap-2">
			<Select value={status} onValueChange={v => set({ status: v === 'OPEN' ? null : v })}>
				<SelectTrigger size="sm" className="w-[120px]"><SelectValue /></SelectTrigger>
				<SelectContent>
					<SelectItem value="OPEN">Open</SelectItem>
					<SelectItem value="APPLIED">Applied</SelectItem>
					<SelectItem value="DISMISSED">Dismissed</SelectItem>
				</SelectContent>
			</Select>
			<Select value={kind || 'all'} onValueChange={v => set({ kind: v === 'all' ? null : v })}>
				<SelectTrigger size="sm" className="w-[190px]"><SelectValue /></SelectTrigger>
				<SelectContent>
					<SelectItem value="all">All kinds</SelectItem>
					{REVIEW_KINDS.map(k => <SelectItem key={k} value={k}>{kind_label(k)}</SelectItem>)}
				</SelectContent>
			</Select>
			<Select value={sort} onValueChange={v => set({ sort: v === 'newest' ? null : v })}>
				<SelectTrigger size="sm" className="w-[150px]"><SelectValue /></SelectTrigger>
				<SelectContent>
					<SelectItem value="newest">Newest first</SelectItem>
					<SelectItem value="oldest">Oldest first</SelectItem>
					<SelectItem value="occurrences">Most reported</SelectItem>
				</SelectContent>
			</Select>
			<label className="flex items-center gap-2 px-1 text-muted-foreground" title="Merges and splits reconciliation already made on its own only need acknowledging">
				<Switch size="sm" checked={show_auto || !!kind} disabled={!!kind} onCheckedChange={v => set({ auto: v ? '1' : null })} />
				Automatic merges &amp; splits
			</label>
			<span className="ml-auto hidden text-[12px] text-muted-foreground md:block">
				<Kbd>j</Kbd> <Kbd>k</Kbd> move · <Kbd>a</Kbd> apply · <Kbd>d</Kbd> dismiss
			</span>
		</div>
	);
}

export function Kbd({ children }: { children: React.ReactNode }) {
	return <kbd className="rounded border bg-muted px-1 font-mono text-[11px] text-foreground">{children}</kbd>;
}

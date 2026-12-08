'use client';

import { usePathname, useSearchParams } from 'next/navigation';
import Link from 'next/link';
import { Button } from '@/components/ui/button';

/** Previous/next links that keep the rest of the URL's query. */
export function Pager({ page, has_more, total, limit }: { page: number; has_more: boolean; total?: number; limit?: number }) {
	const pathname = usePathname();
	const params = useSearchParams();
	if (page <= 1 && !has_more) return null;
	const href = (p: number) => {
		const next = new URLSearchParams(params);
		if (p <= 1) next.delete('page');
		else next.set('page', String(p));
		return `${pathname}?${next}`;
	};
	const pages = total && limit ? Math.max(1, Math.ceil(total / limit)) : null;
	return (
		<div className="mt-4 flex items-center justify-center gap-3">
			<Button asChild variant="outline" size="sm" disabled={page <= 1} className={page <= 1 ? 'pointer-events-none opacity-50' : ''}>
				<Link href={href(page - 1)} scroll>Previous</Link>
			</Button>
			<span className="font-mono text-[12px] text-muted-foreground">{page}{pages ? ` / ${pages}` : ''}</span>
			<Button asChild variant="outline" size="sm" className={!has_more ? 'pointer-events-none opacity-50' : ''}>
				<Link href={href(page + 1)} scroll>Next</Link>
			</Button>
		</div>
	);
}

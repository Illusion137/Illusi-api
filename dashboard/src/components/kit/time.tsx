'use client';

import { useEffect, useState } from 'react';
import { ago, datetime } from '@/lib/format';

/** "3m ago" that keeps counting, with the exact time on hover. */
export function Ago({ value, className }: { value: string | number | Date | null | undefined; className?: string }) {
	const [now, set_now] = useState(() => Date.now());
	useEffect(() => {
		const t = setInterval(() => set_now(Date.now()), 15_000);
		return () => clearInterval(t);
	}, []);
	if (value == null) return <span className="text-muted-foreground">—</span>;
	return <time dateTime={new Date(value).toISOString()} title={datetime(value)} className={className} suppressHydrationWarning>{ago(value, now)}</time>;
}

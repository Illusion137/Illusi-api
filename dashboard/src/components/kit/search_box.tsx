'use client';

import { SearchIcon } from 'lucide-react';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { useState } from 'react';
import { Input } from '@/components/ui/input';
import { cn } from '@/lib/utils';

/** A search field bound to `?q=` (or `param`); Enter searches. */
export function SearchBox({ placeholder, param = 'q', className, autoFocus }: { placeholder: string; param?: string; className?: string; autoFocus?: boolean }) {
	const router = useRouter();
	const pathname = usePathname();
	const params = useSearchParams();
	const [value, set_value] = useState(params.get(param) ?? '');
	const submit = () => {
		const next = new URLSearchParams(params);
		next.delete('page');
		if (value.trim()) next.set(param, value.trim());
		else next.delete(param);
		router.push(`${pathname}?${next}`);
	};
	return (
		<div className={cn('relative', className)}>
			<SearchIcon className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground" />
			<Input
				value={value}
				autoFocus={autoFocus}
				placeholder={placeholder}
				onChange={e => set_value(e.target.value)}
				onKeyDown={(e) => { if (e.key === 'Enter') submit(); }}
				className="pl-8"
			/>
		</div>
	);
}

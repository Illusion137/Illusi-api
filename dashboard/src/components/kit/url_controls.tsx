'use client';

import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { useState } from 'react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Switch } from '@/components/ui/switch';
import { cn } from '@/lib/utils';

function useSetParams() {
	const router = useRouter();
	const pathname = usePathname();
	const params = useSearchParams();
	return {
		params,
		set: (changes: Record<string, string | null>) => {
			const next = new URLSearchParams(params);
			next.delete('page');
			next.delete('before_id');
			for (const [k, v] of Object.entries(changes)) {
				if (v) next.set(k, v);
				else next.delete(k);
			}
			router.push(`${pathname}?${next}`);
		}
	};
}

/** A select bound to `?name=`; the first option is the default and leaves the parameter out. */
export function UrlSelect({ name, options, className }: { name: string; options: [string, string][]; className?: string }) {
	const { params, set } = useSetParams();
	const value = params.get(name) ?? options[0][0];
	return (
		<Select value={value} onValueChange={v => set({ [name]: v === options[0][0] ? null : v })}>
			<SelectTrigger size="sm" className={cn('w-[160px]', className)}><SelectValue /></SelectTrigger>
			<SelectContent>{options.map(([v, label]) => <SelectItem key={v} value={v}>{label}</SelectItem>)}</SelectContent>
		</Select>
	);
}

export function UrlSwitch({ name, label, title }: { name: string; label: string; title?: string }) {
	const { params, set } = useSetParams();
	return (
		<label className="flex items-center gap-2 px-1 text-muted-foreground" title={title}>
			<Switch size="sm" checked={params.get(name) === '1'} onCheckedChange={v => set({ [name]: v ? '1' : null })} />
			{label}
		</label>
	);
}

/** Text inputs bound to query parameters, applied together with Enter or the button. */
export function UrlFields({ fields }: { fields: { name: string; placeholder: string; width?: string; mono?: boolean }[] }) {
	const { params, set } = useSetParams();
	const [draft, set_draft] = useState(() => Object.fromEntries(fields.map(f => [f.name, params.get(f.name) ?? ''])));
	const apply = () => set(Object.fromEntries(fields.map(f => [f.name, draft[f.name].trim() || null])));
	return (
		<>
			{fields.map(f => (
				<Input
					key={f.name}
					value={draft[f.name]}
					placeholder={f.placeholder}
					onChange={e => set_draft({ ...draft, [f.name]: e.target.value })}
					onKeyDown={(e) => { if (e.key === 'Enter') apply(); }}
					className={cn('h-7', f.width ?? 'w-[180px]', f.mono && 'font-mono text-[12px]')}
				/>
			))}
			<Button size="sm" variant="secondary" onClick={apply}>Apply</Button>
		</>
	);
}

'use client';

import { useRouter } from 'next/navigation';
import { useEffect, useRef, useState } from 'react';
import { toast } from 'sonner';
import { Command, CommandDialog, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList, CommandShortcut } from '@/components/ui/command';
import { admin } from '@/lib/client_api';
import { match_href } from '@/lib/routes';
import { sign_out } from '@/lib/server/auth_actions';
import { set_theme } from '@/lib/server/prefs_actions';
import { NAV } from './nav';

interface Match { kind: string; id: string; label: string; detail: string | null }
interface Resolved { parsed: { type: string }; matches: Match[] }

const is_typing = (target: EventTarget | null) => target instanceof HTMLElement && (target.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName));

/**
 * ⌘K: pages, actions, and anything the API can resolve (names, ids, service links, ISRCs, request ids). Pasting
 * outside a field opens it with the pasted text, and goes straight to the result when there is exactly one.
 */
export function CommandPalette() {
	const router = useRouter();
	const [open, set_open] = useState(false);
	const [q, set_q] = useState('');
	const [results, set_results] = useState<{ q: string; data: Resolved } | null>(null);
	const seq = useRef(0);

	const lookup = (text: string, jump: boolean) => {
		const mine = ++seq.current;
		admin<Resolved>('/resolve', { query: { q: text } }).then((data) => {
			if (mine !== seq.current) return;
			set_results({ q: text, data });
			if (jump && data.parsed.type !== 'text' && data.matches.length === 1) {
				set_open(false);
				toast(`Opened ${data.matches[0].kind} “${data.matches[0].label}”`);
				router.push(match_href(data.matches[0]));
			}
		}, () => undefined);
	};

	useEffect(() => {
		const onkey = (e: KeyboardEvent) => {
			if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
				e.preventDefault();
				set_open(o => !o);
			} else if (e.key === '/' && !is_typing(e.target) && !e.metaKey && !e.ctrlKey) {
				e.preventDefault();
				set_open(true);
			}
		};
		const onpaste = (e: ClipboardEvent) => {
			if (is_typing(e.target)) return;
			const text = e.clipboardData?.getData('text')?.trim();
			if (!text || text.length > 2048) return;
			e.preventDefault();
			set_q(text);
			set_open(true);
			lookup(text, true);
		};
		window.addEventListener('keydown', onkey);
		window.addEventListener('paste', onpaste);
		return () => {
			window.removeEventListener('keydown', onkey);
			window.removeEventListener('paste', onpaste);
		};
		// eslint-disable-next-line react-hooks/exhaustive-deps -- listeners read the latest state through setters
	}, []);

	useEffect(() => {
		const text = q.trim();
		if (text.length < 2) return;
		const t = setTimeout(() => lookup(text, false), 180);
		return () => clearTimeout(t);
		// eslint-disable-next-line react-hooks/exhaustive-deps -- debounced on the query alone
	}, [q]);

	const go = (href: string) => {
		set_open(false);
		router.push(href);
	};
	const needle = q.trim().toLowerCase();
	const pages = NAV.flatMap(g => g.items.map(i => ({ ...i, group: g.label }))).filter(p => !needle || p.label.toLowerCase().includes(needle));
	const matches = needle.length >= 2 && results?.q === q.trim() ? results.data.matches : [];
	const actions = [
		{ label: 'Switch theme', run: () => { const light = !document.documentElement.classList.contains('light'); document.documentElement.classList.toggle('light', light); void set_theme(light ? 'light' : 'dark'); set_open(false); } },
		{ label: 'Sign out', run: () => void sign_out() }
	].filter(a => !needle || a.label.toLowerCase().includes(needle));

	return (
		<CommandDialog open={open} onOpenChange={(o) => { set_open(o); if (!o) set_q(''); }} title="Go to" description="Search pages, entities and ids, or paste a link" className="sm:max-w-[600px]">
			<Command shouldFilter={false}>
				<CommandInput value={q} onValueChange={set_q} placeholder="Search, or paste a link, ISRC, id or request id…" />
				<CommandList className="max-h-[420px]">
					<CommandEmpty>{needle.length >= 2 && results?.q !== q.trim() ? 'Searching…' : 'Nothing found.'}</CommandEmpty>
					{matches.length > 0 && (
						<CommandGroup heading="Results">
							{matches.map(m => (
								<CommandItem key={`${m.kind}${m.id}`} value={`${m.kind}${m.id}`} onSelect={() => go(match_href(m))}>
									<span className="w-14 shrink-0 text-[11px] text-muted-foreground">{m.kind}</span>
									<span className="truncate">{m.label}</span>
									{m.detail && <span className="truncate text-[12px] text-muted-foreground">{m.detail}</span>}
								</CommandItem>
							))}
						</CommandGroup>
					)}
					{pages.length > 0 && (
						<CommandGroup heading="Pages">
							{pages.map(p => (
								<CommandItem key={p.href} value={`page${p.href}`} onSelect={() => go(p.href)}>
									{p.label}
									<CommandShortcut>{p.group}</CommandShortcut>
								</CommandItem>
							))}
						</CommandGroup>
					)}
					{actions.length > 0 && (
						<CommandGroup heading="Actions">
							{actions.map(a => <CommandItem key={a.label} value={`action${a.label}`} onSelect={a.run}>{a.label}</CommandItem>)}
						</CommandGroup>
					)}
				</CommandList>
			</Command>
		</CommandDialog>
	);
}

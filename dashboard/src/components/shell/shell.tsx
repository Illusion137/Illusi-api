'use client';

import { MenuIcon, MoonIcon, SunIcon } from 'lucide-react';
import { useState, useTransition } from 'react';
import type { ReactNode } from 'react';
import { useLive } from '@/components/live/live_provider';
import { Button } from '@/components/ui/button';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger } from '@/components/ui/dropdown-menu';
import { Sheet, SheetContent, SheetTitle, SheetTrigger } from '@/components/ui/sheet';
import { sign_out } from '@/lib/server/auth_actions';
import { set_theme } from '@/lib/server/prefs_actions';
import { cn } from '@/lib/utils';
import { CommandPalette } from './palette';
import { SidebarBrand, SidebarNav } from './sidebar';
import type { NavBadges } from './sidebar';

interface User { id: string; email: string; username: string | null }

export function Shell({ user, children }: { user: User; children: ReactNode }) {
	const { status } = useLive();
	const [menu_open, set_menu_open] = useState(false);
	const badges: NavBadges = status
		? {
				review: { count: Object.values(status.queues.review).reduce((a, b) => a + b, 0) },
				backpack: { count: status.queues.backpacked_tracks },
				backups: { alert: !status.backups.ok }
			}
		: {};

	return (
		<div className="flex min-h-svh">
			<aside className="sticky top-0 hidden h-svh w-[216px] shrink-0 flex-col border-r border-sidebar-border bg-sidebar md:flex">
				<SidebarBrand />
				<SearchHint />
				<div className="flex-1 overflow-y-auto"><SidebarNav badges={badges} /></div>
				<SidebarFooter user={user} />
			</aside>
			<div className="flex min-w-0 flex-1 flex-col">
				<header className="sticky top-0 z-30 flex h-11 items-center gap-2 border-b bg-background/85 px-4 backdrop-blur md:hidden">
					<Sheet open={menu_open} onOpenChange={set_menu_open}>
						<SheetTrigger asChild>
							<Button variant="ghost" size="icon" aria-label="Menu"><MenuIcon /></Button>
						</SheetTrigger>
						<SheetContent side="left" className="w-[260px] bg-sidebar p-0">
							<SheetTitle className="sr-only">Navigation</SheetTitle>
							<SidebarBrand />
							<SidebarNav badges={badges} onNavigate={() => set_menu_open(false)} />
							<SidebarFooter user={user} />
						</SheetContent>
					</Sheet>
					<Button variant="outline" size="sm" className="ml-auto text-muted-foreground" onClick={() => window.dispatchEvent(new KeyboardEvent('keydown', { key: 'k', metaKey: true }))}>Search</Button>
					<ConnectionDot />
				</header>
				<main className="min-w-0 flex-1 px-4 pb-16 pt-5 md:px-8 md:pt-7">{children}</main>
			</div>
			<CommandPalette />
		</div>
	);
}

function SearchHint() {
	return (
		<button
			type="button"
			onClick={() => window.dispatchEvent(new KeyboardEvent('keydown', { key: 'k', metaKey: true }))}
			className="mx-3 mt-4 flex h-7 items-center gap-2 rounded-md border bg-background/40 px-2 text-left text-muted-foreground hover:text-foreground"
		>
			<span className="flex-1">Search or paste…</span>
			<kbd className="font-mono text-[11px]">⌘K</kbd>
		</button>
	);
}

function ConnectionDot() {
	const { connection } = useLive();
	const label = connection === 'live' ? 'Live' : connection === 'connecting' ? 'Reconnecting' : 'Offline';
	return (
		<span className="flex items-center gap-1.5 text-[11px] text-muted-foreground" title={`Event stream: ${label.toLowerCase()}`}>
			<span className={cn('size-1.5 rounded-full', connection === 'live' ? 'bg-success' : connection === 'connecting' ? 'bg-warning animate-pulse' : 'bg-destructive')} />
			{label}
		</span>
	);
}

function SidebarFooter({ user }: { user: User }) {
	const [pending, start] = useTransition();
	const toggle_theme = () => {
		const light = !document.documentElement.classList.contains('light');
		document.documentElement.classList.toggle('light', light);
		start(() => set_theme(light ? 'light' : 'dark'));
	};
	return (
		<div className="flex items-center gap-1 border-t border-sidebar-border px-3 py-2.5">
			<DropdownMenu>
				<DropdownMenuTrigger className="flex min-w-0 flex-1 items-center gap-2 rounded-md px-2 py-1 text-left hover:bg-sidebar-accent">
					<span className="grid size-6 shrink-0 place-items-center rounded-full bg-secondary font-medium uppercase text-secondary-foreground">
						{(user.username ?? user.email)[0]}
					</span>
					<span className="truncate text-sidebar-foreground/80">{user.username ?? user.email}</span>
				</DropdownMenuTrigger>
				<DropdownMenuContent side="top" align="start" className="w-56">
					<DropdownMenuLabel className="truncate font-normal text-muted-foreground">{user.email}</DropdownMenuLabel>
					<DropdownMenuSeparator />
					<DropdownMenuItem onSelect={() => void sign_out()}>Sign out</DropdownMenuItem>
				</DropdownMenuContent>
			</DropdownMenu>
			<div className="hidden md:block"><ConnectionDot /></div>
			<Button variant="ghost" size="icon-sm" onClick={toggle_theme} disabled={pending} aria-label="Switch theme">
				<SunIcon className="light:hidden" />
				<MoonIcon className="hidden light:block" />
			</Button>
		</div>
	);
}

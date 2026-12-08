'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { Wordmark } from '@/components/brand';
import { cn } from '@/lib/utils';
import { NAV } from './nav';

export function is_active(pathname: string, href: string) {
	return href === '/' ? pathname === '/' : pathname === href || pathname.startsWith(`${href}/`);
}

/** Counts shown next to a page's name (open review items, backpacked tracks); `alert` marks something wrong. */
export type NavBadges = Partial<Record<string, { count?: number; alert?: boolean }>>;

export function SidebarNav({ badges, onNavigate }: { badges: NavBadges; onNavigate?: () => void }) {
	const pathname = usePathname();
	return (
		<nav className="flex flex-col gap-5 px-3 py-4">
			{NAV.map(group => (
				<div key={group.label}>
					<div className="px-2 pb-1.5 text-[11px] font-medium text-muted-foreground/70">{group.label}</div>
					<ul className="space-y-px">
						{group.items.map((item) => {
							const active = is_active(pathname, item.href);
							const badge = badges[item.key];
							return (
								<li key={item.href}>
									<Link
										href={item.href}
										onClick={onNavigate}
										className={cn(
											'group relative flex h-7 items-center gap-2 rounded-md px-2 text-sidebar-foreground/80 transition-colors hover:bg-sidebar-accent hover:text-sidebar-foreground',
											active && 'bg-sidebar-accent text-sidebar-foreground'
										)}
									>
										{active && <span className="absolute inset-y-1.5 -left-3 w-0.5 rounded-full bg-brand" aria-hidden />}
										<span className="flex-1 truncate">{item.label}</span>
										{badge?.alert && <span className="size-1.5 rounded-full bg-destructive" aria-label="needs attention" />}
										{!!badge?.count && <span className="font-mono text-[11px] tabular-nums text-muted-foreground">{badge.count.toLocaleString()}</span>}
									</Link>
								</li>
							);
						})}
					</ul>
				</div>
			))}
		</nav>
	);
}

export function SidebarBrand() {
	return (
		<Link href="/" className="flex items-baseline gap-1.5 px-5 pt-5">
			<Wordmark className="text-[22px]" />
			<span className="font-mono text-[10px] uppercase tracking-[0.2em] text-muted-foreground">admin</span>
		</Link>
	);
}

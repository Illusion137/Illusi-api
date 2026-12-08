import type { Metadata } from 'next';
import Link from 'next/link';
import { Empty, Mark, Mono, PageHeader } from '@/components/kit/kit';
import { Pager } from '@/components/kit/pager';
import { SearchBox } from '@/components/kit/search_box';
import { Ago } from '@/components/kit/time';
import { UrlSelect } from '@/components/kit/url_controls';
import { api, require_session } from '@/lib/server/api';
import type { Paged } from '@/lib/types';
import { UserActions } from './actions';
import type { AdminUser } from './actions';

export const metadata: Metadata = { title: 'Users' };

export default async function UsersPage({ searchParams }: PageProps<'/users'>) {
	const sp = await searchParams;
	const one = (k: string) => (typeof sp[k] === 'string' ? sp[k] : undefined);
	const page = Math.max(1, Number(one('page') ?? 1) || 1);
	const [session, data] = await Promise.all([
		require_session(),
		api<Paged<AdminUser>>('/admin/users', { query: { q: one('q'), role: one('role'), page, limit: 50 } })
	]);
	return (
		<>
			<PageHeader title="Users" meta={`${data.total.toLocaleString()} total`} />
			<div className="mb-4 flex flex-wrap items-center gap-2">
				<SearchBox placeholder="Email, username or id" className="w-full max-w-[320px]" />
				<UrlSelect name="role" options={[['', 'All roles'], ['ADMIN', 'Admins'], ['USER', 'Users']]} className="w-[130px]" />
			</div>
			<div className="overflow-hidden rounded-lg border bg-card">
				{data.items.length === 0
					? <Empty>No users found.</Empty>
					: (
							<div className="overflow-x-auto">
								<table className="w-full">
									<thead className="text-left text-[12px] text-muted-foreground">
										<tr className="border-b">
											<th className="px-4 py-2 font-normal">User</th>
											<th className="px-2 py-2 font-normal">Email</th>
											<th className="px-2 py-2 text-right font-normal">Sessions</th>
											<th className="px-2 py-2 font-normal">Last seen</th>
											<th className="px-2 py-2 font-normal">Joined</th>
											<th className="px-4 py-2" />
										</tr>
									</thead>
									<tbody>
										{data.items.map(u => (
											<tr key={u.id} className="border-b last:border-0 hover:bg-accent/40">
												<td className="px-4 py-2">
													<Link href={`/users/${u.id}`} className="font-medium hover:underline">{u.username}</Link>
													{u.role === 'ADMIN' && <span className="ml-2 text-[11px] font-medium text-brand">admin</span>}
													{u.id === session.user.id && <span className="ml-1 text-[11px] text-muted-foreground">(you)</span>}
													<div><Mono className="text-muted-foreground">{u.id}</Mono></div>
												</td>
												<td className="px-2 py-2">
													{u.email}
													{!u.email_verified_at && <span className="ml-2"><Mark tone="warn">unverified</Mark></span>}
												</td>
												<td className="px-2 py-2 text-right tabular-nums">{u.active_sessions}</td>
												<td className="whitespace-nowrap px-2 py-2 text-muted-foreground"><Ago value={u.last_seen_at} /></td>
												<td className="whitespace-nowrap px-2 py-2 text-muted-foreground"><Ago value={u.created_at} /></td>
												<td className="px-4 py-2 text-right"><UserActions user={u} self={u.id === session.user.id} /></td>
											</tr>
										))}
									</tbody>
								</table>
							</div>
						)}
			</div>
			<Pager page={page} has_more={data.has_more} total={data.total} limit={data.limit} />
		</>
	);
}

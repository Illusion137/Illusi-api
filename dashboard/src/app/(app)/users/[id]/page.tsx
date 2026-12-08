import type { Metadata } from 'next';
import Link from 'next/link';
import { DailyStack } from '@/components/charts/daily_stack';
import { Empty, KV, Mark, Mono, PageHeader, Panel, StatTile } from '@/components/kit/kit';
import { Ago } from '@/components/kit/time';
import { api, require_session } from '@/lib/server/api';
import { cn } from '@/lib/utils';
import type { AdminUser } from '../actions';
import { RevokeSession, UserPageActions } from './client';

export const metadata: Metadata = { title: 'User' };

interface Overview {
	user: { id: string; username: string; email: string; role: 'ADMIN' | 'USER'; email_verified_at: string | null; created_at: string; modified_at: string; avatar_id: string | null; public_imports: boolean; signup_ip_prefix: string | null };
	counts: { library: number; deleted_library: number; playlists: number; plays: number; uploads: number; sessions: number; contributions: number; searches: number };
	sessions: { id: string; family_id: string; device_name: string | null; created_at: string; last_used_at: string | null; expires_at: string; revoked_at: string | null; active: boolean }[];
	library_weeks: { week: string; added: number }[];
	plays_days: { day: string; plays: number }[];
	top_tracks: { id: string; title: string; artists: string | null; plays: number }[];
	playlists: { id: string; title: string; pinned: boolean; archived: boolean; public: boolean; deleted: boolean; modified_at: string; own_tracks: number; inherits_playlists: number; inherits_searches: number }[];
	uploads: { id: number; track_id: string; title: string; quality: string | null; resource_id: string; created_at: string }[];
	exports: { id: string; status: string; size: number | null; created_at: string; finished_at: string | null; error: string | null }[];
	contributions: { id: number; source: string; received_at: string; entities: number }[];
	requests: { days: string[]; total: number; rate_limited: number; server_errors: number; items: { time: string; method: string; route: string; path: string; status: number; duration_ms: number; request_id: string }[] } | null;
}

const DAY = 86_400_000;

function fill(days: number, step_days: number, rows: Map<string, number>, key: string) {
	const out: ({ day: string } & Record<string, number | string>)[] = [];
	const now = Date.now();
	for (let i = days - 1; i >= 0; i--) {
		const day = new Date(now - i * step_days * DAY);
		if (step_days === 7) day.setUTCDate(day.getUTCDate() - ((day.getUTCDay() + 6) % 7)); // Monday, like date_trunc('week')
		const iso = day.toISOString().slice(0, 10);
		out.push({ day: iso, [key]: rows.get(iso) ?? 0 });
	}
	return out;
}

export default async function UserPage({ params }: PageProps<'/users/[id]'>) {
	const { id } = await params;
	const [session, o] = await Promise.all([require_session(), api<Overview>(`/admin/users/${id}/overview`)]);
	const u = o.user;
	const live = o.sessions.filter(s => s.active);
	const last_seen = o.sessions.map(s => s.last_used_at).filter(Boolean).sort().at(-1) ?? null;
	const admin_user: AdminUser = { id: u.id, username: u.username, email: u.email, role: u.role, email_verified_at: u.email_verified_at, created_at: u.created_at, active_sessions: live.length, last_seen_at: last_seen };
	const plays = fill(60, 1, new Map(o.plays_days.map(d => [d.day, d.plays])), 'plays');
	const weeks = fill(26, 7, new Map(o.library_weeks.map(w => [w.week, w.added])), 'added');

	return (
		<>
			<PageHeader
				title={<span className="flex items-center gap-2">{u.username}{u.role === 'ADMIN' && <span className="text-[12px] font-medium text-brand">admin</span>}</span>}
				meta={<>{u.email} {u.email_verified_at ? <Mark tone="ok">verified</Mark> : <Mark tone="warn">unverified</Mark>}</>}
				actions={<UserPageActions user={admin_user} self={u.id === session.user.id} />}
			/>
			<div className="mb-4 grid gap-2 sm:grid-cols-3 xl:grid-cols-6">
				<StatTile label="Library" value={o.counts.library.toLocaleString()} sub={o.counts.deleted_library ? `${o.counts.deleted_library.toLocaleString()} removed` : 'tracks'} />
				<StatTile label="Playlists" value={o.counts.playlists.toLocaleString()} />
				<StatTile label="Plays" value={o.counts.plays.toLocaleString()} sub={`${plays.reduce((a, d) => a + Number(d.plays), 0).toLocaleString()} in 60 days`} />
				<StatTile label="Uploads" value={o.counts.uploads.toLocaleString()} sub="media files" />
				<StatTile label="Contributions" value={o.counts.contributions.toLocaleString()} sub="catalog pushes" />
				<StatTile label="Devices" value={live.length} sub={last_seen ? <>seen <Ago value={last_seen} /></> : 'never seen'} />
			</div>
			<div className="mb-4 grid items-start gap-4 xl:grid-cols-2">
				<Panel title="Plays per day (60 days)"><DailyStack days={plays} series={[{ key: 'plays', label: 'Plays', color: 'var(--chart-1)' }]} unit="count" height={120} /></Panel>
				<Panel title="Library additions per week (26 weeks)"><DailyStack days={weeks} series={[{ key: 'added', label: 'Tracks added', color: 'var(--chart-3)' }]} unit="count" per="week" height={120} /></Panel>
			</div>
			<div className="mb-4 grid items-start gap-4 xl:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_minmax(0,1fr)]">
				<Panel title="Account">
					<KV rows={[
						['Id', <Mono key="id">{u.id}</Mono>],
						['Joined', <Ago key="j" value={u.created_at} />],
						['Signed up from', u.signup_ip_prefix ? <Mono key="ip">{u.signup_ip_prefix}</Mono> : null],
						['Public imports', u.public_imports ? 'yes' : 'no'],
						['Avatar', u.avatar_id ? 'set' : 'none'],
						['Recent searches', o.counts.searches.toLocaleString()]
					]}
					/>
				</Panel>
				<Panel title="Top tracks (30 days)" flush>
					{o.top_tracks.length === 0
						? <Empty>No plays.</Empty>
						: (
								<table className="w-full text-[13px]">
									<tbody>
										{o.top_tracks.map(t => (
											<tr key={t.id} className="border-b last:border-0">
												<td className="px-4 py-1.5"><Link href={`/tracks/${t.id}`} className="hover:underline">{t.title}</Link><div className="truncate text-[12px] text-muted-foreground">{t.artists}</div></td>
												<td className="px-4 py-1.5 text-right tabular-nums">{t.plays}</td>
											</tr>
										))}
									</tbody>
								</table>
							)}
				</Panel>
				<Panel title={`Devices (${live.length} signed in)`} flush>
					{o.sessions.length === 0
						? <Empty>Never signed in.</Empty>
						: (
								<table className="w-full text-[13px]">
									<tbody>
										{o.sessions.map((s) => {
											const { active } = s;
											return (
												<tr key={s.id} className={cn('border-b last:border-0', !active && 'text-muted-foreground')}>
													<td className="px-4 py-1.5">
														{s.device_name ?? 'Unnamed device'}
														<div className="text-[12px] text-muted-foreground">since <Ago value={s.created_at} />{s.last_used_at && <> · used <Ago value={s.last_used_at} /></>}</div>
													</td>
													<td className="px-4 py-1.5 text-right">{active ? <RevokeSession user_id={u.id} family_id={s.family_id} device={s.device_name ?? 'this device'} /> : <span className="text-[12px]">{s.revoked_at ? 'signed out' : 'expired'}</span>}</td>
												</tr>
											);
										})}
									</tbody>
								</table>
							)}
				</Panel>
			</div>
			<Panel title={`Playlists (${o.playlists.length})`} flush className="mb-4">
				{o.playlists.length === 0
					? <Empty>No playlists.</Empty>
					: (
							<div className="max-h-[420px] overflow-auto">
								<table className="w-full text-[13px]">
									<tbody>
										{o.playlists.map(p => (
											<tr key={p.id} className={cn('border-b last:border-0 hover:bg-accent/40', p.deleted && 'text-muted-foreground line-through')}>
												<td className="px-4 py-1.5"><Link href={`/playlists/${p.id}`} className="hover:underline">{p.title}</Link>{p.pinned && <span className="ml-2 text-[11px] text-muted-foreground">pinned</span>}{p.archived && <span className="ml-2 text-[11px] text-muted-foreground">archived</span>}{p.public && <span className="ml-2 text-[11px] text-brand">public</span>}</td>
												<td className="px-2 py-1.5 text-right whitespace-nowrap tabular-nums">{p.own_tracks.toLocaleString()} <span className="text-[11px] text-muted-foreground">tracks</span></td>
												<td className="px-2 py-1.5 text-right whitespace-nowrap text-[12px] text-muted-foreground">{p.inherits_playlists + p.inherits_searches ? `${p.inherits_playlists + p.inherits_searches} rules` : ''}</td>
												<td className="px-4 py-1.5 text-right whitespace-nowrap text-muted-foreground"><Ago value={p.modified_at} /></td>
											</tr>
										))}
									</tbody>
								</table>
							</div>
						)}
			</Panel>
			<Panel
				title="Requests (last two days of API logs)"
				flush
				className="mb-4"
				aside={o.requests && <span className="text-[12px] text-muted-foreground">{o.requests.total.toLocaleString()} total · {o.requests.rate_limited ? <span className="text-warning">{o.requests.rate_limited} rate-limited</span> : '0 rate-limited'} · {o.requests.server_errors ? <span className="text-destructive">{o.requests.server_errors} server errors</span> : '0 server errors'}</span>}
			>
				{!o.requests
					? <Empty>File logging is off (LOG_DIR).</Empty>
					: o.requests.items.length === 0
						? <Empty>No requests.</Empty>
						: (
								<div className="max-h-[420px] overflow-auto">
									<table className="w-full text-[12px]">
										<tbody className="font-mono">
											{o.requests.items.map(r => (
												<tr key={r.request_id} className="border-b last:border-0 hover:bg-accent/40">
													<td className="px-4 py-1 whitespace-nowrap text-muted-foreground"><Ago value={r.time} /></td>
													<td className={cn('px-2 py-1 tabular-nums', r.status >= 500 ? 'text-destructive' : r.status === 429 ? 'text-warning' : r.status >= 400 ? 'text-muted-foreground' : '')}>{r.status}</td>
													<td className="px-2 py-1">{r.method} {r.route}</td>
													<td className="px-2 py-1 text-right tabular-nums text-muted-foreground">{r.duration_ms} ms</td>
													<td className="px-4 py-1 text-right"><Link href={`/logs/trace/${r.request_id}`} className="font-sans text-brand hover:underline">trace</Link></td>
												</tr>
											))}
										</tbody>
									</table>
								</div>
							)}
			</Panel>
			<div className="grid items-start gap-4 xl:grid-cols-3">
				<Panel title={`Uploads (${o.counts.uploads.toLocaleString()})`} flush>
					{o.uploads.length === 0
						? <Empty>No uploads.</Empty>
						: o.uploads.map(m => (
								<div key={m.id} className="flex items-center gap-2 border-b px-4 py-1.5 text-[13px] last:border-0">
									<Link href={`/tracks/${m.track_id}`} className="truncate hover:underline">{m.title}</Link>
									<span className="ml-auto shrink-0 text-[12px] text-muted-foreground">{m.quality ?? ''} <Ago value={m.created_at} /></span>
								</div>
							))}
				</Panel>
				<Panel title="Data exports" flush>
					{o.exports.length === 0
						? <Empty>None.</Empty>
						: o.exports.map(e => (
								<div key={e.id} className="flex items-center gap-2 border-b px-4 py-1.5 text-[13px] last:border-0">
									<Mark tone={e.status === 'READY' ? 'ok' : e.status === 'FAILED' ? 'bad' : e.status === 'EXPIRED' ? 'idle' : 'warn'}>{e.status.toLowerCase()}</Mark>
									{e.error && <span className="truncate text-[12px] text-destructive">{e.error}</span>}
									<span className="ml-auto text-[12px] text-muted-foreground"><Ago value={e.created_at} /></span>
								</div>
							))}
				</Panel>
				<Panel title="Contributions" flush>
					{o.contributions.length === 0
						? <Empty>None.</Empty>
						: o.contributions.map(c => (
								<div key={c.id} className="flex items-center gap-2 border-b px-4 py-1.5 text-[13px] last:border-0">
									<span>{c.source}</span><span className="text-[12px] text-muted-foreground">{c.entities} entities</span>
									<span className="ml-auto text-[12px] text-muted-foreground"><Ago value={c.received_at} /></span>
								</div>
							))}
				</Panel>
			</div>
		</>
	);
}

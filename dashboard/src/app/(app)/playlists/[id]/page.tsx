import type { Metadata } from 'next';
import Link from 'next/link';
import { Empty, KV, Mark, Mono, PageHeader, Panel } from '@/components/kit/kit';
import { Ago } from '@/components/kit/time';
import { uploaded_artwork_url } from '@/components/entity/artwork';
import { api } from '@/lib/server/api';
import { cn } from '@/lib/utils';
import { RepairButton } from './repair';

export const metadata: Metadata = { title: 'Playlist' };

interface Detail {
	playlist: { id: string; title: string; description: string | null; user_id: string; username: string; email: string; pinned: boolean; archived: boolean; public: boolean; deleted: boolean; sort_mode: string | null; artwork_id: string | null; artwork_edited_at: string | null; created_at: string; modified_at: string };
	rules: { kind: 'playlist' | 'search'; id: number; ref_id: string | null; ref_title: string | null; ref_deleted: boolean; ref_owner_differs: boolean; query: string | null; mode: string | null; deleted: boolean }[];
	own_tracks: { id: string; title: string; artists: string | null; added_at: string }[];
	inherited_by: { id: string; title: string; deleted: boolean }[];
	resolved: { id: string; title: string; artists: string; from_rules: boolean }[] | null;
	resolved_total: number | null;
	resolve_error: string | null;
	problems: { kind: string; message: string; repair: 'drop_dead_rules' | null }[];
}

export default async function PlaylistPage({ params }: PageProps<'/playlists/[id]'>) {
	const { id } = await params;
	const d = await api<Detail>(`/admin/playlists/${id}`);
	const p = d.playlist;
	const live_rules = d.rules.filter(r => !r.deleted);
	return (
		<>
			<PageHeader
				title={<span className={cn(p.deleted && 'line-through')}>{p.title}</span>}
				meta={<>by <Link href={`/users/${p.user_id}`} className="hover:underline">{p.username}</Link>{p.deleted && <> · <Mark tone="bad">deleted</Mark></>}</>}
				actions={!p.deleted && <RepairButton playlist_id={p.id} repair="resync" />}
			/>
			{d.problems.length > 0 && (
				<div className="mb-4 space-y-2">
					{d.problems.map(pr => (
						<div key={pr.kind} className={cn('flex items-center gap-3 rounded-lg border px-4 py-2 text-[13px]', pr.repair ? 'border-warning/50 bg-warning/5' : 'bg-card')}>
							<Mark tone={pr.repair ? 'warn' : 'idle'}>{pr.message}</Mark>
							{pr.repair && <span className="ml-auto"><RepairButton playlist_id={p.id} repair={pr.repair} /></span>}
						</div>
					))}
				</div>
			)}
			<div className="mb-4 grid items-start gap-4 xl:grid-cols-[minmax(0,1fr)_minmax(0,2fr)]">
				<div className="space-y-4">
					<Panel title="Playlist">
						{p.artwork_id && (
							<a href={uploaded_artwork_url(p.artwork_id)} target="_blank" rel="noopener noreferrer" className="group mb-3 inline-block" title="Uploaded by the owner">
								{/* eslint-disable-next-line @next/next/no-img-element -- served by the API through the relay */}
								<img src={uploaded_artwork_url(p.artwork_id)} alt="" className="size-32 rounded-md border object-cover group-hover:border-brand" />
								<div className="mt-0.5 font-mono text-[10px] text-brand">uploaded{p.artwork_edited_at && <> · <Ago value={p.artwork_edited_at} /></>}</div>
							</a>
						)}
						<KV rows={[
							['Id', <Mono key="id">{p.id}</Mono>],
							['Description', p.description],
							['Flags', [p.pinned && 'pinned', p.archived && 'archived', p.public && 'public'].filter(Boolean).join(', ') || 'none'],
							['Sort', p.sort_mode],
							['Created', <Ago key="c" value={p.created_at} />],
							['Changed', <Ago key="m" value={p.modified_at} />]
						]}
						/>
					</Panel>
					<Panel title={`Inheritance rules (${live_rules.length})`} flush>
						{d.rules.length === 0
							? <Empty>No rules: only its own tracks.</Empty>
							: d.rules.map(r => (
									<div key={`${r.kind}-${r.id}`} className={cn('border-b px-4 py-2 text-[13px] last:border-0', r.deleted && 'text-muted-foreground line-through')}>
										<div className="flex items-center gap-2">
											<span className="text-[11px] text-muted-foreground uppercase">{r.kind}</span>
											{r.kind === 'playlist'
												? r.ref_id && <Link href={`/playlists/${r.ref_id}`} className="hover:underline">{r.ref_title ?? <Mono>{r.ref_id}</Mono>}</Link>
												: <Mono>{r.query || '(empty search: whole library)'}</Mono>}
											{r.mode && <span className="ml-auto text-[12px] text-muted-foreground">{r.mode.toLowerCase()}</span>}
										</div>
										{!r.deleted && r.kind === 'playlist' && (r.ref_deleted || r.ref_owner_differs) && <div className="text-[12px] text-warning">{r.ref_deleted ? 'points at a deleted playlist' : 'points at another user’s playlist'}</div>}
									</div>
								))}
					</Panel>
					<Panel title={`Inherited by (${d.inherited_by.length})`} flush>
						{d.inherited_by.length === 0
							? <Empty>No other playlist inherits this one.</Empty>
							: d.inherited_by.map(b => (
									<div key={b.id} className={cn('border-b px-4 py-1.5 text-[13px] last:border-0', b.deleted && 'text-muted-foreground line-through')}><Link href={`/playlists/${b.id}`} className="hover:underline">{b.title}</Link></div>
								))}
					</Panel>
				</div>
				<Panel
					title={d.resolved_total == null ? 'Resolved tracks' : `Resolved tracks (${d.resolved_total.toLocaleString()}: ${d.own_tracks.length.toLocaleString()} own, ${(d.resolved_total - (d.resolved?.filter(t => !t.from_rules).length ?? 0)).toLocaleString()} from rules)`}
					aside={<span className="text-[12px] text-muted-foreground">as the app resolves it for the owner</span>}
					flush
				>
					{d.resolve_error
						? <div className="px-4 py-3 text-[13px] text-destructive">Couldn’t resolve: {d.resolve_error}</div>
						: !d.resolved
								? <Empty>Deleted playlists aren’t resolved.</Empty>
								: d.resolved.length === 0
									? <Empty>Empty.</Empty>
									: (
											<div className="max-h-[70vh] overflow-auto">
												<table className="w-full text-[13px]">
													<tbody>
														{d.resolved.map((t, i) => (
															<tr key={`${t.id}-${i}`} className="border-b last:border-0 hover:bg-accent/40">
																<td className="w-10 px-4 py-1 text-right text-[12px] text-muted-foreground tabular-nums">{i + 1}</td>
																<td className="px-2 py-1"><Link href={`/tracks/${t.id}`} className="hover:underline">{t.title}</Link><div className="truncate text-[12px] text-muted-foreground">{t.artists}</div></td>
																<td className="px-4 py-1 text-right text-[11px] text-muted-foreground">{t.from_rules ? 'from rules' : 'own'}</td>
															</tr>
														))}
													</tbody>
												</table>
												{(d.resolved_total ?? 0) > d.resolved.length && <p className="px-4 py-2 text-[12px] text-muted-foreground">First {d.resolved.length.toLocaleString()} shown.</p>}
											</div>
										)}
				</Panel>
			</div>
		</>
	);
}

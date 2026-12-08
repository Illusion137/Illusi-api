'use client';

import { useRouter } from 'next/navigation';
import { useCallback, useEffect, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { toast } from 'sonner';
import { EntityRef, JsonView, ServiceIds, short_id } from '@/components/entity/entity';
import { Empty, Mark, Mono } from '@/components/kit/kit';
import { Pager } from '@/components/kit/pager';
import { Ago } from '@/components/kit/time';
import { Button } from '@/components/ui/button';
import { Textarea } from '@/components/ui/textarea';
import { admin } from '@/lib/client_api';
import { cn } from '@/lib/utils';
import type { EntityContext, PlanStep, Proposal, ReviewItem } from '@/lib/types';
import { kind_label } from './filters';

type Sids = Record<string, Record<string, unknown>>;

function default_proposal(kind: string, proposals: Proposal[]): number {
	if (proposals.length === 0) return -1;
	if (kind === 'SERVICE_ID_CONFLICT') return proposals.length - 1;
	let best = 0;
	for (let i = 1; i < proposals.length; i++) if ((proposals[i].occurrences ?? 0) > (proposals[best].occurrences ?? 0)) best = i;
	return best;
}

const is_typing = (target: EventTarget | null) => target instanceof HTMLElement && (target.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName));

export function ReviewQueue({ items, sids, page, has_more, total, limit }: { items: ReviewItem[]; sids: Sids; page: number; has_more: boolean; total: number; limit: number }) {
	const router = useRouter();
	const [focus, set_focus] = useState(0);
	const [done, set_done] = useState<Set<number>>(new Set());
	const actions = useRef(new Map<number, { apply: () => void; dismiss: () => void }>());
	const visible = items.filter(i => !done.has(i.id));

	const resolved = useCallback((id: number) => {
		set_done(prev => new Set(prev).add(id));
		router.refresh();
	}, [router]);

	useEffect(() => {
		const onkey = (e: KeyboardEvent) => {
			if (e.metaKey || e.ctrlKey || e.altKey || is_typing(e.target)) return;
			const current = visible[Math.min(focus, visible.length - 1)];
			if (e.key === 'j') set_focus(f => Math.min(f + 1, visible.length - 1));
			else if (e.key === 'k') set_focus(f => Math.max(f - 1, 0));
			else if (e.key === 'a' && current) actions.current.get(current.id)?.apply();
			else if (e.key === 'd' && current) actions.current.get(current.id)?.dismiss();
			else return;
			e.preventDefault();
		};
		window.addEventListener('keydown', onkey);
		return () => window.removeEventListener('keydown', onkey);
	}, [focus, visible]);

	useEffect(() => {
		const current = visible[Math.min(focus, visible.length - 1)];
		if (current) document.getElementById(`review-${current.id}`)?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
	}, [focus, visible]);

	if (visible.length === 0) return <div className="rounded-lg border bg-card"><Empty>Nothing to review.</Empty></div>;
	return (
		<>
			<div className="space-y-3">
				{visible.map((item, i) => (
					<ReviewCard
						key={item.id}
						item={item}
						sids={sids}
						focused={i === Math.min(focus, visible.length - 1)}
						onFocus={() => set_focus(i)}
						onResolved={() => resolved(item.id)}
						register={(a) => { if (a) actions.current.set(item.id, a); else actions.current.delete(item.id); }}
					/>
				))}
			</div>
			<Pager page={page} has_more={has_more} total={total} limit={limit} />
		</>
	);
}

function ReviewCard({ item, sids, focused, onFocus, onResolved, register }: {
	item: ReviewItem; sids: Sids; focused: boolean; onFocus: () => void; onResolved: () => void;
	register: (a: { apply: () => void; dismiss: () => void } | null) => void;
}) {
	const proposals = item.proposed_values ?? [];
	const open = item.status === 'OPEN';
	const is_conflict = item.kind === 'SERVICE_ID_CONFLICT';
	const is_auto = item.kind.startsWith('AUTO_');
	const appliable = open && (is_conflict || !!item.field);
	const [selected, set_selected] = useState(() => default_proposal(item.kind, proposals));
	const [custom, set_custom] = useState('');
	const [busy, set_busy] = useState<'apply' | 'dismiss' | null>(null);

	const contexts = new Map<string, EntityContext>();
	for (const c of [item.context, ...(item.group ?? [])]) if (c) contexts.set(c.redirected_to ?? c.entity_id, c).set(c.entity_id, c);
	const ref = (id: string | undefined) => {
		if (!id) return <span className="text-muted-foreground">?</span>;
		const c = contexts.get(id);
		return c ? <EntityRef kind={c.kind} id={c.redirected_to ?? c.entity_id} label={c.entity?.title ?? c.entity?.name} /> : <Mono>{short_id(id)}</Mono>;
	};

	const run = useCallback(async (what: 'apply' | 'dismiss') => {
		if (busy || !open || (what === 'apply' && !appliable)) return;
		set_busy(what);
		try {
			if (what === 'apply') {
				let body: Record<string, unknown> = {};
				if (custom.trim()) {
					let value: unknown = custom;
					try { value = JSON.parse(custom); } catch { /* plain text */ }
					body = { value };
				} else if (selected >= 0) body = { proposal_index: selected };
				await admin(`/review/${item.id}/apply`, { method: 'POST', body });
				toast.success(`#${item.id} applied`);
			} else {
				await admin(`/review/${item.id}/dismiss`, { method: 'POST' });
				toast.success(`#${item.id} ${is_auto ? 'acknowledged' : 'dismissed'}`);
			}
			onResolved();
		} catch (err) {
			toast.error((err as Error).message);
			set_busy(null);
		}
	}, [busy, open, appliable, custom, selected, item.id, is_auto, onResolved]);

	useEffect(() => {
		register({ apply: () => void run('apply'), dismiss: () => void run('dismiss') });
		return () => register(null);
	}, [register, run]);

	const entities = [...new Map([item.context, ...(item.group ?? [])].filter((c): c is EntityContext => !!c).map(c => [c.redirected_to ?? c.entity_id, c])).values()];

	return (
		<article
			id={`review-${item.id}`}
			onMouseDown={onFocus}
			className={cn('rounded-lg border bg-card transition-[box-shadow,border-color]', focused && 'border-brand/60 shadow-[0_0_0_1px_var(--brand)]')}
		>
			<header className="flex flex-wrap items-center gap-x-3 gap-y-1 border-b px-4 py-2.5">
				<Mark tone={is_conflict ? 'warn' : is_auto ? 'idle' : 'ok'}>{kind_label(item.kind)}</Mark>
				{item.context && <EntityRef kind={item.context.kind} id={item.context.redirected_to ?? item.context.entity_id} label={item.context.entity?.title ?? item.context.entity?.name} from={item.context.redirected_to ? item.context.entity_id : null} />}
				{item.field && <code className="rounded bg-muted px-1.5 font-mono text-[12px]">{item.field}</code>}
				<span className="ml-auto whitespace-nowrap text-[12px] text-muted-foreground">
					#{item.id} · {item.occurrences}× · <Ago value={item.created_at} />
					{!open && <> · {item.status.toLowerCase()}</>}
				</span>
			</header>
			<div className="space-y-4 px-4 py-3">
				{item.field && (
					<Section title="Current value"><JsonView value={item.current_value} /></Section>
				)}
				{proposals.length > 0 && (
					<Section title={is_conflict ? 'Proposed plans' : is_auto ? 'What happened' : 'Proposals'}>
						<div className="space-y-1.5">
							{proposals.map((p, i) => {
								const chosen = i === selected && !custom.trim();
								return (
									<label key={i} className={cn('flex gap-3 rounded-md border px-3 py-2', appliable && 'cursor-pointer hover:bg-accent/40', chosen && appliable && 'border-brand/50 bg-brand/5')}>
										{appliable && <input type="radio" className="mt-1 accent-[var(--brand)]" name={`p-${item.id}`} checked={chosen} onChange={() => { set_selected(i); set_custom(''); }} />}
										<div className="min-w-0 flex-1 space-y-1.5">
											{p.occurrences !== undefined && (
												<div className="text-[12px] text-muted-foreground">
													{p.occurrences} report{p.occurrences === 1 ? '' : 's'} · {p.source_user_ids?.length ?? 0} user{p.source_user_ids?.length === 1 ? '' : 's'}
												</div>
											)}
											{is_conflict && p.plan?.steps
												? p.plan.steps.map((s, j) => <PlanStepView key={j} step={s} ref_={ref} />)
												: <JsonView value={p.value} />}
											{p.evidence !== undefined && (
												<details>
													<summary className="cursor-pointer text-[12px] text-muted-foreground">Evidence</summary>
													<JsonView value={p.evidence} className="mt-1" />
												</details>
											)}
										</div>
									</label>
								);
							})}
						</div>
					</Section>
				)}
				{item.field && appliable && (
					<Textarea
						rows={2}
						value={custom}
						onChange={e => set_custom(e.target.value)}
						placeholder="Or type a value to apply instead (JSON or plain text)"
						className="font-mono text-[12px]"
					/>
				)}
				{is_conflict && !!item.conflicts?.length && (
					<Section title="Service id conflicts">
						<div className="overflow-x-auto rounded-md border">
							<table className="w-full text-[12px]">
								<thead className="text-left text-muted-foreground">
									<tr className="border-b">{['Column', 'Existing', 'Incoming', 'On', 'Other', 'Source', 'Status'].map(h => <th key={h} className="px-3 py-1.5 font-normal">{h}</th>)}</tr>
								</thead>
								<tbody>
									{item.conflicts.map(c => (
										<tr key={c.id} className="border-b last:border-0">
											<td className="px-3 py-1.5"><Mono>{c.column}</Mono></td>
											<td className="px-3 py-1.5"><Mono>{c.existing_value ?? '—'}</Mono></td>
											<td className="px-3 py-1.5"><Mono>{c.incoming_value}</Mono></td>
											<td className="px-3 py-1.5">{ref(c.illusi_id)}</td>
											<td className="px-3 py-1.5">{c.other_illusi_id ? ref(c.other_illusi_id) : '—'}</td>
											<td className="px-3 py-1.5">{c.source}</td>
											<td className="px-3 py-1.5">{c.status.toLowerCase()}</td>
										</tr>
									))}
								</tbody>
							</table>
						</div>
					</Section>
				)}
				{entities.length > 0 && (is_conflict || is_auto || entities.length > 1) && (
					<Section title="Service ids">
						<div className="divide-y rounded-md border">
							{entities.map((c) => {
								const id = c.redirected_to ?? c.entity_id;
								return (
									<div key={id} className="grid gap-1.5 px-3 py-2 md:grid-cols-[minmax(0,260px)_1fr] md:gap-4">
										<EntityRef kind={c.kind} id={id} label={c.entity?.title ?? c.entity?.name} />
										<ServiceIds ids={sids[id] ?? c.service_ids} kind={c.kind} />
									</div>
								);
							})}
						</div>
					</Section>
				)}
				<details>
					<summary className="cursor-pointer text-[12px] text-muted-foreground">Raw item</summary>
					<JsonView value={{ details: item.details, context: item.context, group: item.group }} className="mt-1" />
				</details>
			</div>
			{open && (
				<footer className="flex items-center gap-2 border-t px-4 py-2.5">
					<Button size="sm" disabled={!appliable || busy !== null} onClick={() => void run('apply')}>
						{busy === 'apply' ? 'Applying…' : is_conflict ? 'Apply plan' : 'Apply'}
					</Button>
					<Button size="sm" variant="outline" disabled={busy !== null} onClick={() => void run('dismiss')}>
						{busy === 'dismiss' ? '…' : is_auto ? 'Acknowledge' : 'Dismiss'}
					</Button>
				</footer>
			)}
		</article>
	);
}

function Section({ title, children }: { title: string; children: ReactNode }) {
	return (
		<section>
			<h3 className="mb-1.5 text-[12px] font-medium text-muted-foreground">{title}</h3>
			{children}
		</section>
	);
}

function PlanStepView({ step: s, ref_ }: { step: PlanStep; ref_: (id: string | undefined) => ReactNode }) {
	const values = s.values ? <code className="rounded bg-muted px-1 font-mono text-[12px]">{Object.entries(s.values).map(([k, v]) => `${k}=${String(v)}`).join(', ')}</code> : null;
	const verb = (t: string) => <span className="mr-1.5 inline-block w-11 font-mono text-[11px] uppercase tracking-wide text-brand">{t}</span>;
	return (
		<div className="flex flex-wrap items-baseline gap-x-1.5 gap-y-1">
			{s.type === 'merge' && <>{verb('merge')}{ref_(s.loser)} <span className="text-muted-foreground">into</span> {ref_(s.survivor)}</>}
			{s.type === 'move' && <>{verb('move')}{values} <span className="text-muted-foreground">from</span> {ref_(s.from)} <span className="text-muted-foreground">to</span> {ref_(s.to)}</>}
			{s.type === 'split' && (
				<>
					{verb('split')}{values} <span className="text-muted-foreground">off</span> {ref_(s.from)} <span className="text-muted-foreground">into a new</span>
					{s.new_entity ? <span className="font-medium">{s.new_entity.kind} “{s.new_entity.title}”</span> : 'entity'}
				</>
			)}
			{!!s.reasons?.length && <span className="text-[11px] text-muted-foreground">({s.reasons.join(', ').replaceAll('_', ' ')})</span>}
		</div>
	);
}

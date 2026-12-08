import type { Metadata } from 'next';
import Link from 'next/link';
import { JsonView } from '@/components/entity/entity';
import { Empty, KV, Mark, Mono, PageHeader, Panel } from '@/components/kit/kit';
import { api } from '@/lib/server/api';
import { issues_for_request, sentry_configured } from '@/lib/server/sentry';
import type { SentryIssue } from '@/lib/server/sentry';
import { cn } from '@/lib/utils';

export const metadata: Metadata = { title: 'Request trace' };

interface TraceLine { service: string; day: string; line: number; entry: Record<string, unknown> }
interface Trace { request_id: string; access: Record<string, unknown> | null; lines: TraceLine[] }

const LEVEL_TONE: Record<string, string> = { error: 'text-destructive', warn: 'text-warning', debug: 'text-muted-foreground' };

/** One request on one timeline: its access line, everything it logged, and the Sentry issues it raised. */
export default async function TracePage({ params }: PageProps<'/logs/trace/[id]'>) {
	const { id } = await params;
	const [trace, issues] = await Promise.all([
		api<Trace>(`/admin/logs/trace/${encodeURIComponent(id)}`),
		issues_for_request(id).catch((err: unknown) => (err as Error).message)
	]);
	const a = trace.access;
	const start = trace.lines[0] ? Date.parse(String(trace.lines[0].entry.time)) : 0;
	const status = Number(a?.status ?? 0);
	return (
		<>
			<nav className="mb-2 text-[13px] text-muted-foreground"><Link href="/logs" className="hover:underline">Logs</Link> / trace</nav>
			<PageHeader title={a ? <><Mono className="text-[20px]">{String(a.method)}</Mono> {String(a.route ?? a.path)}</> : 'Request'} meta={<Mono>{id}</Mono>} />
			<div className="grid items-start gap-4 xl:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]">
				<Panel title={`Timeline (${trace.lines.length} lines)`} flush>
					{trace.lines.length === 0
						? <Empty>No log lines with this request id in the last two days.</Empty>
						: (
								<table className="w-full text-[13px]">
									<tbody>
										{trace.lines.map(l => (
											<tr key={`${l.service}:${l.day}:${l.line}`} className="border-b align-top last:border-0">
												<td className="py-1.5 pl-4 font-mono text-[11px] whitespace-nowrap text-muted-foreground">+{Date.parse(String(l.entry.time)) - start} ms</td>
												<td className={cn('px-2 py-1.5 whitespace-nowrap', LEVEL_TONE[String(l.entry.level)])}>{String(l.entry.level)}</td>
												<td className="px-2 py-1.5 whitespace-nowrap text-muted-foreground">{String(l.entry.scope)}</td>
												<td className="w-full px-2 py-1.5 pr-4">
													{l.entry.scope === 'access'
														? <span>{String(l.entry.method)} {String(l.entry.path)} → {String(l.entry.status)} in {String(l.entry.duration_ms)} ms{l.entry.aborted ? ' (client went away)' : ''}</span>
														: <span className="break-all">{String(l.entry.msg ?? '')}</span>}
													{(l.entry.data !== undefined || l.entry.err !== undefined) && (
														<details className="mt-1">
															<summary className="cursor-pointer text-[12px] text-muted-foreground">data</summary>
															<JsonView value={{ data: l.entry.data, err: l.entry.err }} className="mt-1" />
														</details>
													)}
												</td>
											</tr>
										))}
									</tbody>
								</table>
							)}
				</Panel>
				<div className="space-y-4">
					{a && (
						<Panel title="Request" aside={<Mark tone={status >= 500 ? 'bad' : status >= 400 ? 'warn' : 'ok'}>{status}</Mark>}>
							<KV rows={[
								['When', new Date(String(a.time)).toLocaleString()],
								['Duration', `${String(a.duration_ms)} ms`],
								['Bytes', a.bytes != null ? Number(a.bytes).toLocaleString() : '—'],
								['User', typeof a.user_id === 'string' ? <Link href={`/users/${a.user_id}`} className="font-mono text-[12px] hover:underline">{a.user_id.slice(0, 8)}</Link> : '—'],
								['Host', String(a.host ?? '—')],
								['IP', <Mono key="ip">{String(a.ip ?? '—')}</Mono>]
							]}
							/>
						</Panel>
					)}
					<Panel title="Sentry">
						{!sentry_configured()
							? <p className="text-muted-foreground">Not configured (SENTRY_AUTH_TOKEN, SENTRY_ORG, SENTRY_PROJECT).</p>
							: typeof issues === 'string'
								? <p className="text-destructive">{issues}</p>
								: !issues?.length
									? <p className="text-muted-foreground">No issue tagged with this request.</p>
									: issues.map((i: SentryIssue) => <a key={i.id} href={i.permalink} target="_blank" rel="noopener noreferrer" className="block py-1 hover:underline"><Mono>{i.shortId}</Mono> {i.title}</a>)}
					</Panel>
				</div>
			</div>
		</>
	);
}

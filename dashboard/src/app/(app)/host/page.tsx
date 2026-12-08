import type { Metadata } from 'next';
import { PageHeader } from '@/components/kit/kit';
import { agent, agent_configured } from '@/lib/server/agent';
import type { AgentRun } from '@/lib/server/agent';
import { require_session } from '@/lib/server/api';
import { jwt_sub } from '@/lib/server/session';
import { HostView } from './host_view';
import type { Container } from './host_view';

export const metadata: Metadata = { title: 'Host' };

/** `docker … --format '{{json .}}'` prints one object per line. */
function json_lines(text: string | undefined): Record<string, string>[] {
	return (text ?? '').split('\n').flatMap((l) => {
		try {
			return l.trim() ? [JSON.parse(l) as Record<string, string>] : [];
		} catch {
			return [];
		}
	});
}

export default async function HostPage() {
	const session = await require_session();
	const admin = jwt_sub(session.access_token) ?? '';
	if (!agent_configured()) {
		return (
			<>
				<PageHeader title="Host" />
				<p className="max-w-[640px] text-muted-foreground">The host agent isn&apos;t configured: set AGENT_SOCKET and AGENT_KEY on the dashboard and run illusi-agent on the VPS (scripts/preinstall.sh installs it).</p>
			</>
		);
	}
	const read = (op: string) => agent<AgentRun>('POST', '/runs', admin, { op, args: {} });
	const [info, history, ps, stats, list] = await Promise.all([
		agent<{ current_tag: string | null; previous_tag: string | null }>('GET', '/ops', admin),
		agent<{ runs: AgentRun[] }>('GET', '/runs', admin),
		read('docker-ps'),
		read('docker-stats').catch(() => null),
		read('backup-list').catch(() => null)
	]);
	const usage = new Map(json_lines(stats?.output).map(s => [s.Name, s]));
	const containers: Container[] = json_lines(ps.output).map((c) => {
		const s = usage.get(c.Names);
		const service = /com\.docker\.compose\.service=([^,]+)/u.exec(c.Labels ?? '')?.[1] ?? null;
		return { id: c.ID, name: c.Names, service, image: c.Image, state: c.State, status: c.Status, cpu: s?.CPUPerc ?? null, mem: s?.MemUsage ?? null, mem_perc: s?.MemPerc ?? null, net: s?.NetIO ?? null, block: s?.BlockIO ?? null };
	}).sort((a, b) => (a.service ?? a.name).localeCompare(b.service ?? b.name));
	const dumps = [...new Set([...(list?.output ?? '').matchAll(/illusi-[\w.-]+?\.dump(?:\.gpg)?/gu)].map(m => m[0]))].sort().reverse();
	return (
		<>
			<PageHeader title="Host" meta={`${containers.filter(c => c.state === 'running').length} of ${containers.length} containers running`} />
			<HostView containers={containers} runs={history.runs} current_tag={info.current_tag} previous_tag={info.previous_tag} dumps={dumps} />
		</>
	);
}

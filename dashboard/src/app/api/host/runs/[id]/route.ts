import { cookies } from 'next/headers';
import type { NextRequest } from 'next/server';
import { AgentError, agent } from '@/lib/server/agent';
import type { AgentRun } from '@/lib/server/agent';
import { SESSION_COOKIE, jwt_sub, unseal_session } from '@/lib/server/session';

export const dynamic = 'force-dynamic';

/** A run's state and its output from `offset` on (the page polls this while it runs). */
export async function GET(request: NextRequest, { params }: RouteContext<'/api/host/runs/[id]'>) {
	const session = await unseal_session((await cookies()).get(SESSION_COOKIE)?.value);
	const admin = session && jwt_sub(session.access_token);
	if (!admin) return Response.json({ error: 'signed out' }, { status: 401 });
	const { id } = await params;
	if (!/^[0-9a-f]{16}$/u.test(id)) return Response.json({ error: 'bad run id' }, { status: 400 });
	const offset = Math.max(0, Number(request.nextUrl.searchParams.get('offset')) || 0);
	try {
		return Response.json(await agent<AgentRun>('GET', `/runs/${id}?offset=${offset}`, admin), { headers: { 'cache-control': 'no-store' } });
	} catch (err) {
		const e = err instanceof AgentError ? err : new AgentError(500, (err as Error).message);
		return Response.json({ error: e.message }, { status: e.status });
	}
}

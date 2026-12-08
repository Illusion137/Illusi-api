import { cookies } from 'next/headers';
import type { NextRequest } from 'next/server';
import { AgentError, agent } from '@/lib/server/agent';
import type { AgentRun } from '@/lib/server/agent';
import { env } from '@/lib/server/env';
import { SESSION_COOKIE, jwt_sub, unseal_session } from '@/lib/server/session';

export const dynamic = 'force-dynamic';

/** Records a host operation in the API's audit log as the admin; failing means the admin may not (any more). */
async function audit(token: string, body: { op: string; args: unknown; run_id: string | null; outcome: string }) {
	const res = await fetch(`${env.ILLUSI_API_URL}/admin/audit/host`, {
		method: 'POST',
		headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
		body: JSON.stringify(body),
		cache: 'no-store',
		signal: AbortSignal.timeout(10_000)
	});
	return res.ok;
}

/**
 * Starts a host operation. The API must accept the audit entry first (so only a current admin gets through, and
 * every attempt is on record); then the agent runs it. Same-origin only.
 */
export async function POST(request: NextRequest) {
	const session = await unseal_session((await cookies()).get(SESSION_COOKIE)?.value);
	if (!session) return Response.json({ error: 'signed out' }, { status: 401 });
	if (request.headers.get('origin') !== request.nextUrl.origin) return Response.json({ error: 'cross-origin request refused' }, { status: 403 });
	const admin = jwt_sub(session.access_token);
	if (!admin) return Response.json({ error: 'signed out' }, { status: 401 });
	let body: { op?: unknown; args?: unknown };
	try {
		body = await request.json() as typeof body;
	} catch {
		return Response.json({ error: 'body must be JSON' }, { status: 400 });
	}
	if (typeof body.op !== 'string' || !/^[a-z-]{1,32}$/u.test(body.op)) return Response.json({ error: 'bad op' }, { status: 400 });
	const args = body.args && typeof body.args === 'object' && !Array.isArray(body.args) ? body.args : {};
	if (!await audit(session.access_token, { op: body.op, args, run_id: null, outcome: 'requested' })) {
		return Response.json({ error: 'not allowed' }, { status: 403 });
	}
	try {
		const run = await agent<AgentRun>('POST', '/runs', admin, { op: body.op, args });
		return Response.json(run, { status: run.status === 'running' ? 202 : 200 });
	} catch (err) {
		const e = err instanceof AgentError ? err : new AgentError(500, (err as Error).message);
		await audit(session.access_token, { op: body.op, args, run_id: null, outcome: `refused: ${e.message}`.slice(0, 300) }).catch(() => false);
		return Response.json({ error: e.message, ...(typeof e.body === 'object' ? e.body : {}) }, { status: e.status });
	}
}

import { cookies } from 'next/headers';
import { env } from '@/lib/server/env';
import { SESSION_COOKIE, unseal_session } from '@/lib/server/session';

export const dynamic = 'force-dynamic';

/** Relays the API's admin event stream to the browser, which never holds an API token itself. */
export async function GET(request: Request) {
	const session = await unseal_session((await cookies()).get(SESSION_COOKIE)?.value);
	if (!session) return Response.json({ error: 'signed out' }, { status: 401 });
	const upstream = await fetch(`${env.ILLUSI_API_URL}/admin/events`, {
		headers: { authorization: `Bearer ${session.access_token}`, accept: 'text/event-stream' },
		signal: request.signal,
		cache: 'no-store'
	}).catch(() => null);
	if (!upstream?.ok || !upstream.body) return Response.json({ error: 'event stream unavailable' }, { status: upstream?.status === 401 ? 401 : 502 });
	return new Response(upstream.body, {
		headers: { 'content-type': 'text/event-stream; charset=utf-8', 'cache-control': 'no-store', 'x-accel-buffering': 'no' }
	});
}

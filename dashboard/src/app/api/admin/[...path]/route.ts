import { cookies } from 'next/headers';
import type { NextRequest } from 'next/server';
import { env } from '@/lib/server/env';
import { SESSION_COOKIE, unseal_session } from '@/lib/server/session';

export const dynamic = 'force-dynamic';

const SEGMENT_RE = /^[\w.:-]+$/u;

/**
 * The browser's way to the API's admin routes: `/api/admin/<path>` → `<API>/admin/<path>` with the session's token.
 * Writes must come from this origin (the cookie is SameSite=strict too).
 */
async function relay(request: NextRequest, { params }: RouteContext<'/api/admin/[...path]'>) {
	const session = await unseal_session((await cookies()).get(SESSION_COOKIE)?.value);
	if (!session) return Response.json({ error: 'signed out' }, { status: 401 });
	if (request.method !== 'GET' && request.headers.get('origin') !== request.nextUrl.origin) {
		return Response.json({ error: 'cross-origin request refused' }, { status: 403 });
	}
	const { path } = await params;
	if (!path.every(s => SEGMENT_RE.test(s))) return Response.json({ error: 'bad path' }, { status: 400 });

	const url = `${env.ILLUSI_API_URL}/admin/${path.map(encodeURIComponent).join('/')}${request.nextUrl.search}`;
	const body = request.method === 'GET' || request.method === 'HEAD' ? undefined : await request.text();
	const upstream = await fetch(url, {
		method: request.method,
		headers: {
			authorization: `Bearer ${session.access_token}`,
			...(body ? { 'content-type': request.headers.get('content-type') ?? 'application/json' } : {})
		},
		body: body || undefined,
		cache: 'no-store',
		signal: AbortSignal.timeout(60_000)
	}).catch(() => null);
	if (!upstream) return Response.json({ error: 'the API is unreachable' }, { status: 502 });
	return new Response(upstream.body, {
		status: upstream.status,
		headers: { 'content-type': upstream.headers.get('content-type') ?? 'application/json', 'cache-control': 'no-store' }
	});
}

export { relay as GET, relay as POST, relay as PUT, relay as PATCH, relay as DELETE };

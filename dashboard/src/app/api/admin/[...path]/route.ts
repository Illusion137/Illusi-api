import { cookies } from 'next/headers';
import type { NextRequest } from 'next/server';
import { env } from '@/lib/server/env';
import { SESSION_COOKIE, same_origin, unseal_session } from '@/lib/server/session';

export const dynamic = 'force-dynamic';

const SEGMENT_RE = /^[\w.:-]+$/u;
const TIMEOUT_MS = 60_000;
const UPLOAD_TIMEOUT_MS = 10 * 60_000;

/**
 * The browser's way to the API's admin routes: `/api/admin/<path>` → `<API>/admin/<path>` with the session's token.
 * Writes must come from this origin (the cookie is SameSite=strict too). Bodies pass through as bytes, so multipart
 * uploads (animated artwork) arrive intact; those get UPLOAD_TIMEOUT_MS, since the API encodes the video before answering.
 */
async function relay(request: NextRequest, { params }: RouteContext<'/api/admin/[...path]'>) {
	const session = await unseal_session((await cookies()).get(SESSION_COOKIE)?.value);
	if (!session) return Response.json({ error: 'signed out' }, { status: 401 });
	if (request.method !== 'GET' && !same_origin(request)) {
		return Response.json({ error: 'cross-origin request refused' }, { status: 403 });
	}
	const { path } = await params;
	if (!path.every(s => SEGMENT_RE.test(s))) return Response.json({ error: 'bad path' }, { status: 400 });

	const url = `${env.ILLUSI_API_URL}/admin/${path.map(encodeURIComponent).join('/')}${request.nextUrl.search}`;
	const body = request.method === 'GET' || request.method === 'HEAD' ? undefined : await request.arrayBuffer();
	const has_body = body !== undefined && body.byteLength > 0;
	const content_type = request.headers.get('content-type') ?? 'application/json';
	const upstream = await fetch(url, {
		method: request.method,
		headers: {
			authorization: `Bearer ${session.access_token}`,
			...(has_body ? { 'content-type': content_type } : {})
		},
		body: has_body ? body : undefined,
		cache: 'no-store',
		signal: AbortSignal.timeout(content_type.startsWith('multipart/') ? UPLOAD_TIMEOUT_MS : TIMEOUT_MS)
	}).catch(() => null);
	if (!upstream) return Response.json({ error: 'the API is unreachable' }, { status: 502 });
	return new Response(upstream.body, {
		status: upstream.status,
		headers: { 'content-type': upstream.headers.get('content-type') ?? 'application/json', 'cache-control': 'no-store' }
	});
}

export { relay as GET, relay as POST, relay as PUT, relay as PATCH, relay as DELETE };

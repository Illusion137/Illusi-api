import { cookies } from 'next/headers';
import { env } from '@/lib/server/env';
import { SESSION_COOKIE, unseal_session } from '@/lib/server/session';

export const dynamic = 'force-dynamic';

/** What the browser may stream through the dashboard: animated covers and track media, by file id. */
const KINDS: Record<string, string> = { animated_artwork: 'animated_artwork', media: 'media' };
const FILE_RE = /^[\w.-]{1,128}$/u;
const PASSED = ['content-type', 'content-length', 'content-range', 'accept-ranges', 'etag', 'last-modified'];

/** Streams a video or audio file from the API with the session's token, ranges included (seeking works). */
export async function GET(request: Request, { params }: RouteContext<'/api/stream/[kind]/[file]'>) {
	const session = await unseal_session((await cookies()).get(SESSION_COOKIE)?.value);
	if (!session) return new Response(null, { status: 401 });
	const { kind, file } = await params;
	if (!KINDS[kind] || !FILE_RE.test(file)) return new Response(null, { status: 404 });
	const range = request.headers.get('range');
	const upstream = await fetch(`${env.ILLUSI_API_URL}/${KINDS[kind]}/${encodeURIComponent(file)}`, {
		headers: { authorization: `Bearer ${session.access_token}`, ...(range ? { range } : {}) },
		signal: request.signal,
		redirect: 'follow'
	}).catch(() => null);
	if (!upstream) return new Response(null, { status: 502 });
	const headers = new Headers({ 'cache-control': 'private, max-age=3600' });
	for (const h of PASSED) {
		const v = upstream.headers.get(h);
		if (v) headers.set(h, v);
	}
	return new Response(upstream.body, { status: upstream.status, headers });
}

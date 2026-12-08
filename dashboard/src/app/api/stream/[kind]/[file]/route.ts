import { cookies } from 'next/headers';
import { env } from '@/lib/server/env';
import { SESSION_COOKIE, unseal_session } from '@/lib/server/session';

export const dynamic = 'force-dynamic';

/** What the browser may stream: animated covers and track media, by file id. */
const KINDS = new Set(['animated_artwork', 'media']);
const FILE_RE = /^[\w.-]{1,128}$/u;

/**
 * Sends the browser to the file on the API's public address. Both are served without a session (the random file id is
 * the capability), by nginx in production, which handles ranges and caching; this only keeps the dashboard's pages
 * free of the API's address and of anything but these two kinds.
 */
export async function GET(_request: Request, { params }: RouteContext<'/api/stream/[kind]/[file]'>) {
	if (!await unseal_session((await cookies()).get(SESSION_COOKIE)?.value)) return new Response(null, { status: 401 });
	const { kind, file } = await params;
	if (!KINDS.has(kind) || !FILE_RE.test(file)) return new Response(null, { status: 404 });
	const base = env.ILLUSI_PUBLIC_API_URL ?? env.ILLUSI_API_URL;
	return new Response(null, { status: 302, headers: { location: `${base}/${kind}/${encodeURIComponent(file)}`, 'cache-control': 'private, max-age=300' } });
}

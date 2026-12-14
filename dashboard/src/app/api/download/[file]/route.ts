import { cookies } from 'next/headers';
import type { NextRequest } from 'next/server';
import { env } from '@/lib/server/env';
import { SESSION_COOKIE, unseal_session } from '@/lib/server/session';

export const dynamic = 'force-dynamic';

const FILE_RE = /^[\w-]{1,100}\.[a-z0-9]{2,5}$/u;

/** `Artist - Title` as a file name: no path separators or control characters. */
const file_name = (name: string) => name.replace(/[\p{Cc}/\\:*?"<>|]+/gu, ' ').replace(/\s+/gu, ' ').trim().slice(0, 180);

/**
 * A track's media file as a download (`?name=` names it): fetched here and sent back as an attachment, since a link
 * to the file itself would play it, wherever it's stored (the media disk or the bucket the API redirects to).
 */
export async function GET(request: NextRequest, { params }: RouteContext<'/api/download/[file]'>) {
	if (!await unseal_session((await cookies()).get(SESSION_COOKIE)?.value)) return new Response(null, { status: 401 });
	const { file } = await params;
	if (!FILE_RE.test(file)) return new Response(null, { status: 404 });
	const get = (base: string) => fetch(`${base}/media/${encodeURIComponent(file)}`, { cache: 'no-store' }).catch(() => null);
	let upstream = await get(env.ILLUSI_API_URL);
	// Behind nginx the API only tells nginx which file to send: ask nginx for it, at the address browsers use.
	if (upstream?.headers.has('x-accel-redirect')) {
		await upstream.body?.cancel();
		upstream = env.ILLUSI_PUBLIC_API_URL ? await get(env.ILLUSI_PUBLIC_API_URL) : null;
	}
	if (!upstream?.ok || !upstream.body) return new Response(null, { status: upstream?.status === 404 ? 404 : 502 });

	const ext = file.slice(file.lastIndexOf('.'));
	const name = `${file_name(request.nextUrl.searchParams.get('name') ?? '') || file.slice(0, -ext.length)}${ext}`;
	const length = upstream.headers.get('content-encoding') ? null : upstream.headers.get('content-length');
	return new Response(upstream.body, {
		headers: {
			'content-type': upstream.headers.get('content-type') ?? 'application/octet-stream',
			...(length ? { 'content-length': length } : {}),
			'content-disposition': `attachment; filename="${name.replace(/[^\x20-\x7e]/gu, '_')}"; filename*=UTF-8''${encodeURIComponent(name)}`,
			'cache-control': 'private, no-store'
		}
	});
}

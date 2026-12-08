import { NextResponse } from 'next/server';
import type { NextRequest } from 'next/server';
import { needs_refresh, refreshed } from '@/lib/server/refresh';
import { SESSION_COOKIE, cookie_options, seal_session, unseal_session } from '@/lib/server/session';

/**
 * Runs before every page and route handler: without a session, off to sign-in; with an access token about to expire,
 * refreshes it here, because pages can't set cookies while rendering. The new cookie goes both to the browser and
 * into this request, so the render already uses the new token.
 */
export async function proxy(request: NextRequest) {
	const session = await unseal_session(request.cookies.get(SESSION_COOKIE)?.value);
	if (!session) return to_login(request);
	if (!needs_refresh(session)) return NextResponse.next();

	const fresh = await refreshed(session).catch(() => session);
	if (!fresh) return to_login(request, true);
	if (fresh === session) return NextResponse.next();
	const sealed = await seal_session(fresh);
	request.cookies.set(SESSION_COOKIE, sealed);
	const response = NextResponse.next({ request: { headers: new Headers(request.headers) } });
	response.cookies.set(SESSION_COOKIE, sealed, cookie_options());
	return response;
}

function to_login(request: NextRequest, clear = false) {
	// Route handlers (the event stream, actions from scripts) get a status, not a page.
	if (request.nextUrl.pathname.startsWith('/api/')) {
		const res = NextResponse.json({ error: 'signed out' }, { status: 401 });
		if (clear) res.cookies.delete(SESSION_COOKIE);
		return res;
	}
	const url = new URL('/login', request.url);
	const next = `${request.nextUrl.pathname}${request.nextUrl.search}`;
	if (next !== '/') url.searchParams.set('next', next);
	const res = NextResponse.redirect(url);
	if (clear) res.cookies.delete(SESSION_COOKIE);
	return res;
}

export const config = {
	// Everything but the sign-in page and static assets.
	matcher: ['/((?!login|_next/static|_next/image|favicon.ico|fonts/).*)']
};

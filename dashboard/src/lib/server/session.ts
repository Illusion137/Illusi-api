import 'server-only';
import { sealData, unsealData } from 'iron-session';
import { env } from './env';

export const SESSION_COOKIE = 'illusi_admin';
/** The refresh token lives 60 days on the API; the cookie never outlives it. */
const MAX_AGE_S = 60 * 86_400;

export interface Session {
	access_token: string;
	refresh_token: string;
	/** When the access token expires (ms since epoch). */
	access_expires_at: number;
	user: { id: string; email: string; username: string | null };
}

export async function seal_session(session: Session): Promise<string> {
	return sealData(session, { password: env.DASHBOARD_SESSION_SECRET, ttl: MAX_AGE_S });
}

/** The session in a cookie value, or null when it is missing, tampered with or expired. */
export async function unseal_session(value: string | undefined): Promise<Session | null> {
	if (!value) return null;
	try {
		const data = await unsealData<Partial<Session>>(value, { password: env.DASHBOARD_SESSION_SECRET, ttl: MAX_AGE_S });
		return data.access_token && data.refresh_token && data.user ? data as Session : null;
	} catch {
		return null;
	}
}

export function cookie_options() {
	return { httpOnly: true, secure: env.DASHBOARD_SECURE_COOKIES, sameSite: 'strict' as const, path: '/', maxAge: MAX_AGE_S };
}

/** `exp` of a JWT in ms, or now when it can't be read (forces a refresh). */
export function jwt_expiry(token: string): number {
	try {
		const payload = JSON.parse(Buffer.from(token.split('.')[1] ?? '', 'base64url').toString('utf8')) as { exp?: unknown };
		return typeof payload.exp === 'number' ? payload.exp * 1000 : Date.now();
	} catch {
		return Date.now();
	}
}

/** The `sub` claim (the user id) of an access token. */
export function jwt_sub(token: string): string | null {
	try {
		const payload = JSON.parse(Buffer.from(token.split('.')[1] ?? '', 'base64url').toString('utf8')) as { sub?: unknown };
		return typeof payload.sub === 'string' ? payload.sub : null;
	} catch {
		return null;
	}
}

/** The `role` claim of an access token. */
export function jwt_role(token: string): string | null {
	try {
		const payload = JSON.parse(Buffer.from(token.split('.')[1] ?? '', 'base64url').toString('utf8')) as { role?: unknown };
		return typeof payload.role === 'string' ? payload.role : null;
	} catch {
		return null;
	}
}

/**
 * Whether a write comes from the dashboard's own pages. Behind `tailscale serve` the request reaches Next as plain
 * http on another host, so `nextUrl.origin` never equals the browser's Origin; trust the browser's Sec-Fetch-Site,
 * else compare the Origin's host with the Host the browser sent.
 */
export function same_origin(request: Request): boolean {
	const site = request.headers.get('sec-fetch-site');
	if (site) return site === 'same-origin';
	const origin = request.headers.get('origin');
	const host = request.headers.get('x-forwarded-host') ?? request.headers.get('host');
	if (!origin || !host) return false;
	try {
		return new URL(origin).host === host;
	} catch {
		return false;
	}
}

import 'server-only';
import { env } from './env';
import { jwt_expiry } from './session';
import type { Session } from './session';

/** Refresh this long before the access token expires, so a render never starts with one about to lapse. */
export const REFRESH_MARGIN_MS = 60_000;
/** How long a refresh's result answers for the token it replaced (parallel requests carrying the old cookie). */
const REUSE_MS = 30_000;

const in_flight = new Map<string, Promise<Session | null>>();
const recent = new Map<string, { session: Session | null; at: number }>();

/**
 * The session with fresh tokens. The API rotates refresh tokens and treats presenting a rotated one as theft, so
 * requests that arrive together with the same expiring cookie share one refresh, and for a short while later ones
 * get the same result instead of presenting the old token again. Null when the API refuses (signed out elsewhere).
 */
export async function refreshed(session: Session): Promise<Session | null> {
	const key = session.refresh_token;
	const done = recent.get(key);
	if (done && Date.now() - done.at < REUSE_MS) return done.session;
	let pending = in_flight.get(key);
	if (!pending) {
		pending = (async () => {
			try {
				const res = await fetch(`${env.ILLUSI_API_URL}/auth/refresh`, {
					method: 'POST',
					headers: { 'content-type': 'application/json' },
					body: JSON.stringify({ refresh_token: key }),
					signal: AbortSignal.timeout(10_000)
				});
				if (res.status === 401) return null;
				if (!res.ok) throw new Error(`refresh failed: ${res.status}`);
				const tokens = await res.json() as { access_token: string; refresh_token: string };
				return { ...session, ...tokens, access_expires_at: jwt_expiry(tokens.access_token) };
			} finally {
				in_flight.delete(key);
			}
		})().then((result) => {
			recent.set(key, { session: result, at: Date.now() });
			for (const [k, v] of recent) if (Date.now() - v.at > REUSE_MS) recent.delete(k);
			return result;
		});
		in_flight.set(key, pending);
	}
	return pending;
}

export function needs_refresh(session: Session): boolean {
	return session.access_expires_at - Date.now() < REFRESH_MARGIN_MS;
}

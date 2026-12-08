import 'server-only';
import { cookies } from 'next/headers';
import { redirect } from 'next/navigation';
import { env } from './env';
import { SESSION_COOKIE, unseal_session } from './session';

export class ApiError extends Error {
	constructor(public status: number, message: string, public body: unknown) {
		super(message);
	}
}

/** The signed-in admin's session; sends anyone else to the sign-in page. */
export async function require_session() {
	const session = await unseal_session((await cookies()).get(SESSION_COOKIE)?.value);
	if (!session) redirect('/login');
	return session;
}

type Query = Record<string, string | number | boolean | null | undefined>;

/**
 * Calls the API as the signed-in admin (`path` under /api/v1, e.g. `/admin/status`). The proxy has already
 * refreshed the token, so a 401 here means the login ended: back to sign-in. Other failures throw ApiError.
 */
export async function api<T>(path: string, init: { method?: string; query?: Query; body?: unknown } = {}): Promise<T> {
	const session = await require_session();
	const url = new URL(`${env.ILLUSI_API_URL}${path}`);
	for (const [k, v] of Object.entries(init.query ?? {})) if (v !== undefined && v !== null && v !== '') url.searchParams.set(k, String(v));
	const res = await fetch(url, {
		method: init.method ?? 'GET',
		headers: {
			authorization: `Bearer ${session.access_token}`,
			...(init.body === undefined ? {} : { 'content-type': 'application/json' })
		},
		body: init.body === undefined ? undefined : JSON.stringify(init.body),
		cache: 'no-store',
		signal: AbortSignal.timeout(30_000)
	});
	if (res.status === 401) redirect('/login');
	if (res.status === 204) return undefined as T;
	const text = await res.text();
	const body: unknown = text ? JSON.parse(text) : null;
	if (!res.ok) throw new ApiError(res.status, (body as { error?: string } | null)?.error ?? `API answered ${res.status}`, body);
	return body as T;
}

'use server';

import { cookies } from 'next/headers';
import { redirect } from 'next/navigation';
import { env } from './env';
import { SESSION_COOKIE, cookie_options, jwt_expiry, jwt_role, seal_session, unseal_session } from './session';

export interface SignInState { error: string | null; email: string }

/** Only same-site paths, so `?next=` can't send anyone elsewhere after sign-in. */
function safe_next(value: FormDataEntryValue | null): string {
	const next = typeof value === 'string' ? value : '';
	return next.startsWith('/') && !next.startsWith('//') && !next.startsWith('/login') ? next : '/';
}

export async function sign_in(_prev: SignInState, form: FormData): Promise<SignInState> {
	const email = String(form.get('email') ?? '').trim();
	const password = String(form.get('password') ?? '');
	if (!email || !password) return { error: 'Enter your email and password.', email };

	// Read before the request: a configuration error must surface as one, not as "unreachable".
	const api_url = env.ILLUSI_API_URL;
	let res: Response;
	try {
		res = await fetch(`${api_url}/auth/login`, {
			method: 'POST',
			headers: { 'content-type': 'application/json' },
			body: JSON.stringify({ email, password, device_name: 'Admin dashboard' }),
			signal: AbortSignal.timeout(15_000)
		});
	} catch (err) {
		console.error('sign-in: the API is unreachable', err);
		return { error: 'The API is unreachable.', email };
	}
	if (res.status === 401) return { error: 'Wrong email or password.', email };
	if (res.status === 429) return { error: 'Too many attempts. Wait a few minutes.', email };
	if (!res.ok) return { error: `Sign-in failed (${res.status}).`, email };
	const tokens = await res.json() as { access_token: string; refresh_token: string; email_verified: boolean };

	const end_login = () => fetch(`${env.ILLUSI_API_URL}/auth/logout`, { method: 'POST', headers: { authorization: `Bearer ${tokens.access_token}` } }).catch(() => undefined);
	if (jwt_role(tokens.access_token) !== 'ADMIN') {
		await end_login();
		return { error: 'This account is not an admin.', email };
	}
	if (!tokens.email_verified) {
		await end_login();
		return { error: 'Confirm your email address first.', email };
	}
	const me = await fetch(`${env.ILLUSI_API_URL}/auth/me`, { headers: { authorization: `Bearer ${tokens.access_token}` } })
		.then(r => r.json() as Promise<{ id: string; email: string; username: string | null }>);

	(await cookies()).set(SESSION_COOKIE, await seal_session({
		access_token: tokens.access_token,
		refresh_token: tokens.refresh_token,
		access_expires_at: jwt_expiry(tokens.access_token),
		user: { id: me.id, email: me.email, username: me.username }
	}), cookie_options());
	redirect(safe_next(form.get('next')));
}

export async function sign_out(): Promise<void> {
	const jar = await cookies();
	const session = await unseal_session(jar.get(SESSION_COOKIE)?.value);
	if (session) {
		await fetch(`${env.ILLUSI_API_URL}/auth/logout`, {
			method: 'POST',
			headers: { 'content-type': 'application/json' },
			body: JSON.stringify({ refresh_token: session.refresh_token }),
			signal: AbortSignal.timeout(10_000)
		}).catch(() => undefined);
	}
	jar.delete(SESSION_COOKIE);
	redirect('/login');
}

import 'server-only';
import { z } from 'zod';

const schema = z.object({
	/** The API as the dashboard's server reaches it, `/api/v1` included (compose: http://api:3000/api/v1). */
	ILLUSI_API_URL: z.string().url().default('http://127.0.0.1:3000/api/v1').transform(url => url.replace(/\/+$/u, '')),
	/**
	 * The API as browsers reach it, `/api/v1` included (https://<DOMAIN>/api/v1). Media and animated covers stream from
	 * here: nginx serves those files, which the API only points it at. Defaults to ILLUSI_API_URL.
	 */
	ILLUSI_PUBLIC_API_URL: z.string().url().optional().transform(url => url?.replace(/\/+$/u, '')),
	/** The host agent's Unix socket (mounted into this container only) and its shared key; without them the Host page hides. */
	AGENT_SOCKET: z.string().min(1).optional(),
	AGENT_KEY: z.string().regex(/^[0-9a-f]{64,}$/iu).optional(),
	/** Read-only Sentry auth token (scopes project:read, event:read, org:read); without it the Sentry panels hide. */
	SENTRY_AUTH_TOKEN: z.string().min(1).optional(),
	SENTRY_ORG: z.string().min(1).optional(),
	SENTRY_PROJECT: z.string().min(1).optional(),
	SENTRY_BASE_URL: z.string().url().default('https://sentry.io').transform(url => url.replace(/\/+$/u, '')),
	/** Seals the session cookie (at least 32 characters). */
	DASHBOARD_SESSION_SECRET: z.string().min(32),
	/** Off only for local development over plain http. */
	DASHBOARD_SECURE_COOKIES: z.stringbool().default(true)
});
type Env = z.infer<typeof schema>;

let parsed: Env | undefined;

/** Compose passes `${X:-}` as an empty string for anything .env leaves out: that means unset, not an invalid value. */
const set_only = (vars: NodeJS.ProcessEnv) => Object.fromEntries(Object.entries(vars).filter(([, v]) => v !== undefined && v !== ''));

/** Read on first use, so building the app needs none of it. */
export const env = new Proxy({} as Env, {
	get: (_target, key: keyof Env) => (parsed ??= schema.parse(set_only(process.env)))[key]
});

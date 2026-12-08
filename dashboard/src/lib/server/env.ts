import 'server-only';
import { z } from 'zod';

const schema = z.object({
	/** The API as the dashboard's server reaches it, `/api/v1` included (compose: http://api:3000/api/v1). */
	ILLUSI_API_URL: z.string().url().default('http://127.0.0.1:3000/api/v1').transform(url => url.replace(/\/+$/u, '')),
	/** Seals the session cookie (at least 32 characters). */
	DASHBOARD_SESSION_SECRET: z.string().min(32),
	/** Off only for local development over plain http. */
	DASHBOARD_SECURE_COOKIES: z.stringbool().default(true)
});
type Env = z.infer<typeof schema>;

let parsed: Env | undefined;

/** Read on first use, so building the app needs none of it. */
export const env = new Proxy({} as Env, {
	get: (_target, key: keyof Env) => (parsed ??= schema.parse(process.env))[key]
});

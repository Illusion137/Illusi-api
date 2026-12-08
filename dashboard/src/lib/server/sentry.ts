import 'server-only';
import { env } from './env';

export interface SentryIssue {
	id: string; shortId: string; title: string; culprit: string | null; permalink: string; level: string;
	count: string; userCount: number; firstSeen: string; lastSeen: string; status: string;
}
export interface SentryMonitor {
	slug: string; name: string; status: string;
	environments: { name: string; status: string; lastCheckIn: string | null; nextCheckIn: string | null }[];
}

export function sentry_configured() {
	return Boolean(env.SENTRY_AUTH_TOKEN && env.SENTRY_ORG && env.SENTRY_PROJECT);
}

/** GET on Sentry's API with the read-only token; null when Sentry isn't configured, throws on errors. */
async function sentry<T>(path: string, query: Record<string, string>): Promise<T | null> {
	if (!sentry_configured()) return null;
	const url = new URL(`${env.SENTRY_BASE_URL}/api/0${path}`);
	for (const [k, v] of Object.entries(query)) url.searchParams.set(k, v);
	const res = await fetch(url, { headers: { authorization: `Bearer ${env.SENTRY_AUTH_TOKEN}` }, next: { revalidate: 30 } });
	if (!res.ok) throw new Error(`Sentry ${res.status}`);
	return res.json() as Promise<T>;
}

/** Unresolved issues seen in the last day, most recent first. */
export function recent_issues(limit = 15) {
	return sentry<SentryIssue[]>(`/projects/${env.SENTRY_ORG}/${env.SENTRY_PROJECT}/issues/`, { query: 'is:unresolved', statsPeriod: '24h', sort: 'date', limit: String(limit) });
}

/** Issues with an event tagged with this request id (the API tags every error with it). */
export function issues_for_request(request_id: string) {
	return sentry<SentryIssue[]>(`/organizations/${env.SENTRY_ORG}/issues/`, { query: `request_id:${request_id}`, statsPeriod: '14d', limit: '5' });
}

export function cron_monitors() {
	return sentry<SentryMonitor[]>(`/organizations/${env.SENTRY_ORG}/monitors/`, {});
}

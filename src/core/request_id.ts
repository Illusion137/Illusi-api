import * as Sentry from '@sentry/node';
import { randomUUID } from 'node:crypto';
import type { NextFunction, Request, Response } from 'express';
import { run_in_context } from './context';
import { access_log } from './log';

/** nginx `$request_id` is 32 hex chars; anything else reasonable from a trusted proxy or a client is kept too. */
const REQUEST_ID_RE = /^[A-Za-z0-9._-]{8,128}$/u;

/**
 * First middleware: gives every request an id (the incoming `X-Request-Id` when well formed, otherwise a new one),
 * returns it as `X-Request-Id`, makes it visible to every log line and Sentry event of the request, and writes one
 * access-log line when the response finishes or the client goes away.
 */
const CLIENT_RE = /^[\w.\-/ ]{1,64}$/u;

/**
 * The matched route with its mount prefix (`/api/v1/admin/tracks/:id`). Express restores `req.baseUrl` when a nested
 * router exits, so an async handler that answers later leaves it short; the prefix is read off the path instead, as
 * the path segments before the route's own.
 */
export function route_of(req: Pick<Request, 'route' | 'baseUrl' | 'originalUrl'>): string | null {
	if (!req.route) return null;
	const route = String((req.route as { path: unknown }).path);
	const path = req.originalUrl.split('?')[0];
	const own = route.split('/').filter(Boolean);
	const segments = path.split('/').filter(Boolean);
	if (/[*?(]/u.test(route) || segments.length < own.length) return `${req.baseUrl}${route}`;
	return `/${[...segments.slice(0, segments.length - own.length), ...own].join('/')}`;
}

/**
 * Which app and version sent a request, for per-version health on the dashboard: the `x-illusi-client` header when
 * the app sends one ("ios/1.4.2"), otherwise the User-Agent's first product token ("Illusi/45" from CFNetwork).
 */
export function client_of(req: Pick<Request, 'headers'>): string | undefined {
	const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v)?.trim();
	const header = one(req.headers['x-illusi-client']);
	if (header && CLIENT_RE.test(header)) return header;
	const token = one(req.headers['user-agent'])?.split(/\s+/u)[0]?.slice(0, 64);
	return token && CLIENT_RE.test(token) ? token : undefined;
}

export function request_context(req: Request, res: Response, next: NextFunction) {
	const incoming = req.headers['x-request-id'];
	const request_id = typeof incoming === 'string' && REQUEST_ID_RE.test(incoming) ? incoming : randomUUID().replaceAll('-', '');
	req.request_id = request_id;
	res.setHeader('X-Request-Id', request_id);
	// Sentry's HTTP instrumentation, express and this access log already hold ~7 `close` listeners on every response,
	// and `pipeline(file, res)` adds 4 more when a file is streamed: per response and released with it, not a leak,
	// but past Node's default warning threshold of 10.
	res.setMaxListeners(32);
	Sentry.getIsolationScope().setTag('request_id', request_id);

	const start = performance.now();
	let logged = false;
	const done = () => {
		if (logged) return;
		logged = true;
		// Container healthchecks hit /health every few seconds; only failures are worth a line.
		if (req.path.startsWith('/health') && res.statusCode < 400) return;
		access_log({
			request_id,
			method: req.method,
			route: route_of(req),
			path: req.originalUrl.split('?')[0],
			status: res.statusCode,
			aborted: !res.writableFinished,
			duration_ms: Math.round(performance.now() - start),
			bytes: Number(res.getHeader('content-length')) || undefined,
			user_id: req.user?.id,
			client: client_of(req),
			ip: req.ip
		});
	};
	res.on('finish', done);
	res.on('close', done);
	run_in_context({ request_id, user_id: () => req.user?.id }, next);
}

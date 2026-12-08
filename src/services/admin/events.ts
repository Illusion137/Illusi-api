import type { Request, Response } from 'express';
import { subscribe } from '../../core/events';
import type { EventMap, EventName } from '../../core/events';
import { logger } from '../../core/log';
import { system_status } from './status';

const log = logger('admin');

/** Domain events the dashboard shows as they happen. */
const FORWARDED: readonly EventName[] = [
	'entity_created', 'applemusic_id_filled', 'itunes_track_linked', 'media_inserted', 'lyrics_stored', 'alignment_requested', 'export_requested'
];
/** How often a fresh status snapshot goes out. */
const STATUS_INTERVAL_MS = 10_000;
/** Keeps idle connections open through proxies. */
const PING_INTERVAL_MS = 25_000;
/** The stream ends before the access token that opened it would expire; the dashboard reconnects with a fresh one. */
const MAX_STREAM_MS = 10 * 60_000;

/**
 * `GET /admin/events`: server-sent events for the dashboard. `status` carries the same snapshot as `GET /admin/status`
 * (immediately, then every STATUS_INTERVAL_MS); `event` carries a domain event as `{ name, payload, at }`.
 */
export function admin_events(req: Request, res: Response) {
	res.writeHead(200, {
		'Content-Type': 'text/event-stream; charset=utf-8',
		'Cache-Control': 'no-store',
		'Connection': 'keep-alive',
		// nginx: pass each event through instead of buffering the response.
		'X-Accel-Buffering': 'no'
	});
	res.flushHeaders();
	let closed = false;
	const send = (event: string, data: unknown) => {
		if (!closed) res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
	};
	res.write(`retry: 3000\n\n`);

	let status_running = false;
	const push_status = async () => {
		if (status_running || closed) return;
		status_running = true;
		try {
			send('status', await system_status());
		} catch (err) {
			log.warn('status snapshot for the event stream failed', err);
		} finally {
			status_running = false;
		}
	};
	void push_status();

	const unsubscribe = FORWARDED.map(name => subscribe(name, (payload: EventMap[typeof name]) => send('event', { name, payload, at: new Date().toISOString() })));
	const timers = [
		setInterval(() => void push_status(), STATUS_INTERVAL_MS),
		setInterval(() => { if (!closed) res.write(': ping\n\n'); }, PING_INTERVAL_MS)
	];
	const end = setTimeout(() => res.end(), MAX_STREAM_MS);
	req.on('close', () => {
		closed = true;
		for (const off of unsubscribe) off();
		for (const t of timers) clearInterval(t);
		clearTimeout(end);
	});
}

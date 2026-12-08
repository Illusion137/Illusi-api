import 'server-only';
import { createHmac } from 'node:crypto';
import { request } from 'node:http';
import { env } from './env';

export interface AgentRun {
	id: string; op: string; args: Record<string, unknown>; admin: string; status: 'running' | 'ok' | 'failed'; code: number | null;
	started_at: number; finished_at: number | null; bytes: number; truncated: boolean; output?: string; next_offset?: number;
}
export interface AgentOp { name: string; description: string; mutates: boolean; args: Record<string, string> }

export class AgentError extends Error {
	constructor(readonly status: number, message: string, readonly body?: unknown) {
		super(message);
	}
}

export function agent_configured() {
	return Boolean(env.AGENT_SOCKET && env.AGENT_KEY);
}

/**
 * One signed request to the host agent over its Unix socket. The signature (HMAC-SHA256 over timestamp, method, path
 * and body) works once and for 60 s; the agent also checks this process's uid and rate-limits.
 */
export function agent<T>(method: 'GET' | 'POST', path: string, admin_id: string, body?: unknown): Promise<T> {
	if (!env.AGENT_SOCKET || !env.AGENT_KEY) return Promise.reject(new AgentError(503, 'host agent not configured'));
	const data = body === undefined ? Buffer.alloc(0) : Buffer.from(JSON.stringify(body));
	const ts = (Date.now() / 1000).toFixed(3);
	const signature = createHmac('sha256', Buffer.from(env.AGENT_KEY, 'hex'))
		.update(Buffer.concat([Buffer.from(`${ts}\n${method}\n${path}\n`), data])).digest('hex');
	return new Promise((resolve, reject) => {
		const req = request({
			socketPath: env.AGENT_SOCKET,
			path,
			method,
			timeout: 40_000,
			headers: { 'content-type': 'application/json', 'content-length': data.length, 'x-agent-timestamp': ts, 'x-agent-signature': signature, 'x-agent-admin': admin_id }
		}, (res) => {
			const chunks: Buffer[] = [];
			res.on('data', (c: Buffer) => chunks.push(c));
			res.on('end', () => {
				let parsed: unknown;
				try {
					parsed = JSON.parse(Buffer.concat(chunks).toString('utf8'));
				} catch {
					reject(new AgentError(502, 'unreadable answer from the host agent'));
					return;
				}
				if ((res.statusCode ?? 500) >= 400) reject(new AgentError(res.statusCode ?? 500, (parsed as { error?: string }).error ?? 'host agent error', parsed));
				else resolve(parsed as T);
			});
		});
		req.on('timeout', () => req.destroy(new AgentError(504, 'host agent timed out')));
		req.on('error', err => reject(err instanceof AgentError ? err : new AgentError(503, `host agent unreachable: ${err.message}`)));
		req.end(data);
	});
}

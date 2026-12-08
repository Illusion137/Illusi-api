import { describe, expect, it } from 'vitest';
import { client_of, route_of } from './request_id';

const req = (headers: Record<string, string>) => ({ headers }) as Parameters<typeof client_of>[0];

describe('client_of', () => {
	it('prefers the app header, else the first User-Agent token, and drops anything odd', () => {
		expect(client_of(req({ 'x-illusi-client': 'ios/1.4.2', 'user-agent': 'Illusi/45 CFNetwork/1498' }))).toBe('ios/1.4.2');
		expect(client_of(req({ 'user-agent': 'Illusi/45 CFNetwork/1498 Darwin/23.6.0' }))).toBe('Illusi/45');
		expect(client_of(req({ 'x-illusi-client': '<script>', 'user-agent': 'okhttp/4.12.0' }))).toBe('okhttp/4.12.0');
		expect(client_of(req({}))).toBeUndefined();
	});
});

describe('route_of', () => {
	const req = (route: string | null, baseUrl: string, originalUrl: string) => ({ route: route && { path: route }, baseUrl, originalUrl }) as Parameters<typeof route_of>[0];

	it('keeps the mount prefix even after Express has restored baseUrl', () => {
		expect(route_of(req('/sql', '', '/api/v1/admin/sql'))).toBe('/api/v1/admin/sql');
		expect(route_of(req('/tracks/:id/insight', '/api/v1/admin', '/api/v1/admin/tracks/abc/insight?x=1'))).toBe('/api/v1/admin/tracks/:id/insight');
		expect(route_of(req('/', '/api/v1', '/api/v1/'))).toBe('/api/v1');
		expect(route_of(req(null, '', '/x'))).toBeNull();
	});
});

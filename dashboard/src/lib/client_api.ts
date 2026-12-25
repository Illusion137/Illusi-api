/** Calls the API's admin routes from the browser through `/api/admin/*`. */
export class ClientApiError extends Error {
	constructor(public status: number, message: string, public body: unknown) {
		super(message);
	}
}

type Query = Record<string, string | number | boolean | null | undefined>;

/** `body` goes as JSON, or as multipart when it's a FormData (the browser sets the boundary). */
export async function admin<T>(path: string, init: { method?: string; query?: Query; body?: unknown; signal?: AbortSignal } = {}): Promise<T> {
	const params = new URLSearchParams();
	for (const [k, v] of Object.entries(init.query ?? {})) if (v !== undefined && v !== null && v !== '') params.set(k, String(v));
	const qs = params.size ? `?${params}` : '';
	const res = await fetch(`/api/admin${path}${qs}`, {
		method: init.method ?? 'GET',
		headers: init.body === undefined || init.body instanceof FormData ? {} : { 'content-type': 'application/json' },
		body: init.body === undefined ? undefined : init.body instanceof FormData ? init.body : JSON.stringify(init.body),
		signal: init.signal
	});
	if (res.status === 401) {
		// A full load: the sign-in page starts a fresh session, nothing on this one is worth keeping.
		// eslint-disable-next-line @next/next/no-location-assign-relative-destination
		window.location.assign(`/login?next=${encodeURIComponent(window.location.pathname + window.location.search)}`);
		throw new ClientApiError(401, 'signed out', null);
	}
	if (res.status === 204) return undefined as T;
	const text = await res.text();
	const body: unknown = text ? JSON.parse(text) : null;
	if (!res.ok) throw new ClientApiError(res.status, (body as { error?: string } | null)?.error ?? `API answered ${res.status}`, body);
	return body as T;
}

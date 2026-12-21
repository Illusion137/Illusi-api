/**
 * The browser sidecar (browser/, GENIUS_BROWSER_URL): genius.com challenges Node's own HTTP client on its TLS
 * fingerprint, even with a solved cf_clearance cookie and the browser's User-Agent, so the sidecar makes the requests
 * from inside a headful, stealth-patched Chromium and returns the bodies. It solves challenges in its page itself.
 */

/** How the sidecar got past Cloudflare for this request. */
export type ChallengeOutcome = 'no_challenge' | 'passed' | 'passed_after_click' | 'failed';

export interface BrowserResponse {
	status: number;
	headers: { 'content-type': string | null; 'cf-mitigated': string | null };
	body: string;
	outcome: ChallengeOutcome;
	clicks: number;
	ms: number;
}

/** `html`: the page is loaded and its raw HTML returned; `json`: fetched from inside the genius.com page. Injected in tests. */
export type BrowserFetch = (url: string, kind: 'json' | 'html') => Promise<BrowserResponse>;

const CHALLENGE_MARKERS = [/<title>\s*just a moment/iu, /cf-chl-|challenge-platform|cf_chl_opt/iu, /<title>\s*attention required/iu];

/** A Cloudflare challenge: `cf-mitigated: challenge`, or a 403/503 page carrying the challenge script. */
export function is_challenge(res: Pick<BrowserResponse, 'status' | 'headers' | 'body'>): boolean {
	if (res.headers['cf-mitigated']?.toLowerCase() === 'challenge') return true;
	if (res.status !== 403 && res.status !== 503) return false;
	return CHALLENGE_MARKERS.some(re => re.test(res.body.slice(0, 20_000)));
}

/** `POST {base_url}/fetch`. Throws when the sidecar is unreachable or answers with an error. */
export function sidecar_fetch(base_url: string, timeout_ms: number): BrowserFetch {
	const endpoint = `${base_url.replace(/\/+$/u, '')}/fetch`;
	return async (url, kind) => {
		const res = await fetch(endpoint, {
			method: 'POST',
			headers: { 'content-type': 'application/json' },
			body: JSON.stringify({ url, kind, timeout_ms }),
			// The sidecar may launch the browser and solve a challenge within timeout_ms.
			signal: AbortSignal.timeout(timeout_ms + 15_000)
		});
		const body = await res.json().catch(() => null) as (BrowserResponse & { error?: string }) | null;
		if (!res.ok || !body || typeof body.status !== 'number' || typeof body.body !== 'string') {
			throw new Error(`browser sidecar answered ${res.status}${body?.error ? `: ${body.error}` : ''}`);
		}
		return body;
	};
}

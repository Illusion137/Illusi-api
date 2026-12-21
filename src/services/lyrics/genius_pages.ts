import type { Hit, Result, Search } from '@origin/genius/types/Search';

/**
 * The URLs and page parsing of lib-origin's Genius client (origin/src/genius/genius.ts), for responses fetched by the
 * browser sidecar instead of lib-origin's own HTTP. lib-origin builds these inside its fetching functions without
 * exporting them, so the few lines are repeated here; keep them in step with it. Pure.
 */

/** As `Genius.search`: spaces as `+`. */
export function search_url(query: string, per_page = 5): string {
	return `https://genius.com/api/search/multi?per_page=${per_page}&q=${encodeURIComponent(query).split('%20').join('+')}`;
}

export function song_page_url(result: Pick<Result, 'path'>): string {
	return `https://genius.com${result.path}`;
}

/** As `Genius.search_songs`: the top hit when it is a song, then the song section. */
export function song_hits(search: unknown): Hit[] | null {
	const sections = (search as Partial<Search> | null)?.response?.sections;
	if (!Array.isArray(sections)) return null;
	const top = sections.find(s => s.type === 'top_hit')?.hits.filter(h => h.index === 'song') ?? [];
	return top.concat(sections.find(s => s.type === 'song')?.hits ?? []);
}

const PRELOADED_STATE = /window\.__PRELOADED_STATE__ ?= ?JSON\.parse\(('.+?')\);/is;
const SIMPLE_ESCAPES: Record<string, string> = { n: '\n', r: '\r', t: '\t', b: '\b', f: '\f', v: '\v', 0: '\0' };

/**
 * A single-quoted JavaScript string literal's value. lib-origin evaluates the literal with `eval`; the server never
 * evaluates page content, so its escapes are decoded here instead. Null when it isn't one well-formed literal.
 */
export function decode_js_string(literal: string): string | null {
	if (literal.length < 2 || !literal.startsWith('\'') || !literal.endsWith('\'')) return null;
	let out = '';
	for (let i = 1; i < literal.length - 1; i++) {
		const ch = literal[i];
		if (ch === '\'') return null;
		if (ch !== '\\') {
			out += ch;
			continue;
		}
		const next = literal[++i];
		if (next === undefined || i >= literal.length - 1) return null;
		if (next === 'x' || next === 'u') {
			const braced = next === 'u' && literal[i + 1] === '{';
			const end = braced ? literal.indexOf('}', i) : i + 1 + (next === 'x' ? 2 : 4);
			const hex = braced ? literal.slice(i + 2, end) : literal.slice(i + 1, end);
			if (!/^[0-9a-f]+$/iu.test(hex) || (!braced && hex.length !== (next === 'x' ? 2 : 4))) return null;
			out += String.fromCodePoint(parseInt(hex, 16));
			i = braced ? end : end - 1;
		} else if (next === '\n') {
			// A line continuation.
		} else out += SIMPLE_ESCAPES[next] ?? next;
	}
	return out;
}

/** The lyrics page's `window.__PRELOADED_STATE__` (what clients send to `POST /ingest/genius`), or null. */
export function extract_preloaded_state(html: string): unknown {
	const literal = PRELOADED_STATE.exec(html)?.[1];
	if (literal === undefined) return null;
	const json = decode_js_string(literal);
	if (json === null) return null;
	try {
		const state: unknown = JSON.parse(json);
		return typeof state === 'object' && state !== null ? state : null;
	} catch {
		return null;
	}
}

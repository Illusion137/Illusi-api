import { Genius } from '@origin/genius/genius';
import type { Hit, Result, Search } from '@origin/genius/types/Search';

/**
 * lib-origin's Genius URLs and page parsing, for responses the browser sidecar fetched instead of lib-origin's own
 * HTTP. The page state is decoded without eval. Pure.
 */

export const search_url = (query: string, per_page = 5): string => Genius.search_url(query, per_page);

export function song_page_url(result: Pick<Result, 'path'>): string {
	return `https://genius.com${result.path}`;
}

/** The top hit when it is a song, then the song section; null for something that isn't a search response. */
export function song_hits(search: unknown): Hit[] | null {
	const sections = (search as Partial<Search> | null)?.response?.sections;
	if (!Array.isArray(sections)) return null;
	return Genius.song_hits(search as Search);
}

/** The lyrics page's `window.__PRELOADED_STATE__` (what clients send to `POST /ingest/genius`), or null. */
export function extract_preloaded_state(html: string): unknown {
	const state = Genius.extract_preloaded_state(html);
	return 'error' in state ? null : state;
}

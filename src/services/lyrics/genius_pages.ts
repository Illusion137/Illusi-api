import { Genius } from '@origin/genius/genius';
import type { Hit, Search } from '@origin/genius/types/Search';

/** A Genius search response's song hits, checked first: lib-origin's `song_hits` trusts the shape. Pure. */
export function song_hits(search: unknown): Hit[] | null {
	const sections = (search as Partial<Search> | null)?.response?.sections;
	if (!Array.isArray(sections)) return null;
	return Genius.song_hits(search as Search);
}

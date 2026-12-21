import { describe, expect, it } from 'vitest';
import { song_hits } from './genius_pages';

const hit = (index: string, path: string) => ({ index, type: index, highlights: [], result: { path, title: path } });

describe('song_hits', () => {
	it('takes the top hit when it is a song, then the song section', () => {
		const search = { response: { sections: [
			{ type: 'top_hit', hits: [hit('song', '/top')] },
			{ type: 'artist', hits: [hit('artist', '/artist')] },
			{ type: 'song', hits: [hit('song', '/a'), hit('song', '/b')] }
		] } };
		expect(song_hits(search)?.map(h => h.result.path)).toEqual(['/top', '/a', '/b']);
	});

	it('drops a top hit that is not a song', () => {
		expect(song_hits({ response: { sections: [{ type: 'top_hit', hits: [hit('artist', '/x')] }] } })).toEqual([]);
	});

	it('is null for something that is not a search response', () => {
		expect(song_hits(null)).toBeNull();
		expect(song_hits({ meta: { status: 403 } })).toBeNull();
	});
});

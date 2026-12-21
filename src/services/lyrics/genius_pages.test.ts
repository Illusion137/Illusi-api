import { describe, expect, it } from 'vitest';
import { decode_js_string, extract_preloaded_state, search_url, song_hits, song_page_url } from './genius_pages';

const hit = (index: string, path: string) => ({ index, type: index, highlights: [], result: { path, title: path } });

describe('genius urls', () => {
	it('builds the search URL the way lib-origin does (spaces as +)', () => {
		expect(search_url('Kendrick Lamar HUMBLE.')).toBe('https://genius.com/api/search/multi?per_page=5&q=Kendrick+Lamar+HUMBLE.');
		expect(search_url('a&b c', 3)).toBe('https://genius.com/api/search/multi?per_page=3&q=a%26b+c');
		expect(song_page_url({ path: '/Kendrick-lamar-humble-lyrics' })).toBe('https://genius.com/Kendrick-lamar-humble-lyrics');
	});
});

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

describe('decode_js_string', () => {
	it('decodes the escapes Genius uses', () => {
		expect(decode_js_string(String.raw`'{\"a\":\"it\'s\\n\"}'`)).toBe('{"a":"it\'s\\n"}');
		expect(decode_js_string(String.raw`'\x41é\u{1F600}\t'`)).toBe('Aé😀\t');
	});

	it('refuses anything that is not one well-formed literal, so nothing in it can run', () => {
		expect(decode_js_string(`'a' + process.exit() + 'b'`)).toBeNull();
		expect(decode_js_string(`"double"`)).toBeNull();
		expect(decode_js_string(String.raw`'\x4'`)).toBeNull();
		expect(decode_js_string(String.raw`'ends with \'`)).toBeNull();
	});
});

describe('extract_preloaded_state', () => {
	const page = (literal: string) => `<html><script>window.__PRELOADED_STATE__ = JSON.parse(${literal});\nwindow.x = 1;</script></html>`;

	it('reads the page state', () => {
		const state = { songPage: { lyricsData: { body: { children: ['It\'s me'] } } } };
		const literal = `'${JSON.stringify(state).replace(/\\/gu, '\\\\').replace(/'/gu, '\\\'')}'`;
		expect(extract_preloaded_state(page(literal))).toEqual(state);
	});

	it('is null without the state, or when it is not JSON', () => {
		expect(extract_preloaded_state('<html>Just a moment...</html>')).toBeNull();
		expect(extract_preloaded_state(page(`'{not json'`))).toBeNull();
		expect(extract_preloaded_state(page(`'"a string"'`))).toBeNull();
	});
});

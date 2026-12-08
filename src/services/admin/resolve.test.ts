import { describe, expect, it } from 'vitest';
import { parse_input } from './resolve';

describe('parse_input', () => {
	it.each([
		['https://open.spotify.com/track/4uLU6hMCjMI75M1A2tKUQC?si=x', { column: 'spotify_id', value: '4uLU6hMCjMI75M1A2tKUQC', kind: 'track' }],
		['https://open.spotify.com/intl-de/album/1DFixLWuPkv3KT3TnV35m3', { column: 'spotify_id', value: '1DFixLWuPkv3KT3TnV35m3', kind: 'album' }],
		['https://music.apple.com/us/album/flower/1796005005?i=1796005006', { column: 'applemusic_id', value: '1796005006', kind: 'track' }],
		['https://music.apple.com/us/album/flower/1796005005', { column: 'applemusic_id', value: '1796005005', kind: 'album' }],
		['https://music.apple.com/us/artist/ay3demi/123456', { column: 'applemusic_id', value: '123456', kind: 'artist' }],
		['https://www.youtube.com/watch?v=MnKJZ69wN3U&t=3', { column: 'youtube_id', value: 'MnKJZ69wN3U', kind: 'track' }],
		['youtu.be/MnKJZ69wN3U', { column: 'youtube_id', value: 'MnKJZ69wN3U', kind: 'track' }],
		['https://music.youtube.com/playlist?list=OLAK5uy_abc', { column: 'youtube_id', value: 'OLAK5uy_abc', kind: 'album' }],
		['https://soundcloud.com/BraxtonKnight/evilshoujo?in=x', { column: 'soundcloud_permalink', value: 'braxtonknight/evilshoujo', kind: 'track' }],
		['https://genius.com/songs/3031292', { column: 'genius_id', value: '3031292', kind: 'track' }],
		['https://www.deezer.com/en/track/12345', { column: 'deezer_id', value: '12345', kind: 'track' }],
		['https://tidal.com/browse/album/999', { column: 'tidal_id', value: '999', kind: 'album' }],
		['USUM7-12-05432', { column: 'isrc', value: 'USUM71205432', kind: 'track' }]
	])('%s', (input, expected) => {
		expect(parse_input(input)).toEqual({ type: 'service', ...expected });
	});

	it('tells ids from text', () => {
		expect(parse_input(' F05E065B-DABB-44A7-AD9B-3F9A68FBC374 ')).toEqual({ type: 'uuid', id: 'f05e065b-dabb-44a7-ad9b-3f9a68fbc374' });
		expect(parse_input('16e88121f2074edbbc8a11680d7d964f')).toEqual({ type: 'request', id: '16e88121f2074edbbc8a11680d7d964f' });
		expect(parse_input('flower in a hurricane')).toEqual({ type: 'text', text: 'flower in a hurricane' });
		expect(parse_input('https://example.com/x')).toEqual({ type: 'text', text: 'https://example.com/x' });
	});
});

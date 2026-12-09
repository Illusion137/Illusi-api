import { afterEach, describe, expect, it } from 'vitest';
import { censored_matches, is_censored_token, is_same_song, merge_lyrics, merge_lyrics_candidates } from './merge';
import type { MergeCandidate } from './merge';
import { default_ranker, set_lyrics_ranker } from './rank';
import type { LyricsLine, LyricsService, ParsedLyrics } from './types';

const plain = (lines: string[]): ParsedLyrics => ({
	sync_type: 'NONE',
	lines: lines.map(text => ({ text, start_ms: null, end_ms: null }))
});

const line_synced = (entries: [number, number | null, string][], extra?: Partial<ParsedLyrics>): ParsedLyrics => ({
	sync_type: 'LINE',
	lines: entries.map(([start_ms, end_ms, text]) => ({ text, start_ms, end_ms })),
	...extra
});

const word_synced = (entries: [number, number, [string, number, number][]][], extra?: Partial<ParsedLyrics>): ParsedLyrics => ({
	sync_type: 'WORD',
	lines: entries.map(([start_ms, end_ms, segs]) => ({
		text: segs.map(s => s[0]).join('').trim(),
		start_ms,
		end_ms,
		segments: segs.map(([text, s, e]) => ({ text, start_ms: s, end_ms: e }))
	})),
	...extra
});

const cand = (id: number, service: LyricsService, parsed: ParsedLyrics, day = 1): MergeCandidate => ({
	id,
	service,
	sync_type: parsed.sync_type,
	created_at: new Date(Date.UTC(2026, 0, day)),
	parsed
});

describe('censored token matching', () => {
	it('identifies masked tokens and avoids false positives on hyphenated words', () => {
		expect(is_censored_token('f***')).toBe(true);
		expect(is_censored_token('f**k')).toBe(true);
		expect(is_censored_token('sh*t')).toBe(true);
		expect(is_censored_token('****')).toBe(true);
		expect(is_censored_token('f---')).toBe(true);
		expect(is_censored_token('f__k')).toBe(true);
		expect(is_censored_token('[Explicit]')).toBe(true);
		expect(is_censored_token('uh-huh')).toBe(false);
		expect(is_censored_token('twenty-one')).toBe(false);
	});

	it('matches censored forms to uncensored profanity without matching innocent stopwords', () => {
		expect(censored_matches('f***', 'fuck')).toBe(true);
		expect(censored_matches('f***', 'fucking')).toBe(true);
		expect(censored_matches('f**k', 'fuck')).toBe(true);
		expect(censored_matches('f***in\'', 'fuckin\'')).toBe(true);
		expect(censored_matches('sh*t', 'shit')).toBe(true);
		expect(censored_matches('b***h', 'bitch')).toBe(true);
		expect(censored_matches('m****f*****', 'motherfucker')).toBe(true);
		expect(censored_matches('****', 'shit')).toBe(true);
		expect(censored_matches('f***', 'from')).toBe(false);
		expect(censored_matches('****', 'the')).toBe(false);
	});
});

describe('merge_lyrics_candidates', () => {
	afterEach(() => { set_lyrics_ranker(default_ranker); });

	it('prefers uncensored words while keeping WORD and SYLLABLE segment timings intact', () => {
		const qq = word_synced([
			[1000, 3000, [['What ', 1000, 1400], ['the ', 1400, 1700], ['f*** ', 1700, 2200], ['is ', 2200, 2500], ['this', 2500, 3000]]],
			[3500, 5500, [['You ', 3500, 3900], ['b**** ', 3900, 4500], ['stay ', 4500, 4900], ['loud', 4900, 5500]]]
		]);
		const genius = plain([
			'[Verse 1]',
			'What the fuck is this',
			'You bitch stay loud'
		]);

		const res = merge_lyrics_candidates([cand(1, 'QQMUSIC', qq), cand(2, 'GENIUS', genius)])!;
		expect(res.base.service).toBe('QQMUSIC');
		expect(res.merged.sync_type).toBe('WORD');
		expect(res.merged.lines.map(l => l.text)).toEqual([
			'What the fuck is this',
			'You bitch stay loud'
		]);
		expect(res.merged.lines[0].segments).toEqual([
			{ text: 'What ', start_ms: 1000, end_ms: 1400 },
			{ text: 'the ', start_ms: 1400, end_ms: 1700 },
			{ text: 'fuck ', start_ms: 1700, end_ms: 2200 },
			{ text: 'is ', start_ms: 2200, end_ms: 2500 },
			{ text: 'this', start_ms: 2500, end_ms: 3000 }
		]);
		expect(res.merged.lines[1].segments?.[1]).toEqual({ text: 'bitch ', start_ms: 3900, end_ms: 4500 });
	});

	it('uncensors inside multi-syllable SYLLABLE segments without losing syllable boundaries', () => {
		const bini: ParsedLyrics = {
			sync_type: 'SYLLABLE',
			lines: [{
				text: 'Hey motherf***er yeah',
				start_ms: 1000,
				end_ms: 3000,
				segments: [
					{ text: 'Hey ', start_ms: 1000, end_ms: 1300 },
					{ text: 'mo', start_ms: 1300, end_ms: 1600 },
					{ text: 'ther', start_ms: 1600, end_ms: 1900 },
					{ text: 'f***', start_ms: 1900, end_ms: 2200 },
					{ text: 'er ', start_ms: 2200, end_ms: 2500 },
					{ text: 'yeah', start_ms: 2500, end_ms: 3000 }
				]
			}]
		};
		const genius = plain(['Hey motherfucker yeah']);
		const res = merge_lyrics_candidates([cand(1, 'BINILYRICS', bini), cand(2, 'GENIUS', genius)])!;
		expect(res.merged.sync_type).toBe('SYLLABLE');
		expect(res.merged.lines[0].text).toBe('Hey motherfucker yeah');
		expect(res.merged.lines[0].segments).toEqual([
			{ text: 'Hey ', start_ms: 1000, end_ms: 1300 },
			{ text: 'mo', start_ms: 1300, end_ms: 1600 },
			{ text: 'ther', start_ms: 1600, end_ms: 1900 },
			{ text: 'fuck', start_ms: 1900, end_ms: 2200 },
			{ text: 'er ', start_ms: 2200, end_ms: 2500 },
			{ text: 'yeah', start_ms: 2500, end_ms: 3000 }
		]);
	});

	it('fills in standalone adlib lines, inline adlibs, and TTML background vocals without duplicating', () => {
		const lrc = line_synced([
			[1000, 4000, 'I\'m going home'],
			[8000, 11000, 'Don\'t wait for me']
		]);
		const genius = plain([
			'[Chorus]',
			'I\'m going home',
			'(Yeah, I\'m going home)',
			'Don\'t wait for me (oh no)'
		]);
		const lrclib = line_synced([
			[1000, 4000, 'I\'m going home'],
			[5000, 7000, '(Yeah, I\'m going home)'],
			[8000, 11000, 'Don\'t wait for me (oh no)']
		]);

		const res = merge_lyrics_candidates([
			cand(1, 'QQMUSIC', lrc, 2),
			cand(2, 'GENIUS', genius, 1),
			cand(3, 'LRCLIB', lrclib, 1)
		])!;
		// Section header [Chorus] is not injected into synced lyrics; adlib line is inserted once with LRCLib timing; inline adlib is appended.
		expect(res.merged.lines).toEqual([
			{ text: 'I\'m going home', start_ms: 1000, end_ms: 4000 },
			{ text: '(Yeah, I\'m going home)', start_ms: 5000, end_ms: 7000 },
			{ text: 'Don\'t wait for me (oh no)', start_ms: 8000, end_ms: 11000 }
		]);
	});

	it('attaches inline adlibs as background on WORD-synced lines and copies TTML background vocals', () => {
		const kugou = word_synced([
			[1000, 3000, [['Hello ', 1000, 2000], ['world', 2000, 3000]]],
			[4000, 6000, [['Stay ', 4000, 5000], ['here', 5000, 6000]]]
		]);
		const bini: ParsedLyrics = {
			sync_type: 'LINE',
			lines: [
				{ text: 'Hello world', start_ms: 1000, end_ms: 3000, background: { text: '(echo)', start_ms: 2200, end_ms: 3000 } },
				{ text: 'Stay here', start_ms: 4000, end_ms: 6000 }
			],
			songwriters: ['Writer One']
		};
		const genius = plain([
			'Hello world',
			'(echo)',
			'Stay here (yeah yeah)'
		]);

		const res = merge_lyrics_candidates([
			cand(1, 'KUGOU', kugou),
			cand(2, 'BINILYRICS', bini),
			cand(3, 'GENIUS', genius)
		])!;
		expect(res.merged.songwriters).toEqual(['Writer One']);
		// Standalone `(echo)` from Genius is recognized as already covered by `background` and not duplicated
		expect(res.merged.lines).toHaveLength(2);
		expect(res.merged.lines[0].background).toEqual({ text: '(echo)', start_ms: 2200, end_ms: 3000 });
		expect(res.merged.lines[0].segments?.map(s => s.text).join('').trim()).toBe(res.merged.lines[0].text);
		expect(res.merged.lines[1].background?.text).toBe('(Yeah yeah)');
		expect(res.merged.lines[1].segments?.map(s => s.text).join('').trim()).toBe(res.merged.lines[1].text);
	});

	it('interpolates timestamps monotonically when inserting unsynced extra lines into synced lyrics', () => {
		const synced = line_synced([
			[1000, 3000, 'First line'],
			[7000, 9000, 'Fourth line']
		]);
		const genius = plain([
			'First line',
			'Second line missing',
			'Third line missing',
			'Fourth line'
		]);

		const res = merge_lyrics_candidates([cand(1, 'LRCLIB', synced), cand(2, 'GENIUS', genius)])!;
		expect(res.merged.lines).toEqual([
			{ text: 'First line', start_ms: 1000, end_ms: 3000 },
			{ text: 'Second line missing', start_ms: 3000, end_ms: 5000 },
			{ text: 'Third line missing', start_ms: 5000, end_ms: 7000 },
			{ text: 'Fourth line', start_ms: 7000, end_ms: 9000 }
		]);
	});

	it('matches spelled-out numbers to digits, keeps lines in time order and one vocable however it is spelled', () => {
		// Ariana Grande's 34+35: Apple writes the hook in digits, KuGou and LRCLib spell it out
		const apple = word_synced([
			[1300, 3500, [['You ', 1300, 2000], ['might ', 2000, 2600], ['think ', 2600, 3000], ['I\'m ', 3000, 3200], ['crazy', 3200, 3500]]],
			[39100, 40700, [['Fuck ', 39100, 39500], ['me ', 39500, 39800], ['\'til ', 39800, 40100], ['the ', 40100, 40300], ['daylight', 40300, 40700]]],
			[41300, 43500, [['34+35', 41300, 43500]]],
			[45700, 47200, [['Can ', 45700, 46000], ['you ', 46000, 46300], ['stay ', 46300, 46600], ['up ', 46600, 46900], ['all ', 46900, 47000], ['night?', 47000, 47200]]],
			[159000, 161000, [['Means ', 159000, 159500], ['I ', 159500, 159700], ['wanna ', 159700, 160200], ['69 ', 160200, 160600], ['witcha', 160600, 161000]]],
			[161600, 163000, [['No ', 161600, 162200], ['shit', 162200, 163000]]]
		]);
		const kugou = line_synced([
			[560, 1700, 'Hmm'],
			[1700, 3600, 'You might think I\'m crazy'],
			[39200, 41300, 'fakeme \'til the daylight'],
			[41380, 43600, 'Thirty- four thirty- five'],
			[43660, 45600, 'Yeah yeah yeah yeah'],
			[45700, 47200, 'Can you stay up all night'],
			[159300, 161500, 'Means I wanna sixty-nine with you']
		]);
		const lrclib = plain([
			'Hm',
			'You might think I\'m crazy',
			'Fuck me \'til the daylight',
			'Thirty-four, thirty-five (yeah, yeah, yeah)',
			'Can you stay up all night? (All night)',
			'Means I wanna sixty-nine with ya (no shit)'
		]);

		const res = merge_lyrics_candidates([cand(1, 'BINILYRICS', apple), cand(2, 'KUGOU', kugou), cand(3, 'LRCLIB', lrclib)])!;
		expect(res.merged.lines.map(l => l.text)).toEqual([
			'Hmm', 'You might think I\'m crazy', 'Fuck me \'til the daylight', '34+35',
			'Can you stay up all night?', 'Means I wanna 69 witcha', 'No shit'
		]);
		const starts = res.merged.lines.map(l => l.start_ms!);
		expect(starts).toEqual([...starts].sort((a, b) => a - b));
		// Inline adlibs become capitalized background vocals (KuGou's own `Yeah yeah yeah yeah` line is that one), unless
		// the base sings them as its next line
		expect(res.merged.lines[3].background?.text).toBe('(Yeah, yeah, yeah)');
		expect(res.merged.lines[4].background?.text).toBe('(All night)');
		expect(res.merged.lines[5].background).toBeUndefined();
	});

	it('trusts word-synced words over line and plain copies, and never takes a cut-off or split form of a word', () => {
		const words = (text: string, start: number) => text.split(' ').map((w, i, all) => [i + 1 < all.length ? `${w} ` : w, start + i * 300, start + (i + 1) * 300] as [string, number, number]);
		const apple = word_synced([
			[1000, 4000, words('Five-star bitch, yeah, I taste so delicious', 1000)],
			[5000, 8000, words('Tell \'em I\'m outside, I been waiting witcha', 5000)]
		]);
		const lrc = line_synced([[1000, 4000, 'Five-star b-, yeah, I taste so delicious'], [5000, 8000, 'Tell them I\'m outside, I been waiting with ya']]);
		const genius = plain(['Five-star b-, yeah, I taste so delicious', 'Tell them I\'m outside, I been waiting with you']);

		const res = merge_lyrics_candidates([cand(1, 'BINILYRICS', apple), cand(2, 'LRCLIB', lrc), cand(3, 'GENIUS', genius)])!;
		expect(res.merged.lines.map(l => l.text)).toEqual(['Five-star bitch, yeah, I taste so delicious', 'Tell \'em I\'m outside, I been waiting witcha']);
	});

	it('corrects misspellings via majority consensus and known misspelling / contraction rules', () => {
		// 1v1 tie: known misspelling (`untill`, `seperate`) and missing apostrophe (`dont`) fixed
		const l1 = word_synced([
			[1000, 3000, [['Dont ', 1000, 1500], ['wait ', 1500, 2000], ['untill ', 2000, 2500], ['tommorow', 2500, 3000]]]
		]);
		const l2 = plain([
			'Don\'t wait until tomorrow'
		]);
		const tie_res = merge_lyrics_candidates([cand(1, 'QQMUSIC', l1), cand(2, 'GENIUS', l2)])!;
		expect(tie_res.merged.lines[0].text).toBe('Don\'t wait until tomorrow');
		expect(tie_res.merged.lines[0].segments?.map(s => s.text).join('').trim()).toBe('Don\'t wait until tomorrow');

		// 2v1 majority consensus: fixes song-specific misheard/misspelled word (`blinding` -> `blinded`)
		const bad = line_synced([[1000, 3000, 'I am blinding by the lights']]);
		const good1 = line_synced([[1000, 3000, 'I am blinded by the lights']]);
		const good2 = plain(['I am blinded by the lights']);
		const maj_res = merge_lyrics_candidates([cand(1, 'KUGOU', bad, 5), cand(2, 'LRCLIB', good1, 1), cand(3, 'GENIUS', good2, 1)])!;
		expect(maj_res.merged.lines[0].text).toBe('I am blinded by the lights');
	});

	it('preserves intentional lyrics slang and does not duplicate split lines', () => {
		const a = line_synced([
			[1000, 4000, 'I ain\'t got nothin\' left to lose'],
			[4000, 7000, 'We gonna ride tonight']
		]);
		const b = plain([
			'I ain\'t got nothin\' left to lose',
			'We gonna ride',
			'tonight'
		]);
		const res = merge_lyrics_candidates([cand(1, 'LRCLIB', a), cand(2, 'GENIUS', b)])!;
		expect(res.merged.lines.map(l => l.text)).toEqual([
			'I ain\'t got nothin\' left to lose',
			'We gonna ride tonight'
		]);
	});

	it('rejects wrong-song outliers even if the outlier has a higher sync level', () => {
		const wrong_word = word_synced([
			[1000, 3000, [['Never ', 1000, 1500], ['gonna ', 1500, 2000], ['give ', 2000, 2500], ['you ', 2500, 2800], ['up', 2800, 3000]]],
			[3000, 5000, [['Never ', 3000, 3500], ['gonna ', 3500, 4000], ['let ', 4000, 4500], ['you ', 4500, 4800], ['down', 4800, 5000]]]
		]);
		const real_line = line_synced([
			[1000, 3000, 'I said ooh I\'m blinded by the lights'],
			[3000, 5000, 'No I can\'t sleep until I feel your touch']
		]);
		const real_plain = plain([
			'I said ooh I\'m blinded by the lights',
			'No I can\'t sleep until I feel your touch'
		]);

		const res = merge_lyrics_candidates([
			cand(1, 'UNISON', wrong_word, 5),
			cand(2, 'LRCLIB', real_line, 2),
			cand(3, 'GENIUS', real_plain, 1)
		])!;
		expect(res.base.service).toBe('LRCLIB');
		expect(res.merged.lines.map(l => l.text)).toEqual([
			'I said ooh I\'m blinded by the lights',
			'No I can\'t sleep until I feel your touch'
		]);
	});

	it('aligns synced sources with a clock offset and respects repeated choruses', () => {
		const a = line_synced([
			[10_000, 13_000, 'Chorus line one'],
			[13_000, 16_000, 'Chorus line two'],
			[30_000, 33_000, 'Chorus line one'],
			[33_000, 36_000, 'Chorus line two']
		]);
		// 2000ms earlier, plus a bridge before the second chorus
		const b = line_synced([
			[8_000, 11_000, 'Chorus line one'],
			[11_000, 14_000, 'Chorus line two'],
			[20_000, 24_000, 'Missing bridge line'],
			[28_000, 31_000, 'Chorus line one'],
			[31_000, 34_000, 'Chorus line two']
		]);
		const res = merge_lyrics_candidates([cand(1, 'QQMUSIC', a, 2), cand(2, 'LRCLIB', b, 1)])!;
		expect(res.merged.lines).toEqual([
			{ text: 'Chorus line one', start_ms: 10_000, end_ms: 13_000 },
			{ text: 'Chorus line two', start_ms: 13_000, end_ms: 16_000 },
			{ text: 'Missing bridge line', start_ms: 22_000, end_ms: 26_000 },
			{ text: 'Chorus line one', start_ms: 30_000, end_ms: 33_000 },
			{ text: 'Chorus line two', start_ms: 33_000, end_ms: 36_000 }
		]);
	});

	it('gives USER edits tie-breaking priority while preserving synced timings', () => {
		const upstream = word_synced([
			[1000, 4000, [['Excuse ', 1000, 1400], ['me ', 1400, 1700], ['while ', 1700, 2100], ['I ', 2100, 2300], ['kiss ', 2300, 2700], ['this ', 2700, 3200], ['guy', 3200, 4000]]]
		]);
		const user_edit = line_synced([[1000, 4000, 'Excuse me while I kiss the sky']]);
		const res = merge_lyrics_candidates([cand(1, 'QQMUSIC', upstream, 1), cand(2, 'USER', user_edit, 2)])!;
		expect(res.merged.sync_type).toBe('WORD');
		expect(res.merged.lines[0].text).toBe('Excuse me while I kiss the sky');
		expect(res.merged.lines[0].segments).toEqual([
			{ text: 'Excuse ', start_ms: 1000, end_ms: 1400 },
			{ text: 'me ', start_ms: 1400, end_ms: 1700 },
			{ text: 'while ', start_ms: 1700, end_ms: 2100 },
			{ text: 'I ', start_ms: 2100, end_ms: 2300 },
			{ text: 'kiss ', start_ms: 2300, end_ms: 2700 },
			{ text: 'the ', start_ms: 2700, end_ms: 3200 },
			{ text: 'sky', start_ms: 3200, end_ms: 4000 }
		]);
	});

	it('handles CJK lyrics merging and partial overlap detection', () => {
		const a = plain(['晴天的雨下不停', '我在这里等你']);
		const b = plain(['晴天的雨下不停', '风吹过窗台', '我在这里等你']);
		expect(is_same_song(a, b)).toBe(true);
		const res = merge_lyrics_candidates([cand(1, 'QQMUSIC', a, 2), cand(2, 'KUGOU', b, 1)])!;
		expect(res.merged.lines.map(l => l.text)).toEqual(['晴天的雨下不停', '风吹过窗台', '我在这里等你']);
	});
});

describe('merge_lyrics (incremental fill-in)', () => {
	it('continues filling in details and upgrading sync as new lyrics arrive sequentially', () => {
		// 1. Plain Genius arrives first: uncensored, has adlibs & intro
		const genius = plain([
			'[Intro]',
			'(Yeah, let\'s go)',
			'What the fuck is going on',
			'I wait untill the dawn'
		]);
		// 2. Line-synced LRCLib arrives: missing intro, censored, but adds bridge and line timings
		const lrclib = line_synced([
			[2000, 5000, 'What the f*** is going on'],
			[5000, 8000, 'I wait until the dawn'],
			[9000, 12000, 'Hold on through the night']
		]);
		// 3. Word-synced BiniLyrics arrives: censored and missing bridge, adds word timings + songwriters
		const bini = word_synced([
			[2000, 5000, [['What ', 2000, 2400], ['the ', 2400, 2700], ['f*** ', 2700, 3200], ['is ', 3200, 3600], ['going ', 3600, 4200], ['on', 4200, 5000]]],
			[5000, 8000, [['I ', 5000, 5400], ['wait ', 5400, 6000], ['until ', 6000, 6600], ['the ', 6600, 7200], ['dawn', 7200, 8000]]]
		], { songwriters: ['Jane Doe'] });

		const step1 = merge_lyrics(genius, lrclib);
		expect(step1.sync_type).toBe('LINE');
		expect(step1.lines).toEqual([
			{ text: '(Yeah, let\'s go)', start_ms: 0, end_ms: 2000 },
			{ text: 'What the fuck is going on', start_ms: 2000, end_ms: 5000 },
			{ text: 'I wait until the dawn', start_ms: 5000, end_ms: 8000 },
			{ text: 'Hold on through the night', start_ms: 9000, end_ms: 12000 }
		]);

		const step2 = merge_lyrics(step1, bini);
		expect(step2.sync_type).toBe('WORD');
		expect(step2.songwriters).toEqual(['Jane Doe']);
		expect(step2.lines.map(l => l.text)).toEqual([
			'(Yeah, let\'s go)',
			'What the fuck is going on',
			'I wait until the dawn',
			'Hold on through the night'
		]);
		expect(step2.lines[1].segments?.[2]).toEqual({ text: 'fuck ', start_ms: 2700, end_ms: 3200 });
		expect(step2.lines[3]).toEqual({ text: 'Hold on through the night', start_ms: 9000, end_ms: 12000 });
	});

	it('ignores unrelated incoming lyrics without corrupting current lyrics', () => {
		const current: ParsedLyrics = { sync_type: 'LINE', lines: [{ text: 'Hello darkness my old friend', start_ms: 1000, end_ms: 3000 } satisfies LyricsLine] };
		const unrelated = plain(['Completely different song about summer']);
		expect(merge_lyrics(current, unrelated)).toEqual(current);
	});

	it('always lets ILLUSI win and upgrades it to the highest compatible sync while keeping up-to-date lyrics', () => {
		const illusi = line_synced([
			[1000, 3000, 'What the fuck is going on'],
			[3000, 6000, 'Hold on through the night']
		]);
		const raw_word = word_synced([
			[1000, 3000, [['What ', 1000, 1300], ['the ', 1300, 1600], ['f*** ', 1600, 2000], ['is ', 2000, 2400], ['going ', 2400, 2700], ['on', 2700, 3000]]],
			[3000, 6000, [['Hold ', 3000, 3500], ['on ', 3500, 4000], ['through ', 4000, 4600], ['the ', 4600, 5200], ['night', 5200, 6000]]]
		]);
		const raw_plain = plain([
			'(Yeah, let us go)',
			'What the fuck is going on',
			'Hold on through the night'
		]);

		const res = merge_lyrics_candidates([
			cand(1, 'QQMUSIC', raw_word, 5),
			cand(2, 'GENIUS', raw_plain, 4),
			cand(3, 'ILLUSI', illusi, 1)
		])!;

		expect(res.base.id).toBe(3);
		expect(res.base.service).toBe('ILLUSI');
		expect(res.base.sync_type).toBe('WORD');
		expect(res.merged.sync_type).toBe('WORD');
		expect(res.merged.lines.map(l => l.text)).toEqual([
			'(Yeah, let us go)',
			'What the fuck is going on',
			'Hold on through the night'
		]);
		expect(res.merged.lines[1].segments?.[2]).toEqual({ text: 'fuck ', start_ms: 1600, end_ms: 2000 });
	});

	it('picks cross-level majority among top sync candidates and follows word majority consensus', () => {
		const bad_word = word_synced([
			[1000, 3000, [['I ', 1000, 1400], ['am ', 1400, 1900], ['wrong ', 1900, 2400], ['now', 2400, 3000]]],
			[3000, 5000, [['Completely ', 3000, 3800], ['misheard ', 3800, 4400], ['verse', 4400, 5000]]]
		]);
		const good_word = word_synced([
			[1000, 3000, [['im ', 1000, 1500], ['walking ', 1500, 2200], ['out ', 2200, 2600], ['here', 2600, 3000]]],
			[3000, 5000, [['underneath ', 3000, 3800], ['these ', 3800, 4400], ['lights', 4400, 5000]]]
		]);
		const lrc_a = line_synced([
			[1000, 3000, 'im walking out here'],
			[3000, 5000, 'underneath these lights']
		]);
		const lrc_b = line_synced([
			[1000, 3000, 'im walking out here'],
			[3000, 5000, 'underneath these lights']
		]);
		const lrc_c = line_synced([
			[1000, 3000, 'I\'m walking out here'],
			[3000, 5000, 'underneath these lights']
		]);

		// Even though bad_word is newer, cross-level consensus picks good_word; 3-vs-1 majority keeps "im"
		const res = merge_lyrics_candidates([
			cand(1, 'UNISON', bad_word, 10),
			cand(2, 'QQMUSIC', good_word, 5),
			cand(3, 'LRCLIB', lrc_a, 4),
			cand(4, 'KUGOU', lrc_b, 3),
			cand(5, 'GENIUS', lrc_c, 2)
		])!;

		expect(res.base.service).toBe('QQMUSIC');
		expect(res.merged.lines[0].text).toBe('im walking out here');
	});

	it('filters single-source non-adlib stray lines when 3+ sources agree while keeping adlibs', () => {
		const a = line_synced([
			[1000, 3000, 'First chorus line'],
			[5000, 7000, 'Second chorus line']
		]);
		const b = line_synced([
			[1000, 3000, 'First chorus line'],
			[5000, 7000, 'Second chorus line']
		]);
		const c = line_synced([
			[1000, 3000, 'First chorus line'],
			[3500, 4000, '(Yeah, yeah)'],
			[4000, 4500, 'Lyrics provided by random site'],
			[5000, 7000, 'Second chorus line']
		]);

		const res = merge_lyrics_candidates([
			cand(1, 'QQMUSIC', a, 3),
			cand(2, 'KUGOU', b, 2),
			cand(3, 'LRCLIB', c, 1)
		])!;

		expect(res.merged.lines.map(l => l.text)).toEqual([
			'First chorus line',
			'(Yeah, yeah)',
			'Second chorus line'
		]);
	});
});

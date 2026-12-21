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
		// 2000ms earlier, plus a bridge before the second chorus, from a curated source
		const b = line_synced([
			[8_000, 11_000, 'Chorus line one'],
			[11_000, 14_000, 'Chorus line two'],
			[20_000, 24_000, 'Missing bridge line'],
			[28_000, 31_000, 'Chorus line one'],
			[31_000, 34_000, 'Chorus line two']
		]);
		const res = merge_lyrics_candidates([cand(1, 'BINILYRICS', a, 2), cand(2, 'UNISON', b, 1)])!;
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
		const res = merge_lyrics_candidates([cand(1, 'QQMUSIC', a, 2), cand(2, 'KUGOU', b, 1), cand(3, 'LRCLIB', b, 1)])!;
		expect(res.merged.lines.map(l => l.text)).toEqual(['晴天的雨下不停', '风吹过窗台', '我在这里等你']);
	});
});

describe('merge_lyrics_candidates on real songs', () => {
	const timed_words = (entries: [number, number, string][]) => word_synced(entries.map(([start, end, text]) => {
		const parts = text.split(' ');
		const step = (end - start) / parts.length;
		return [start, end, parts.map((w, i) => [i + 1 < parts.length ? `${w} ` : w, Math.round(start + i * step), Math.round(start + (i + 1) * step)] as [string, number, number])];
	}));

	it('LELO\'s Groundhog Day: Apple is the base, uncensored, without LRCLib\'s lone misheard lines and adlibs', () => {
		const apple = line_synced([
			[8442, 10442, 'Ayy'],
			[10442, 12642, '(Shogun is the man)'],
			[12642, 15443, '**** die young, I don\'t want a job'],
			[21091, 24690, 'Ayy, I ain\'t fail yet, but I don\'t wanna try'],
			[24690, 25492, '(Shogun is the man)'],
			[133086, 134686, 'I\'m still that ****, baby'],
			[134686, 139437, 'Ayy, it feel like Groundhog Day, different morning, same shit, ayy'],
			[139437, 141686, 'Don\'t I treat you good? Don\'t I treat you good? (Ayy, ayy)'],
			[144735, 151185, 'Ayy, ayy, ayy, ayy'],
			[169570, 171931, 'Ayy'],
			[171931, 173281, 'New Detroit, ****']
		]);
		const lrclib = line_synced([
			[8560, 10550, 'Ayy'],
			[10550, 12430, '(Shogun is the man)'],
			[12430, 15350, 'Niggas die young, I don\'t want a job'],
			[20790, 24640, 'Ayy, I ain\'t fail yet, but I don\'t wanna try'],
			[24640, 25600, '(Shogun is the man)'],
			[133260, 134990, 'I\'m still that nigga, baby'],
			[134990, 139470, 'Ayy, it feel like Groundhog Day, different morning, same shit, ayy'],
			[139470, 141890, 'Don\'t I treat you good? Don\'t I treat you good? (Ayy, ayy)'],
			[145050, 151300, 'Ayy, ayy, ayy, ayy'],
			[169520, 170430, 'Ayy'],
			[170430, null, '']
		]);
		const lrclib_plain = plain([
			'Ayy',
			'Shogunn is the master',
			'Niggas die young, I don\'t wanna drive',
			'I ain\'t fail yet, but I wanna try (Shogunn is the master)',
			'Ayy, I\'m still that nigga, baby',
			'Ayy, it feel like Groundhog Day, different morning, same shit',
			'Ayy, I\'m not shit you get',
			'I\'m not shit you get (Ayy)',
			'I\'m not shit you get (Ayy)',
			'I\'m not shit you get (Ayy, ayy, ayy, ayy)',
			'Ayy',
			'Who you tryin\', nigga?'
		]);
		const genius = plain([
			'[Verse]',
			'Ayy',
			'(Shogun is the man)',
			'Niggas die young, I don\'t want a job',
			'Ayy, I ain\'t fail yet, but I don\'t wanna try',
			'',
			'[Verse 1]',
			'(Shogun is the man)',
			'[Bridge]',
			'I\'m still that nigga, baby',
			'Ayy, it feel like Groundhog Day, different morning, same shit, ayy',
			'Don\'t I treat you good? Don\'t I treat you good? (Ayy, ayy)',
			'Ayy, ayy, ayy, ayy',
			'',
			'[Outro]',
			'Ayy',
			'New Detroit, nigga'
		]);

		const res = merge_lyrics_candidates([cand(1, 'BINILYRICS', apple), cand(2, 'LRCLIB', lrclib), cand(3, 'LRCLIB', lrclib_plain), cand(4, 'GENIUS', genius)])!;
		expect(res.base.service).toBe('BINILYRICS');
		expect(res.merged.lines).toEqual(apple.lines.map(l => ({ ...l, text: l.text.replace(/^\*\*\*\* die/u, 'Niggas die').replace(/\*\*\*\*/u, 'nigga') })));
	});

	it('Young Thug\'s That Go!: lines one source splits and another joins match up, without KuGou\'s singer labels', () => {
		// KuGou is the only word-synced copy: censored, unpunctuated, split where Apple and LRCLib aren't
		const kugou = timed_words([
			[46545, 48610, 'I know that n***a wanna kill her \'cause she in a villa'],
			[48610, 49612, 'Going H.A.M. with tequila'],
			[79120, 79399, 'T-Shyne：'],
			[79400, 80700, 'Rolls-Royce truck with the freak of the week'],
			[154669, 157627, 'Everything else you speakin\' about might get your a*s whooped like a paddle']
		]);
		const apple = line_synced([
			[46596, 49175, 'I know that **** wanna kill her \'cause she in a villa, going H.A.M. with tequila'],
			[79100, 80700, 'Rolls-Royce truck with the freak of the week'],
			[154656, 157576, 'Everything else you speakin\' about might get your **** whooped like a paddle (Slatt)']
		]);
		const lrclib = line_synced([
			[46400, 48010, 'I know that nigga wanna kill her'],
			[48010, 49420, '\'Cause she in a villa, going HAM with Tequila'],
			[79100, 80600, 'Rolls-Royce truck with the freak of the week'],
			[154550, 156350, 'Everything else you speakin\' about'],
			[156350, 157950, 'Might get your ass whooped like a paddle (slatt)']
		]);

		const res = merge_lyrics_candidates([cand(1, 'KUGOU', kugou), cand(2, 'BINILYRICS', apple), cand(3, 'LRCLIB', lrclib)])!;
		expect(res.base.service).toBe('KUGOU');
		expect(res.merged.lines.map(l => l.text)).toEqual([
			'I know that nigga wanna kill her \'cause she in a villa',
			'Going H.A.M. with tequila',
			'Rolls-Royce truck with the freak of the week',
			'Everything else you speakin\' about might get your ass whooped like a paddle'
		]);
		expect(res.merged.lines[3].background?.text).toBe('(Slatt)');
	});

	it('keeps one copy of an inline adlib however each source spells or censors it, and none the line already sings', () => {
		// Everywhere I Go: LRCLib's adlib lowercase and uncensored, Apple's capitalized and censored
		const apple = line_synced([[22580, 25700, 'That **** had dreads, now he got a mini \'fro (Now that **** got a \'fro)']]);
		const lrclib = line_synced([[22580, 25700, 'That nigga had dreads, now he got a mini \'fro (now that nigga got a \'fro)']]);
		const res = merge_lyrics_candidates([cand(1, 'BINILYRICS', apple), cand(2, 'LRCLIB', lrclib)])!;
		expect(res.merged.lines.map(l => l.text)).toEqual(['That nigga had dreads, now he got a mini \'fro (Now that nigga got a \'fro)']);

		// Hoes Come Easy: KuGou sings `on God` unbracketed, LRCLib brackets it
		const kugou = timed_words([[41900, 44000, 'Lot of bitches on God']]);
		const lrclib_bracketed = line_synced([[41800, 44000, 'Lot of bitches (on God)']]);
		const bracketed = merge_lyrics_candidates([cand(1, 'KUGOU', kugou), cand(2, 'LRCLIB', lrclib_bracketed)])!;
		expect(bracketed.merged.lines[0].text).toBe('Lot of bitches on God');
		expect(bracketed.merged.lines[0].background).toBeUndefined();
	});

	it('drops timed extra lines the base has no time for: a verse its version of the song doesn\'t have', () => {
		// Tonight: KuGou and LRCLib repeat a verse where Apple's edit goes straight on
		const apple = line_synced([
			[66763, 69954, 'Talk later, that\'s why I\'m going tonight'],
			[73551, 76709, 'Talk later, that\'s why you\'re going tonight'],
			[87125, 90285, 'Talk later, that\'s why I\'m going tonight'],
			[90285, 94254, 'Your sex on fire, that\'s where we\'re going tonight'],
			[94161, 96268, 'I know I\'m your obsession'],
			[96460, 100465, 'Are you sensing the sexual tension?']
		]);
		const kugou = line_synced([
			[66720, 69690, 'Talk later that\'s why I\'m goin\' tonight'],
			[73710, 76050, 'Talk later that\'s why I\'m goin\' tonight'],
			[87120, 89580, 'Talk later that\'s why I\'m goin\' tonight'],
			[90270, 93930, 'Your sex on fire that\'s why I like goin\' tonight'],
			[94020, 96540, 'I waited all this time now I guess this time I can hold ya'],
			[97470, 99600, 'A million things I can say but baby I\'ll wait some longer']
		]);
		const lrclib = line_synced([
			[66450, 69640, 'Talk later, that\'s why I\'m going tonight'],
			[73280, 76550, 'Talk later, that\'s why you\'re going tonight (it\'s like what?)'],
			[86850, 89990, 'Talk later, that\'s why you\'re going tonight (it\'s like what?)'],
			[89990, 93950, 'Your sex on fire, that\'s where we\'re going tonight'],
			[93950, 96940, 'I waited all this time, now I guess this time I can hold ya (like what?)'],
			[96940, 100340, 'A million things I can say, but baby, I\'ll wait some longer (come on, hold on, wait)']
		]);
		const res = merge_lyrics_candidates([cand(1, 'BINILYRICS', apple), cand(2, 'KUGOU', kugou), cand(3, 'LRCLIB', lrclib)])!;
		// LRCLib's `(it's like what?)` adlibs are welcome; its verse isn't
		expect(res.merged.lines.map(l => l.text.replace(/ \(.*\)$/u, ''))).toEqual(apple.lines.map(l => l.text));
	});

	it('matches a vocal run however it is hyphenated, so a curated copy adds no second one', () => {
		// Runaround Sue: Apple's plain `(Hey, hey) Woah` is LRCLib's `Hey-hey (whoa-oh-oh-oh-oh)`
		const lrclib = line_synced([
			[17000, 22100, 'With every single guy in town'],
			[22100, 24500, 'Hey-hey (whoa-oh-oh-oh-oh)'],
			[24500, 27900, 'Wam-bi-le-le, hey-hey (whoa-oh-oh-oh-oh)'],
			[46600, 51000, 'I should have known it from the very start']
		]);
		const apple = plain(['With every single guy in town', '(Hey, hey) Woah', '(Hey, hey) Woah', 'Yeah, I should have known it from the very start']);
		const res = merge_lyrics_candidates([cand(1, 'LRCLIB', lrclib), cand(2, 'BINILYRICS', apple)])!;
		expect(res.merged.lines.map(l => l.text)).toEqual(lrclib.lines.map(l => l.text));
	});

	it('takes words that are also names of object properties, like constructor', () => {
		const a = line_synced([[1000, 3000, 'You the constructor of my heart']]);
		const b = plain(['You the constructor of my heart']);
		const c = plain(['You the constructer of my heart']);
		const res = merge_lyrics_candidates([cand(1, 'LRCLIB', a), cand(2, 'GENIUS', b), cand(3, 'KUGOU', c)])!;
		expect(res.merged.lines[0].text).toBe('You the constructor of my heart');
	});

	it('never uncensors a mask into a contraction', () => {
		expect(censored_matches('****', 'I\'m')).toBe(false);
		expect(censored_matches('****', 'don\'t')).toBe(false);
		expect(censored_matches('****', 'nigga\'s')).toBe(true);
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

	it('adds a line the base lacks only when two services or a curated one have it', () => {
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
		expect(res.merged.lines.map(l => l.text)).toEqual(['First chorus line', 'Second chorus line']);

		// LRCLib's plain copy of its own upload is no second say; Apple's is
		const c_plain = plain(c.lines.map(l => l.text));
		const with_own_copy = merge_lyrics_candidates([cand(1, 'QQMUSIC', a, 3), cand(2, 'KUGOU', b, 2), cand(3, 'LRCLIB', c, 1), cand(4, 'LRCLIB', c_plain, 1)])!;
		expect(with_own_copy.merged.lines.map(l => l.text)).toEqual(['First chorus line', 'Second chorus line']);
		const with_apple = merge_lyrics_candidates([
			cand(1, 'QQMUSIC', a, 3),
			cand(2, 'KUGOU', b, 2),
			cand(3, 'LRCLIB', c, 1),
			cand(4, 'BINILYRICS', plain(['First chorus line', '(Yeah, yeah)', 'Second chorus line']), 1)
		])!;
		expect(with_apple.merged.lines.map(l => l.text)).toEqual(['First chorus line', '(Yeah, yeah)', 'Second chorus line']);
	});
});

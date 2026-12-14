export interface RoughLine { start_ms: number; end_ms: number; text: string; /** First line after a silence of two bars or more */ stanza: boolean }

/** Stands in for a bar when there's no beat grid. */
const FALLBACK_BAR_MS = 2000;
/** A line never runs past this many bars (unless it's one word). */
const MAX_LINE_BARS = 6;
const MAX_LINE_WORDS = 40;

/**
 * Log-odds that a line starts at a word, and log-odds of a line's length, measured on tracks with synced lyrics
 * (the reference lines against Whisper's words on the same audio). Each table is `[upper bound, score]` rows.
 */
/** The silence before the word, in bars. */
const GAP: [number, number][] = [[0.03, -0.9], [0.07, -0.2], [0.12, 1.1], [0.2, 2.1], [0.35, 2.5], [0.6, 2.9], [1, 3.3], [Infinity, 3.7]];
/** How far the word starts from the nearest downbeat, in bars. */
const PHASE: [number, number][] = [[0.0625, 0.8], [0.125, 0.4], [0.25, 0], [0.375, -0.35], [Infinity, -0.4]];
/** The line's sung length (first word's start to last word's end), in bars. */
const LENGTH: [number, number][] = [[0.25, -2.9], [0.5, -1.6], [0.75, -1.9], [1, -1.1], [1.25, -2.2], [1.5, -3.4], [2, -2.7], [2.5, -3.6], [3, -4.7], [Infinity, -4.8]];
/**
 * Past this, a line loses `LONG_PER_S` for every further second whatever the tempo: few lyrics lines run over 4 s, and
 * a half-time grid would let them.
 */
const LONG_MS = 3500, LONG_PER_S = 2;
/** Whisper capitalizes a sentence's first word ("I" doesn't count) and ends it with . ! or ?; a comma is weaker. */
const CAPITAL = 2.15, NOT_CAPITAL = -0.55, SENTENCE_END = 2, COMMA = 0.3, NO_PUNCTUATION = -0.15;
/** Fewer, fuller lines: they read better than the odd split phrase. */
const BIAS = -0.5;

const lookup = (table: [number, number][], x: number) => table.find(([upto]) => x < upto)![1];
const median = (xs: number[]) => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)];

/** Bar starts: the downbeats, or every fourth beat when there are none. */
export function bar_starts(downbeats: number[] | null, beats: number[] | null): number[] {
	if (downbeats && downbeats.length >= 2) return downbeats;
	return (beats ?? []).filter((_, i) => i % 4 === 0);
}

/**
 * Whisper's words in order, broken into lines. Each break is scored on what precedes a lyrics line break: a silence
 * before the word, a capital or the previous word's full stop, the word landing near a downbeat; each line on how
 * long it runs in bars. The best-scoring split over the whole song wins, so a phrase stays on one line rather than
 * being cut on a fixed bar count.
 */
export function rough_lyrics(words: string[], word_times: number[], bars: number[]): RoughLine[] {
	const spans = words.map((text, i) => ({ text: text.trim(), start: word_times[2 * i], end: word_times[2 * i + 1] }))
		.filter(w => w.text && Number.isFinite(w.start) && Number.isFinite(w.end));
	const n = spans.length;
	if (n === 0) return [];
	const grid = bars.length >= 2;
	const bar_ms = grid ? median(bars.slice(1).map((b, i) => b - bars[i])) : FALLBACK_BAR_MS;
	const phase = (ms: number) => {
		let lo = 0, hi = bars.length - 1;
		while (lo < hi) {
			const mid = (lo + hi + 1) >> 1;
			if (bars[mid] <= ms) lo = mid;
			else hi = mid - 1;
		}
		const f = ((((ms - bars[lo]) / bar_ms) % 1) + 1) % 1;
		return Math.min(f, 1 - f);
	};

	// What starting a line at word i scores (word 0 always starts one)
	const opens = spans.map((w, i) => {
		if (i === 0) return 0;
		const prev = spans[i - 1].text;
		const capital = /^\p{Lu}/u.test(w.text) && !/^I(?:\b|')/u.test(w.text);
		const punctuation = /[.!?]$/u.test(prev) ? SENTENCE_END : prev.endsWith(',') ? COMMA : NO_PUNCTUATION;
		return lookup(GAP, (w.start - spans[i - 1].end) / bar_ms) + (capital ? CAPITAL : NOT_CAPITAL) + punctuation
			+ (grid ? lookup(PHASE, phase(w.start)) : 0) + BIAS;
	});

	// best[j]: the best split of the first j words; from[j]: where its last line starts
	const best = new Array<number>(n + 1).fill(-Infinity);
	const from = new Array<number>(n + 1).fill(0);
	best[0] = 0;
	for (let j = 1; j <= n; j++) {
		for (let i = j - 1; i >= 0 && j - i <= MAX_LINE_WORDS; i--) {
			const ms = spans[j - 1].end - spans[i].start;
			if (ms > MAX_LINE_BARS * bar_ms && j - i > 1) break;
			const score = best[i] + opens[i] + lookup(LENGTH, ms / bar_ms) - Math.max(0, ms - LONG_MS) / 1000 * LONG_PER_S;
			if (score > best[j]) {
				best[j] = score;
				from[j] = i;
			}
		}
	}

	const starts: number[] = [];
	for (let j = n; j > 0; j = from[j]) starts.push(from[j]);
	starts.reverse();
	return starts.map((s, k) => {
		const line = spans.slice(s, starts[k + 1] ?? n);
		const text = line.map(w => w.text).join(' ');
		return {
			start_ms: line[0].start,
			end_ms: line.at(-1)!.end,
			text: text[0].toUpperCase() + text.slice(1),
			stanza: s > 0 && line[0].start - spans[s - 1].end >= 2 * bar_ms
		};
	});
}

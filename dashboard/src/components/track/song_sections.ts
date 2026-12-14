import type { RoughLine } from './rough_lyrics';

export type SectionTag = 'Intro' | 'Verse' | 'Chorus' | 'Outro';

/** Two repeats are the same passage when they overlap by this much of the shorter one. */
const SAME_PASSAGE = 0.5;
/** Lines read alike when this share of the shorter one's words are in both. */
const ALIKE = 0.5;
/** Everything before the first chorus is the intro when it's at most this long, else its opening up to a stanza break. */
const INTRO_MS = 25_000, INTRO_LINES = 4, INTRO_OPENING_MS = 15_000;
/** What follows the last chorus is the outro when it's at most this long. */
const OUTRO_MS = 20_000;

interface Span { start: number; end: number }
const overlap = (a: Span, b: Span) => Math.max(0, Math.min(a.end, b.end) - Math.max(a.start, b.start));

/**
 * Rough song sections over the rough lyrics, from the alignment's repeats (flat `[start_ms, end_ms, lag_ms, ...]`:
 * the vocals in [start, end] are sung again `lag` later). The chorus is the repeated passage covering the most of
 * the song; each of its copies takes the lines it covers, then grows line by line while the lines on either side of
 * two copies read alike, and two lines in a row like a copy's first two start another copy the audio missed. Before
 * the first chorus is the intro (or a verse and its opening), after the last the outro (or a verse), and between
 * them verses. Returns the tag that starts at each line (null when the section goes on), or null without a chorus.
 * Measured against Apple Music's song parts on tracks they tag with a chorus: 76% of lines get Apple's tag (51% when
 * tagging every line a verse).
 */
export function song_sections(lines: RoughLine[], repeats: number[]): (SectionTag | null)[] | null {
	const copies = chorus_copies(repeats);
	if (copies.length === 0 || lines.length === 0) return null;
	const copy = lines.map((l) => {
		const span = { start: l.start_ms, end: Math.max(l.end_ms, l.start_ms + 1) };
		return copies.findIndex(c => overlap(span, c) >= (span.end - span.start) / 2);
	});

	const words = lines.map(l => new Set(l.text.toLowerCase().replace(/[^\p{L}\p{N}' ]/gu, '').split(' ').filter(Boolean)));
	const alike = (i: number, j: number) => {
		if (i === j || Math.min(i, j) < 0 || Math.max(i, j) >= lines.length) return false;
		const [a, b] = [words[i], words[j]];
		const shared = [...a].filter(w => b.has(w)).length;
		return Math.min(a.size, b.size) > 0 && shared / Math.min(a.size, b.size) >= ALIKE;
	};
	const heads = copies.map((_, k) => copy.indexOf(k)).filter(i => i >= 0 && copy[i + 1] === copy[i]);
	for (let i = 0; i + 1 < lines.length; i++) {
		if (copy[i] >= 0 || copy[i + 1] >= 0) continue;
		const head = heads.find(h => alike(i, h) && alike(i + 1, h + 1));
		if (head === undefined) continue;
		const k = copies.push({ start: lines[i].start_ms, end: lines[i + 1].end_ms }) - 1;
		for (let d = 0; d < 2 || (alike(i + d, head + d) && copy[i + d] < 0); d++) copy[i + d] = k;
	}
	for (let pass = 0; pass < 2; pass++) {
		const ranges = copies.map((_, k) => [k, copy.indexOf(k), copy.lastIndexOf(k)]).filter(([, first]) => first >= 0);
		for (const [ka, a0, a1] of ranges) {
			for (const [kb, b0, b1] of ranges) {
				if (ka === kb) continue;
				for (let d = 1; alike(a1 + d, b1 + d) && copy[a1 + d] < 0; d++) copy[a1 + d] = ka;
				for (let d = 1; alike(a0 - d, b0 - d) && copy[a0 - d] < 0; d++) copy[a0 - d] = ka;
			}
		}
	}

	const tags: SectionTag[] = copy.map(k => (k >= 0 ? 'Chorus' : 'Verse'));
	const first = tags.indexOf('Chorus'), last = tags.lastIndexOf('Chorus');
	if (first < 0) return null;
	if (first > 0) {
		let intro = first;
		if (lines[first - 1].end_ms - lines[0].start_ms > INTRO_MS || first > INTRO_LINES) {
			intro = lines.findIndex((l, i) => i > 0 && l.stanza);
			if (intro < 0 || intro >= first || lines[intro - 1].end_ms - lines[0].start_ms > INTRO_OPENING_MS) intro = 0;
		}
		tags.fill('Intro', 0, intro);
	}
	if (last < lines.length - 1 && lines.at(-1)!.end_ms - lines[last + 1].start_ms <= OUTRO_MS) tags.fill('Outro', last + 1);
	// A new heading where the tag changes, at each chorus copy, and at a stanza break inside a verse
	return tags.map((t, i) => (i === 0 || t !== tags[i - 1] || (t === 'Chorus' && copy[i] !== copy[i - 1]) || (t === 'Verse' && lines[i].stanza) ? t : null));
}

/** The copies of the repeated passage covering the most of the song, in time order; empty when nothing repeats. */
function chorus_copies(repeats: number[]): Span[] {
	const spans: Span[] = [];
	for (let i = 0; i + 2 < repeats.length; i += 3) {
		const [start, end, lag] = [repeats[i], repeats[i + 1], repeats[i + 2]];
		spans.push({ start, end }, { start: start + lag, end: end + lag });
	}
	// Passages: a repeat's two copies, joined with every span overlapping one of them
	const parent = spans.map((_, i) => i);
	const root = (x: number): number => (parent[x] === x ? x : (parent[x] = root(parent[x])));
	for (let i = 0; i < spans.length; i++) {
		if (i % 2) parent[root(i)] = root(i - 1);
		for (let j = 0; j < i; j++) {
			const shorter = Math.min(spans[i].end - spans[i].start, spans[j].end - spans[j].start);
			if (overlap(spans[i], spans[j]) >= SAME_PASSAGE * shorter) parent[root(i)] = root(j);
		}
	}
	const passages = new Map<number, Span[]>();
	spans.forEach((s, i) => passages.set(root(i), [...passages.get(root(i)) ?? [], s]));

	let best: Span[] = [], best_ms = 0;
	for (const passage of passages.values()) {
		const copies: Span[] = [];
		for (const s of passage.sort((a, b) => a.start - b.start)) {
			const prev = copies.at(-1);
			if (prev && s.start <= prev.end) prev.end = Math.max(prev.end, s.end);
			else copies.push({ ...s });
		}
		const ms = copies.reduce((sum, c) => sum + c.end - c.start, 0);
		if (copies.length >= 2 && ms > best_ms) [best, best_ms] = [copies, ms];
	}
	return best;
}

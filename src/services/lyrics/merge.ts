import { lyrics_similarity, pick_consensus, rank_lyrics } from './rank';
import type { RankCandidate } from './rank';
import type { LyricsLine, LyricsSegment, LyricsService, ParsedLyrics, SyncType } from './types';

export interface MergeCandidate extends RankCandidate {
	parsed: ParsedLyrics;
}

export interface MergeOptions {
	/** Give higher preference to one source on ties (e.g. `USER` edits). */
	prefer_incoming?: boolean;
}

const SYNC_RANK: Record<SyncType, number> = { SYLLABLE: 3, WORD: 2, LINE: 1, NONE: 0 };

/** Section labels like `[Verse 1]`, `[Chorus: Artist]`, `[Outro]` — metadata, not sung lyrics. */
const SECTION_HEADER_RE = /^\s*\[(?:intro|verse|pre-?chorus|post-?chorus|chorus|bridge|outro|hook|refrain|interlude|instrumental|break|solo|skit|part|section|stanza|spoken|ad-?lib|rap|sung|drop|build|tag|coda|produced\b|prod\.?\b)[^\]]*\]\s*$/iu;

const WORD_SPAN_RE = /\[(?:explicit|censored)\]|[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]|(?:\p{L}[\p{L}\p{N}*#$@•_'’`-]*[\p{L}\p{N}*#$@•_'-]|[\p{L}\p{N}*#$@•_]+)/gu;
const PURE_MASK_RE = /^(?:[*#$@•_]+|-{3,}|\[(?:explicit|censored)\])$/iu;
const MASK_CHAR_RE = /[*#$@•]|-{2,}|_{2,}/u;
/** A word cut off after its first letter to censor it: `b-`. */
const CUT_OFF_RE = /^\p{L}-$/u;
const PAREN_ADLIB_RE = /\([^)]+\)/gu;
const VOCABLE_ADLIB_WORD_RE = /^(?:oh+|ooh+|yeah+|yea+h*|uh+|ay+y*|hey+|la+|na+|mm+|hm+|whoa+|woah+|skrrt+|brr+|ha+|aha+|yuh+)$/iu;

const UNIT_WORDS = ['zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine'];
const TEEN_WORDS = ['ten', 'eleven', 'twelve', 'thirteen', 'fourteen', 'fifteen', 'sixteen', 'seventeen', 'eighteen', 'nineteen'];
const TENS_WORDS = ['twenty', 'thirty', 'forty', 'fifty', 'sixty', 'seventy', 'eighty', 'ninety'];
const NUMBER_VALUES = new Map<string, number>([
	...UNIT_WORDS.map((w, i) => [w, i] as const),
	...TEEN_WORDS.map((w, i) => [w, 10 + i] as const),
	...TENS_WORDS.map((w, i) => [w, 20 + i * 10] as const)
]);
/** `thirty-four`, `Thirty- four`, `sixty nine`, `twelve`: spelled-out numbers up to 99. */
const NUMBER_WORDS_RE = new RegExp(`\\b(?:(${TENS_WORDS.join('|')})(?:\\s*-\\s*|\\s+)(${UNIT_WORDS.slice(1).join('|')})|(${[...NUMBER_VALUES.keys()].join('|')}))\\b`, 'giu');

/** Spelled-out numbers as digits, so `34+35` and `Thirty-four, thirty-five` compare as the same line. Comparison only. */
function digits_for_number_words(text: string): string {
	return text.replace(NUMBER_WORDS_RE, (_, tens: string | undefined, unit: string | undefined, single: string | undefined) =>
		String(single ? NUMBER_VALUES.get(single.toLowerCase())! : NUMBER_VALUES.get(tens!.toLowerCase())! + NUMBER_VALUES.get(unit!.toLowerCase())!));
}

/** Common innocent words that should never replace a single-letter-hinted censored word like `f***` or `s***`. */
const INNOCENT_STOPWORDS = new Set([
	'a', 'about', 'after', 'again', 'all', 'also', 'am', 'an', 'and', 'any', 'are', 'as', 'at', 'away',
	'back', 'be', 'because', 'been', 'before', 'being', 'best', 'between', 'both', 'but', 'by',
	'came', 'can', 'come', 'could', 'day', 'days', 'did', 'do', 'does', 'done', 'down',
	'each', 'even', 'every', 'face', 'feel', 'find', 'first', 'five', 'for', 'four', 'from',
	'get', 'give', 'go', 'good', 'got', 'great',
	'had', 'hand', 'has', 'have', 'he', 'her', 'here', 'high', 'him', 'his', 'home', 'house', 'how',
	'i', 'if', 'in', 'into', 'is', 'it', 'its', 'just', 'keep', 'know',
	'last', 'left', 'let', 'life', 'like', 'line', 'little', 'long', 'look', 'made', 'make', 'many', 'me', 'more', 'most', 'much', 'must', 'my',
	'name', 'near', 'need', 'never', 'new', 'next', 'nice', 'night', 'no', 'not', 'now',
	'of', 'off', 'on', 'one', 'only', 'or', 'other', 'our', 'out', 'over', 'own',
	'part', 'people', 'place', 'play', 'point', 'put',
	'right', 'said', 'same', 'saw', 'say', 'see', 'seem', 'she', 'should', 'show', 'side', 'since', 'small', 'so', 'some', 'sound', 'still', 'such',
	'take', 'tell', 'than', 'that', 'the', 'their', 'them', 'then', 'there', 'these', 'they', 'thing', 'think', 'this', 'those', 'three', 'through', 'time', 'to', 'told', 'too', 'took', 'turn', 'two',
	'under', 'until', 'up', 'us', 'use', 'very', 'want', 'was', 'water', 'way', 'we', 'well', 'went', 'were', 'what', 'when', 'where', 'which', 'while', 'who', 'why', 'will', 'with', 'word', 'work', 'world', 'would', 'write',
	'year', 'yes', 'yet', 'you', 'your'
]);

/** High-confidence common English misspellings (excluding intentional lyrics slang like `nothin`, `gonna`, `tryna`). */
const COMMON_MISSPELLINGS: Readonly<Record<string, string>> = {
	acheive: 'achieve',
	acheived: 'achieved',
	accidently: 'accidentally',
	allways: 'always',
	alwyas: 'always',
	adn: 'and',
	basicly: 'basically',
	beautifull: 'beautiful',
	beutiful: 'beautiful',
	becuase: 'because',
	becouse: 'because',
	begining: 'beginning',
	beleive: 'believe',
	beleived: 'believed',
	calender: 'calendar',
	cemetary: 'cemetery',
	definately: 'definitely',
	definatly: 'definitely',
	definetly: 'definitely',
	diffrent: 'different',
	diffrently: 'differently',
	enviroment: 'environment',
	evry: 'every',
	evryone: 'everyone',
	existance: 'existence',
	forevr: 'forever',
	forver: 'forever',
	freind: 'friend',
	freinds: 'friends',
	goverment: 'government',
	hapened: 'happened',
	happend: 'happened',
	immedietly: 'immediately',
	immediatly: 'immediately',
	independant: 'independent',
	jsut: 'just',
	knowlege: 'knowledge',
	lvoe: 'love',
	mispell: 'misspell',
	mispelled: 'misspelled',
	mispells: 'misspells',
	neccessary: 'necessary',
	necesary: 'necessary',
	occassion: 'occasion',
	occured: 'occurred',
	peopel: 'people',
	pepole: 'people',
	persistance: 'persistence',
	posible: 'possible',
	prefered: 'preferred',
	priviledge: 'privilege',
	realy: 'really',
	recieve: 'receive',
	recieved: 'received',
	religous: 'religious',
	remeber: 'remember',
	rememeber: 'remember',
	rythem: 'rhythm',
	rythm: 'rhythm',
	seperate: 'separate',
	seperated: 'separated',
	seperately: 'separately',
	suprise: 'surprise',
	suprised: 'surprised',
	surprize: 'surprise',
	taht: 'that',
	teh: 'the',
	therefor: 'therefore',
	thier: 'their',
	tiem: 'time',
	tommorow: 'tomorrow',
	tommorrow: 'tomorrow',
	tounge: 'tongue',
	truely: 'truly',
	untill: 'until',
	usefull: 'useful',
	waht: 'what',
	wierd: 'weird',
	wiht: 'with'
};

/** Unambiguous missing-apostrophe forms mapped to their standard contraction. */
const MISSING_APOSTROPHE_CONTRACTIONS: Readonly<Record<string, string>> = {
	aint: 'ain\'t',
	arent: 'aren\'t',
	cant: 'can\'t',
	couldnt: 'couldn\'t',
	didnt: 'didn\'t',
	doesnt: 'doesn\'t',
	dont: 'don\'t',
	hadnt: 'hadn\'t',
	hasnt: 'hasn\'t',
	havent: 'haven\'t',
	heres: 'here\'s',
	im: 'I\'m',
	isnt: 'isn\'t',
	ive: 'I\'ve',
	maam: 'ma\'am',
	mustnt: 'mustn\'t',
	oclock: 'o\'clock',
	shant: 'shan\'t',
	shouldnt: 'shouldn\'t',
	thats: 'that\'s',
	theres: 'there\'s',
	theyd: 'they\'d',
	theyll: 'they\'ll',
	theyre: 'they\'re',
	theyve: 'they\'ve',
	wasnt: 'wasn\'t',
	werent: 'weren\'t',
	weve: 'we\'ve',
	whats: 'what\'s',
	wheres: 'where\'s',
	whos: 'who\'s',
	wont: 'won\'t',
	wouldnt: 'wouldn\'t',
	yall: 'y\'all',
	youd: 'you\'d',
	youll: 'you\'ll',
	youre: 'you\'re',
	youve: 'you\'ve'
};

interface WordSpan {
	text: string;
	start: number;
	end: number;
	norm: string;
	censored: boolean;
}

function normalize_word(word: string): string {
	return word.normalize('NFKC').toLowerCase().replace(/’/gu, '\'');
}

function extract_words(text: string): WordSpan[] {
	const out: WordSpan[] = [];
	for (const m of text.matchAll(WORD_SPAN_RE)) {
		const token = m[0];
		const start = m.index;
		out.push({
			text: token,
			start,
			end: start + token.length,
			norm: normalize_word(token),
			censored: is_censored_token(token)
		});
	}
	return out;
}

export function is_censored_token(token: string): boolean {
	return PURE_MASK_RE.test(token) || MASK_CHAR_RE.test(token) || CUT_OFF_RE.test(token);
}

/** True when `censored` is a masked form that plausibly corresponds to `candidate`. */
export function censored_matches(censored: string, candidate: string): boolean {
	if (!is_censored_token(censored) || is_censored_token(candidate)) return false;
	const c_norm = normalize_word(candidate);
	if (!c_norm) return false;
	if (PURE_MASK_RE.test(censored)) return !INNOCENT_STOPWORDS.has(c_norm);

	const m_norm = normalize_word(censored);
	const parts = m_norm.split(/[*#$@•]+|-{2,}|_{2,}/u);
	const visible_len = parts.join('').replace(/[^a-z0-9\p{L}\p{N}]/gu, '').length;
	if (visible_len <= 1 && INNOCENT_STOPWORDS.has(c_norm)) return false;

	const escaped = parts.map(p => p.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&')).join('.+');
	try {
		const re = new RegExp(`^${escaped}$`, 'u');
		return re.test(c_norm);
	} catch {
		return false;
	}
}

function collapse_repeats(word: string): string {
	return word.replace(/(\p{L})\1+/gu, '$1');
}

function levenshtein(a: string, b: string): number {
	if (a === b) return 0;
	if (a.length === 0) return b.length;
	if (b.length === 0) return a.length;
	let prev = Array.from({ length: b.length + 1 }, (_, i) => i);
	for (let i = 0; i < a.length; i++) {
		const curr = [i + 1];
		for (let j = 0; j < b.length; j++) {
			const cost = a[i] === b[j] ? 0 : 1;
			curr.push(Math.min(curr[j] + 1, prev[j + 1] + 1, prev[j] + cost));
		}
		prev = curr;
	}
	return prev[b.length];
}

function word_similarity(a: WordSpan, b: WordSpan): number {
	if (a.norm === b.norm) return 1;
	if (a.censored && !b.censored) return censored_matches(a.text, b.text) ? 0.9 : 0;
	if (b.censored && !a.censored) return censored_matches(b.text, a.text) ? 0.9 : 0;
	if (a.censored && b.censored) return a.norm.startsWith(b.norm.charAt(0)) ? 0.7 : 0.4;
	const a_plain = a.norm.replace(/'/gu, '');
	const b_plain = b.norm.replace(/'/gu, '');
	if (a_plain === b_plain) return 0.95;
	// `hmm`/`hm`, `ooh`/`oh`, `yeahh`/`yeah`: one vocable however many letters it is held for
	if (VOCABLE_ADLIB_WORD_RE.test(a_plain) && VOCABLE_ADLIB_WORD_RE.test(b_plain) && collapse_repeats(a_plain) === collapse_repeats(b_plain)) return 0.95;
	const max_len = Math.max(a_plain.length, b_plain.length);
	if (max_len < 3) return 0;
	const dist = levenshtein(a_plain, b_plain);
	const sim = 1 - dist / max_len;
	return sim >= 0.55 ? sim * 0.85 : 0;
}

/** Tokens for song-level similarity / outlier rejection (ignores section headers & mask punctuation). */
function song_tokens(parsed: ParsedLyrics): string[] {
	const out: string[] = [];
	for (const line of parsed.lines) {
		if (SECTION_HEADER_RE.test(line.text)) continue;
		for (const w of extract_words(digits_for_number_words(line.text))) {
			if (w.censored && PURE_MASK_RE.test(w.text)) continue;
			const clean = w.censored ? w.norm.replace(/[*#$@•_-]/gu, '') : w.norm;
			if (clean) out.push(clean);
		}
	}
	return out;
}

function shingle_counts(tokens: readonly string[]): Map<string, number> {
	const counts = new Map<string, number>();
	const shingles = tokens.length < 2 ? tokens : tokens.slice(1).map((t, i) => `${tokens[i]} ${t}`);
	for (const s of shingles) counts.set(s, (counts.get(s) ?? 0) + 1);
	return counts;
}

function unigram_counts(tokens: readonly string[]): Map<string, number> {
	const counts = new Map<string, number>();
	for (const t of tokens) counts.set(t, (counts.get(t) ?? 0) + 1);
	return counts;
}

function shingle_stats(a: ReadonlyMap<string, number>, b: ReadonlyMap<string, number>): { dice: number; overlap: number; min_size: number } {
	let size_a = 0;
	let size_b = 0;
	let shared = 0;
	for (const n of a.values()) size_a += n;
	for (const [s, n] of b) {
		size_b += n;
		shared += Math.min(n, a.get(s) ?? 0);
	}
	const total = size_a + size_b;
	const min_size = Math.min(size_a, size_b);
	return {
		dice: total === 0 ? 1 : (2 * shared) / total,
		overlap: min_size === 0 ? (total === 0 ? 1 : 0) : shared / min_size,
		min_size
	};
}

/** True when two parsed lyrics plausibly represent the same song (allowing partial coverage, censorship, adlibs). */
export function is_same_song(a: ParsedLyrics, b: ParsedLyrics): boolean {
	const ta = song_tokens(a);
	const tb = song_tokens(b);
	const sa = shingle_counts(ta);
	const sb = shingle_counts(tb);
	const { dice, overlap, min_size } = shingle_stats(sa, sb);
	if (dice >= 0.2) return true;
	if (min_size >= 4 && overlap >= 0.4) return true;
	// Fallback on unigrams / line similarity for very short lyrics (e.g. < 5 tokens)
	if (min_size < 4) {
		const u = shingle_stats(unigram_counts(ta), unigram_counts(tb));
		if (u.dice >= 0.35 || u.overlap >= 0.5) return true;
		if (a.lines.length <= 2 && b.lines.length <= 2) {
			return line_similarity(a.lines.map(l => l.text).join(' '), b.lines.map(l => l.text).join(' ')) >= 0.5;
		}
	}
	return false;
}

function strip_parens(text: string): string {
	return text.replace(PAREN_ADLIB_RE, ' ').replace(/\s+/gu, ' ').trim();
}

function word_list_similarity(a: readonly WordSpan[], b: readonly WordSpan[]): number {
	if (a.length === 0 && b.length === 0) return 1;
	if (a.length === 0 || b.length === 0) return 0;
	// DP best word alignment score
	const m = a.length;
	const n = b.length;
	const dp: number[][] = Array.from({ length: m + 1 }, () => new Array<number>(n + 1).fill(0));
	for (let i = 1; i <= m; i++) {
		for (let j = 1; j <= n; j++) {
			const match = dp[i - 1][j - 1] + word_similarity(a[i - 1], b[j - 1]);
			dp[i][j] = Math.max(match, dp[i - 1][j], dp[i][j - 1]);
		}
	}
	return (2 * dp[m][n]) / (m + n);
}

function line_similarity(a_raw: string, b_raw: string): number {
	const a_text = digits_for_number_words(a_raw);
	const b_text = digits_for_number_words(b_raw);
	const wa = extract_words(a_text);
	const wb = extract_words(b_text);
	const full = word_list_similarity(wa, wb);
	if (full >= 0.8) return full;
	const ca = strip_parens(a_text);
	const cb = strip_parens(b_text);
	if (ca && cb && (ca !== a_text || cb !== b_text)) {
		const core = word_list_similarity(extract_words(ca), extract_words(cb));
		if (core > full) return core * 0.95;
	}
	return full;
}

function median(values: readonly number[]): number | null {
	if (values.length === 0) return null;
	const sorted = [...values].sort((a, b) => a - b);
	const mid = Math.floor(sorted.length / 2);
	return sorted.length % 2 === 1 ? sorted[mid] : Math.round((sorted[mid - 1] + sorted[mid]) / 2);
}

interface LineAlignment {
	/** For each base line index `i`, matched index `j` in `other` (or `-1`). */
	base_to_other: number[];
	/** Estimated `base.start_ms - other.start_ms` offset when both have timings. */
	offset_ms: number;
}

function align_lines(base: readonly LyricsLine[], other: readonly LyricsLine[]): LineAlignment {
	const N = base.length;
	const M = other.length;
	const base_to_other = new Array<number>(N).fill(-1);
	if (N === 0 || M === 0) return { base_to_other, offset_ms: 0 };

	// Pass 1: align without timing bias to estimate global clock offset between synced sources
	const pass1 = run_line_dp(base, other, null);
	const deltas: number[] = [];
	for (let i = 0; i < N; i++) {
		const j = pass1[i];
		const bt = base[i].start_ms;
		const ot = j >= 0 ? other[j].start_ms : null;
		if (bt != null && ot != null) deltas.push(bt - ot);
	}
	const offset_ms = median(deltas) ?? 0;
	if (deltas.length < 2) return { base_to_other: pass1, offset_ms };
	// Pass 2: refine alignment using timing proximity (distinguishes repeated choruses)
	return { base_to_other: run_line_dp(base, other, offset_ms), offset_ms };
}

function run_line_dp(base: readonly LyricsLine[], other: readonly LyricsLine[], offset_ms: number | null): number[] {
	const N = base.length;
	const M = other.length;
	const out = new Array<number>(N).fill(-1);
	const GAP = -0.05;
	const band = N * M > 250_000 ? Math.max(120, Math.abs(N - M) + 80) : Math.max(N, M);

	const scores = new Float64Array((N + 1) * (M + 1)).fill(-1e9);
	const trace = new Uint8Array((N + 1) * (M + 1)); // 1: diag, 2: up (skip base), 3: left (skip other)
	const idx = (i: number, j: number) => i * (M + 1) + j;

	scores[0] = 0;
	for (let i = 1; i <= N; i++) {
		scores[idx(i, 0)] = i * GAP;
		trace[idx(i, 0)] = 2;
	}
	for (let j = 1; j <= M; j++) {
		scores[idx(0, j)] = j * GAP;
		trace[idx(0, j)] = 3;
	}

	const base_non_empty = base.map(l => l.text.trim().length > 0 && !SECTION_HEADER_RE.test(l.text));
	const other_non_empty = other.map(l => l.text.trim().length > 0 && !SECTION_HEADER_RE.test(l.text));

	for (let i = 1; i <= N; i++) {
		const center = Math.round((i * M) / N);
		const j_start = Math.max(1, center - band);
		const j_end = Math.min(M, center + band);
		for (let j = j_start; j <= j_end; j++) {
			let diag = -1e9;
			if (base_non_empty[i - 1] && other_non_empty[j - 1]) {
				const sim = line_similarity(base[i - 1].text, other[j - 1].text);
				if (sim >= 0.45) {
					let bonus = 0;
					const bt = base[i - 1].start_ms;
					const ot = other[j - 1].start_ms;
					if (offset_ms !== null && bt != null && ot != null) {
						const diff = Math.abs(bt - (ot + offset_ms));
						if (diff > 20_000) continue;
						if (diff < 2500) bonus = 0.25;
						else if (diff > 15_000) bonus = -0.6;
					} else {
						const pos_diff = Math.abs((i - 1) / N - (j - 1) / M);
						bonus = pos_diff < 0.2 ? 0.05 : 0;
					}
					const pair_score = sim * 2 - 0.3 + bonus;
					if (pair_score > 0) diag = scores[idx(i - 1, j - 1)] + pair_score;
				}
			}
			const up = scores[idx(i - 1, j)] + GAP;
			const left = scores[idx(i, j - 1)] + GAP;
			const best = Math.max(diag, up, left);
			scores[idx(i, j)] = best;
			trace[idx(i, j)] = best === diag ? 1 : best === up ? 2 : 3;
		}
	}

	let i = N;
	let j = M;
	while (i > 0 || j > 0) {
		const t = trace[idx(i, j)];
		if (t === 1) {
			out[i - 1] = j - 1;
			i--;
			j--;
		} else if (t === 2 || j === 0) {
			i--;
		} else {
			j--;
		}
	}
	return out;
}

/** Aligns words of `other` onto word slots of `base` (returns `other` word index per `base` slot, or `-1`). */
function align_words(base: readonly WordSpan[], other: readonly WordSpan[]): number[] {
	const m = base.length;
	const n = other.length;
	const out = new Array<number>(m).fill(-1);
	if (m === 0 || n === 0) return out;

	const dp: number[][] = Array.from({ length: m + 1 }, () => new Array<number>(n + 1).fill(0));
	const trace: number[][] = Array.from({ length: m + 1 }, () => new Array<number>(n + 1).fill(0));

	for (let i = 1; i <= m; i++) {
		for (let j = 1; j <= n; j++) {
			const sim = word_similarity(base[i - 1], other[j - 1]);
			const match_score = sim >= 0.45 ? sim : -0.25;
			const diag = dp[i - 1][j - 1] + match_score;
			const up = dp[i - 1][j];
			const left = dp[i][j - 1];
			if (diag >= up && diag >= left && sim >= 0.45) {
				dp[i][j] = diag;
				trace[i][j] = 1;
			} else if (up >= left) {
				dp[i][j] = up;
				trace[i][j] = 2;
			} else {
				dp[i][j] = left;
				trace[i][j] = 3;
			}
		}
	}

	let i = m;
	let j = n;
	while (i > 0 && j > 0) {
		if (trace[i][j] === 1) {
			out[i - 1] = j - 1;
			i--;
			j--;
		} else if (trace[i][j] === 2) {
			i--;
		} else {
			j--;
		}
	}

	// Fill 1-to-1 substitutions inside unmatched gaps of equal length (catches misheard words like `this guy` vs `the sky`)
	let bi = 0;
	let oi = 0;
	while (bi < m) {
		if (out[bi] !== -1) {
			oi = out[bi] + 1;
			bi++;
			continue;
		}
		let next_bi = bi;
		while (next_bi < m && out[next_bi] === -1) next_bi++;
		const next_oi = next_bi < m ? out[next_bi] : n;
		if (next_bi - bi === next_oi - oi && next_bi - bi <= 3) {
			for (let k = 0; k < next_bi - bi; k++) out[bi + k] = oi + k;
		}
		bi = next_bi;
	}
	return out;
}

interface WordVote {
	text: string;
	weight: number;
	is_base: boolean;
}

function apply_casing(source: string, template: string): string {
	// Keep explicit uppercase pronouns (`I`, `I'm`, `I've`, `I'll`, `I'd`)
	if (/^I(?:'[a-z]+)?$/u.test(source)) return source;
	if (template.length > 0 && template === template.toUpperCase() && template !== template.toLowerCase()) {
		return source.toUpperCase();
	}
	const first = template.charAt(0);
	if (first !== '' && first === first.toUpperCase() && first !== first.toLowerCase()) {
		return source.charAt(0).toUpperCase() + source.slice(1);
	}
	return source;
}

function choose_best_word(base_word: WordSpan, votes: readonly WordVote[]): string {
	const uncensored = votes.filter(v => !is_censored_token(v.text));
	// If base is censored and an uncensored match exists, only let uncensored candidates compete.
	const pool = base_word.censored && uncensored.length > 0 ? uncensored : (uncensored.length > 0 ? uncensored : votes);

	const groups = new Map<string, { total_weight: number; variants: Map<string, number>; has_base: boolean }>();
	for (const v of pool) {
		const norm = normalize_word(v.text);
		let g = groups.get(norm);
		if (!g) groups.set(norm, g = { total_weight: 0, variants: new Map(), has_base: false });
		g.total_weight += v.weight;
		g.variants.set(v.text, (g.variants.get(v.text) ?? 0) + v.weight);
		if (v.is_base) g.has_base = true;
	}

	// Score each candidate normalized form with spelling and contraction tie-breakers.
	const norms = [...groups.keys()];
	let best_norm = norms[0];
	let best_score = -1e9;
	for (const norm of norms) {
		const g = groups.get(norm)!;
		let score = g.total_weight;

		// Check if another candidate in the pool is a known misspelling of this form (or this is a misspelling)
		const plain = norm.replace(/'/gu, '');
		if (COMMON_MISSPELLINGS[plain] && groups.has(COMMON_MISSPELLINGS[plain])) {
			score -= 2.5;
		}
		for (const other_norm of norms) {
			if (other_norm === norm) continue;
			const other_plain = other_norm.replace(/'/gu, '');
			if (COMMON_MISSPELLINGS[other_plain] === norm) score += 2.5;
			// Prefer standard contraction over missing-apostrophe form (`don't` > `dont`, `I'm` > `im`), even from a less trusted source
			if (MISSING_APOSTROPHE_CONTRACTIONS[other_plain]?.toLowerCase() === norm) score += 1;
		}
		const contraction = MISSING_APOSTROPHE_CONTRACTIONS[plain]?.toLowerCase();
		if (contraction && contraction !== norm && groups.has(contraction)) {
			score -= 1;
		}

		// On exact tie, prefer base (unless base was censored/eliminated)
		if (g.has_base) score += 0.01;
		if (score > best_score) {
			best_score = score;
			best_norm = norm;
		}
	}

	const winner = groups.get(best_norm)!;
	if (winner.has_base && !base_word.censored) return base_word.text;
	// `69` and `sixty-nine`: the same number written another way, not a misspelling to correct
	if (!base_word.censored && /\p{N}/u.test(base_word.text)) return base_word.text;

	// Pick best surface variant for the winning normalized form
	let best_surface = '';
	let best_surface_weight = -1;
	for (const [surface, weight] of winner.variants) {
		const bonus = MISSING_APOSTROPHE_CONTRACTIONS[best_norm.replace(/'/gu, '')] === surface ? 0.5 : 0;
		if (weight + bonus > best_surface_weight) {
			best_surface_weight = weight + bonus;
			best_surface = surface;
		}
	}
	return apply_casing(best_surface, base_word.text);
}

/**
 * Replaces word spans in `text` (and keeps `segments` consistent if present).
 * Every replacement is `{ start, end, next_text }` in non-overlapping ascending order.
 */
function apply_word_replacements(line: LyricsLine, replacements: readonly { start: number; end: number; next: string }[]): LyricsLine {
	if (replacements.length === 0) return line;

	if (!line.segments || line.segments.length === 0) {
		let rebuilt = '';
		let cursor = 0;
		for (const r of replacements) {
			rebuilt += line.text.slice(cursor, r.start) + r.next;
			cursor = r.end;
		}
		rebuilt += line.text.slice(cursor);
		return { ...line, text: rebuilt };
	}

	// Build segment ranges against joined segments string (trim-aware)
	const joined = line.segments.map(s => s.text).join('');
	const lead_ws = joined.length - joined.trimStart().length;
	const seg_ranges: { idx: number; start: number; end: number; text: string }[] = [];
	let pos = 0;
	for (let i = 0; i < line.segments.length; i++) {
		const t = line.segments[i].text;
		seg_ranges.push({ idx: i, start: pos, end: pos + t.length, text: t });
		pos += t.length;
	}

	// Map each replacement onto the segment(s) it touches
	const new_segments: LyricsSegment[] = line.segments.map(s => ({ ...s }));
	// Process from right to left so offsets stay valid
	const sorted = [...replacements].sort((a, b) => b.start - a.start);
	for (const r of sorted) {
		const expected = line.text.slice(r.start, r.end);
		let g_start = r.start + lead_ws;
		let g_end = r.end + lead_ws;
		if (joined.slice(g_start, g_end) !== expected) {
			const near = joined.indexOf(expected, Math.max(0, g_start - 4));
			if (near < 0) continue;
			g_start = near;
			g_end = near + expected.length;
		}
		const touched = seg_ranges.filter(sr => sr.end > g_start && sr.start < g_end);
		if (touched.length === 0) continue;
		if (touched.length === 1) {
			const sr = touched[0];
			const local_start = Math.max(0, g_start - sr.start);
			const local_end = Math.min(sr.text.length, g_end - sr.start);
			const seg = new_segments[sr.idx];
			seg.text = seg.text.slice(0, local_start) + r.next + seg.text.slice(local_end);
			continue;
		}

		// Multiple segments (e.g. syllable sync `["mo","ther","f***","er "]` or `["be","lei","ve"]`)
		const old_slice = joined.slice(g_start, g_end);
		const mask_match = is_censored_token(old_slice) && touched.filter(sr => is_censored_token(sr.text)).length === 1;
		if (mask_match) {
			// Single masked syllable inside multi-syllable word: check prefix/suffix match to replace only the masked syllable
			const masked_sr = touched.find(sr => is_censored_token(sr.text))!;
			const prefix_len = masked_sr.start - g_start;
			const suffix_len = g_end - masked_sr.end;
			const prefix = joined.slice(g_start, masked_sr.start);
			const suffix = joined.slice(masked_sr.end, g_end);
			if (r.next.toLowerCase().startsWith(prefix.toLowerCase()) && r.next.toLowerCase().endsWith(suffix.toLowerCase())
				&& r.next.length >= prefix_len + suffix_len) {
				const mid_replacement = r.next.slice(prefix_len, r.next.length - suffix_len);
				new_segments[masked_sr.idx].text = mid_replacement;
				continue;
			}
		}

		// Fallback for multi-segment spelling change: collapse the word's segments into one segment preserving total timing
		const first = touched[0];
		const last = touched[touched.length - 1];
		const lead = first.text.slice(0, Math.max(0, g_start - first.start));
		const trail = last.text.slice(Math.max(0, g_end - last.start));
		const merged_seg: LyricsSegment = {
			text: lead + r.next + trail,
			start_ms: new_segments[first.idx].start_ms,
			end_ms: new_segments[last.idx].end_ms
		};
		new_segments.splice(first.idx, last.idx - first.idx + 1, merged_seg);
		// Recompute seg_ranges if more replacements remain
		let p = 0;
		seg_ranges.length = 0;
		for (let i = 0; i < new_segments.length; i++) {
			seg_ranges.push({ idx: i, start: p, end: p + new_segments[i].text.length, text: new_segments[i].text });
			p += new_segments[i].text.length;
		}
	}

	return {
		...line,
		text: new_segments.map(s => s.text).join('').trim(),
		segments: new_segments
	};
}

interface AlignedSourceLine {
	line: LyricsLine;
	weight: number;
	offset_ms: number;
}

/** Extracts new inline parenthesized adlibs present in `other_text` that aren't in `base_line`. */
function find_inline_adlibs(base_line: LyricsLine, other_text: string): { position: 'start' | 'end'; text: string }[] {
	const base_parens = new Set((base_line.text.match(PAREN_ADLIB_RE) ?? []).map(p => normalize_word(p)));
	const bg_norm = base_line.background ? normalize_word(base_line.background.text) : '';
	const core_base = strip_parens(base_line.text);
	const core_other = strip_parens(other_text);
	if (!core_base || !core_other || line_similarity(core_base, core_other) < 0.7) return [];

	const trimmed = other_text.trim();
	const out: { position: 'start' | 'end'; text: string }[] = [];
	for (const m of trimmed.matchAll(PAREN_ADLIB_RE)) {
		const adlib = m[0];
		const norm = normalize_word(adlib);
		if (base_parens.has(norm)) continue;
		if (bg_norm && (bg_norm.includes(norm.slice(1, -1).trim()) || norm.includes(bg_norm.replace(/[()]/gu, '').trim()))) continue;
		// Only attach leading/trailing inline adlibs cleanly
		const at_start = m.index === 0;
		const at_end = m.index + adlib.length === trimmed.length;
		if (at_start || at_end) out.push({ position: at_start ? 'start' : 'end', text: adlib });
	}
	return out;
}

/** An inline adlib turned background vocal starts with a capital, as TTML ones do: `(daylight)` → `(Daylight)`. */
function capitalize_adlib(text: string): string {
	return text.replace(/^(\(?\s*)(\p{Ll})/u, (_, lead: string, first: string) => lead + first.toUpperCase());
}

function merge_background(base_bg: LyricsLine['background'], aligned: readonly AlignedSourceLine[]): LyricsLine['background'] {
	const bg_sources = aligned.filter(a => a.line.background != null);
	if (!base_bg && bg_sources.length === 0) return undefined;

	let chosen = base_bg;
	let skip_winner: AlignedSourceLine | undefined;
	if (!chosen) {
		// Pick the richest background (segments > synced > uncensored)
		const ranked = [...bg_sources].sort((a, b) => {
			const sa = a.line.background!.segments?.length ? 2 : a.line.background!.start_ms != null ? 1 : 0;
			const sb = b.line.background!.segments?.length ? 2 : b.line.background!.start_ms != null ? 1 : 0;
			return sb - sa || b.weight - a.weight;
		});
		skip_winner = ranked[0];
		const bg = skip_winner.line.background!;
		chosen = shift_line_timing({
			text: bg.text,
			start_ms: bg.start_ms,
			end_ms: bg.end_ms,
			...(bg.segments ? { segments: bg.segments } : {})
		}, skip_winner.offset_ms);
	}

	const others = bg_sources.filter(a => a !== skip_winner).map(a => ({
		line: {
			text: a.line.background!.text,
			start_ms: a.line.background!.start_ms,
			end_ms: a.line.background!.end_ms,
			...(a.line.background!.segments ? { segments: a.line.background!.segments } : {})
		} satisfies LyricsLine,
		weight: a.weight,
		offset_ms: a.offset_ms
	}));

	const merged = merge_line_words(chosen, skip_winner ? skip_winner.weight : 1, others);
	return {
		text: merged.text,
		start_ms: merged.start_ms,
		end_ms: merged.end_ms,
		...(merged.segments ? { segments: merged.segments } : {})
	};
}

/** The base word reads as the source's word and the one after it run together better than as the word alone. */
function is_split_word(base: WordSpan, word: WordSpan, next: WordSpan): boolean {
	const joined = extract_words(`${word.text}${next.text}`)[0];
	return joined !== undefined && word_similarity(base, joined) > word_similarity(base, word);
}

function merge_line_words(base_line: LyricsLine, base_weight: number, aligned: readonly AlignedSourceLine[]): LyricsLine {
	const base_words = extract_words(base_line.text);
	if (base_words.length === 0 || aligned.length === 0) return base_line;

	const vote_lists: WordVote[][] = base_words.map(w => [{ text: w.text, weight: base_weight, is_base: true }]);
	for (const src of aligned) {
		// Compare against stripped parens if src has extra parens that base lacks
		const src_text = src.line.text;
		const src_words = extract_words(src_text);
		const mapping = align_words(base_words, src_words);
		const mapped = new Set(mapping);
		for (let i = 0; i < base_words.length; i++) {
			const j = mapping[i];
			if (j < 0) continue;
			// `witcha` against `with ya`: the source wrote the base word as two, so its first half is no vote against it
			const next = src_words[j + 1];
			if (next && !mapped.has(j + 1) && is_split_word(base_words[i], src_words[j], next)) continue;
			vote_lists[i].push({ text: src_words[j].text, weight: src.weight, is_base: false });
		}
	}

	const replacements: { start: number; end: number; next: string }[] = [];
	for (let i = 0; i < base_words.length; i++) {
		const w = base_words[i];
		const winner = choose_best_word(w, vote_lists[i]);
		if (winner !== w.text) replacements.push({ start: w.start, end: w.end, next: winner });
	}
	return apply_word_replacements(base_line, replacements);
}

function merge_matched_line(base_line: LyricsLine, base_weight: number, aligned: readonly AlignedSourceLine[]): LyricsLine {
	if (aligned.length === 0) return base_line;
	let merged = merge_line_words(base_line, base_weight, aligned);

	// Merge background vocals and agent
	const bg = merge_background(merged.background, aligned);
	if (bg) merged = { ...merged, background: bg };
	if (!merged.agent) {
		const agent = aligned.find(a => a.line.agent)?.line.agent;
		if (agent) merged = { ...merged, agent };
	}

	// Fill inline parenthesized adlibs if missing
	for (const src of aligned) {
		for (const adlib of find_inline_adlibs(merged, src.line.text)) {
			if (!merged.segments || merged.segments.length === 0) {
				merged = {
					...merged,
					text: adlib.position === 'start' ? `${adlib.text} ${merged.text}` : `${merged.text} ${adlib.text}`
				};
			} else if (!merged.background) {
				merged = {
					...merged,
					background: {
						text: capitalize_adlib(adlib.text),
						start_ms: merged.end_ms ?? merged.start_ms,
						end_ms: merged.end_ms
					}
				};
			}
		}
	}
	return merged;
}

function shift_segment(seg: LyricsSegment, offset_ms: number): LyricsSegment {
	return {
		text: seg.text,
		start_ms: Math.max(0, seg.start_ms + offset_ms),
		end_ms: seg.end_ms == null ? null : Math.max(0, seg.end_ms + offset_ms)
	};
}

function shift_line_timing(line: LyricsLine, offset_ms: number): LyricsLine {
	return {
		...line,
		start_ms: line.start_ms == null ? null : Math.max(0, line.start_ms + offset_ms),
		end_ms: line.end_ms == null ? null : Math.max(0, line.end_ms + offset_ms),
		...(line.segments ? { segments: line.segments.map(s => shift_segment(s, offset_ms)) } : {}),
		...(line.background
			? {
					background: {
						...line.background,
						start_ms: line.background.start_ms == null ? null : Math.max(0, line.background.start_ms + offset_ms),
						end_ms: line.background.end_ms == null ? null : Math.max(0, line.background.end_ms + offset_ms),
						...(line.background.segments ? { segments: line.background.segments.map(s => shift_segment(s, offset_ms)) } : {})
					}
				}
			: {})
	};
}

/** True when `candidate_text` is already covered as a split/background part of an adjacent base line. */
function is_covered_by_neighbor(candidate_text: string, neighbor: LyricsLine | undefined): boolean {
	if (!neighbor) return false;
	const cand_words = extract_words(digits_for_number_words(candidate_text));
	if (cand_words.length === 0) return true;
	const check_against = (target: string) => {
		const target_words = extract_words(digits_for_number_words(target));
		if (target_words.length === 0) return false;
		// Check ordered subsequence / high containment inside neighbor
		let ti = 0;
		let matched = 0;
		for (const cw of cand_words) {
			while (ti < target_words.length && word_similarity(cw, target_words[ti]) < 0.7) ti++;
			if (ti < target_words.length) {
				matched++;
				ti++;
			}
		}
		return matched / cand_words.length >= 0.75;
	};
	return check_against(neighbor.text) || (neighbor.background ? check_against(neighbor.background.text) : false);
}

function is_adlib_gap_line(text: string): boolean {
	const stripped = strip_parens(text);
	if (stripped.length === 0) return true;
	const tokens = stripped.split(/\s+/u).map(t => t.replace(/[^\p{L}\p{N}]/gu, '')).filter(Boolean);
	return tokens.length > 0 && tokens.length <= 3 && tokens.every(t => VOCABLE_ADLIB_WORD_RE.test(t));
}

interface GapEntry {
	src_idx: number;
	line: LyricsLine;
	weight: number;
	offset_ms: number;
	service?: LyricsService;
}

/** Deduplicates and merges extra lines contributed by different sources within the same gap. */
function merge_gap_entries(
	entries: readonly GapEntry[],
	prev_line: LyricsLine | undefined,
	next_line: LyricsLine | undefined,
	synced_base: boolean,
	total_sources: number
): LyricsLine[] {
	if (entries.length === 0) return [];
	// Group matching extra lines across distinct sources while preserving repeated lines within one source
	const raw_groups: GapEntry[][] = [];
	for (const entry of entries) {
		if (is_covered_by_neighbor(entry.line.text, prev_line) || is_covered_by_neighbor(entry.line.text, next_line)) continue;
		const existing = raw_groups.find(g => !g.some(x => x.src_idx === entry.src_idx) && line_similarity(g[0].line.text, entry.line.text) >= 0.65);
		if (existing) existing.push(entry);
		else raw_groups.push([entry]);
	}
	if (raw_groups.length === 0) return [];

	// When 3+ compatible sources cover the song, require >=2 sources to agree on lone non-adlib lines
	// (while preserving single-source adlibs, user edits, and multi-line non-adlib omitted sections).
	const non_adlib_src_counts = new Map<number, number>();
	for (const group of raw_groups) {
		if (is_adlib_gap_line(group[0].line.text)) continue;
		for (const entry of group) non_adlib_src_counts.set(entry.src_idx, (non_adlib_src_counts.get(entry.src_idx) ?? 0) + 1);
	}
	// A timed line after the base's last one is an outro the other sources stop short of, not one they leave out
	const is_majority_or_valid_gap = (g: readonly GapEntry[]) =>
		g.length >= 2
		|| g.some(e => e.service === 'USER')
		|| is_adlib_gap_line(g[0].line.text)
		|| (non_adlib_src_counts.get(g[0].src_idx) ?? 0) >= 2
		|| (next_line === undefined && synced_base && g.some(e => e.line.start_ms != null));
	const groups = total_sources >= 3 ? raw_groups.filter(is_majority_or_valid_gap) : raw_groups;
	if (groups.length === 0) return [];

	const merged_lines = groups.map((group) => {
		// Pick richest timing version as group base
		const sorted = [...group].sort((a, b) => {
			const sa = SYNC_RANK[a.line.segments?.length ? 'WORD' : a.line.start_ms != null ? 'LINE' : 'NONE'];
			const sb = SYNC_RANK[b.line.segments?.length ? 'WORD' : b.line.start_ms != null ? 'LINE' : 'NONE'];
			return sb - sa || b.weight - a.weight;
		});
		const primary = sorted[0];
		const base_shifted = shift_line_timing(primary.line, primary.offset_ms);
		const others = sorted.slice(1).map(g => ({ line: g.line, weight: g.weight, offset_ms: g.offset_ms }));
		return merge_matched_line(base_shifted, primary.weight, others);
	});

	if (!synced_base) {
		return merged_lines.map(l => ({ text: l.text, start_ms: null, end_ms: null, ...(l.agent ? { agent: l.agent } : {}), ...(l.background ? { background: { text: l.background.text, start_ms: null, end_ms: null } } : {}) }));
	}

	// Ensure all inserted lines have monotonic timestamps fitting between prev_line and next_line
	const next_start = next_line?.start_ms ?? null;
	// Overlapping base lines (layered vocals) end after the next one starts: the next start is the floor then
	const prev_end_raw = prev_line ? (prev_line.end_ms ?? prev_line.start_ms) : null;
	const prev_end = prev_end_raw != null && next_start != null ? Math.min(prev_end_raw, next_start) : prev_end_raw;
	const n = merged_lines.length;
	const slot_start = prev_end ?? Math.max(0, (next_start ?? 0) - n * 2000);
	const slot_end = next_start ?? (slot_start + n * 2000);
	const span = Math.max(0, slot_end - slot_start);
	const step = n > 0 ? Math.floor(span / n) : 0;

	// Sources disagree on where their extra lines fall, so the clamped lines are put back in time order
	return merged_lines.map((line, i) => {
		if (line.start_ms != null) {
			const clamped_start = Math.max(prev_end ?? 0, next_start != null ? Math.min(line.start_ms, next_start) : line.start_ms);
			const clamped_end = line.end_ms == null ? null : Math.max(clamped_start, next_start != null ? Math.min(line.end_ms, next_start) : line.end_ms);
			return { ...line, start_ms: clamped_start, end_ms: clamped_end };
		}
		const start_ms = slot_start + i * step;
		const end_ms = i + 1 === n && next_start == null ? null : slot_start + (i + 1) * step;
		return { ...line, start_ms, end_ms };
	}).sort((a, b) => a.start_ms - b.start_ms);
}

function merge_songwriters(sources: readonly ParsedLyrics[]): string[] | undefined {
	const seen = new Set<string>();
	const out: string[] = [];
	for (const s of sources) {
		for (const w of s.songwriters ?? []) {
			const key = w.trim().toLowerCase();
			if (!key || seen.has(key)) continue;
			seen.add(key);
			out.push(w.trim());
		}
	}
	return out.length > 0 ? out : undefined;
}

/**
 * How much a source's words count: word-synced lyrics (Apple's TTML, mostly) are transcribed with more care, so one
 * counts as two line-synced or plain copies; a user's own edit outweighs any of them.
 */
const service_weight = (service: LyricsService | undefined, sync_type: SyncType): number =>
	service === 'USER' ? 3 : SYNC_RANK[sync_type] >= SYNC_RANK.WORD ? 2 : 1;

function merge_with_base(
	base: { parsed: ParsedLyrics; service?: LyricsService },
	others: readonly { parsed: ParsedLyrics; service?: LyricsService; weight?: number }[]
): ParsedLyrics {
	if (others.length === 0) return base.parsed;

	const base_lines = base.parsed.lines;
	const synced_base = base.parsed.sync_type !== 'NONE';
	const base_has_headers = base_lines.some(l => SECTION_HEADER_RE.test(l.text));
	const total_sources = 1 + others.length;

	// Per-base-line aligned sources, and per-gap extra lines (gap i is before base_lines[i]; gap N is trailing)
	const aligned_per_line: AlignedSourceLine[][] = base_lines.map(() => []);
	const gaps: GapEntry[][] = Array.from({ length: base_lines.length + 1 }, () => []);

	for (let src_idx = 0; src_idx < others.length; src_idx++) {
		const src = others[src_idx];
		const weight = src.weight ?? service_weight(src.service, src.parsed.sync_type);
		const alignment = align_lines(base_lines, src.parsed.lines);
		const matched_other = new Set<number>();

		for (let i = 0; i < base_lines.length; i++) {
			const j = alignment.base_to_other[i];
			if (j >= 0) {
				matched_other.add(j);
				aligned_per_line[i].push({ line: src.parsed.lines[j], weight, offset_ms: alignment.offset_ms });
			}
		}

		// Collect unmatched non-empty, non-header lines into the corresponding gap
		let last_base_idx = -1;
		for (let j = 0; j < src.parsed.lines.length; j++) {
			if (matched_other.has(j)) {
				// Advance last_base_idx to the base line that matched j
				const b_idx = alignment.base_to_other.indexOf(j, last_base_idx + 1);
				if (b_idx >= 0) last_base_idx = b_idx;
				continue;
			}
			const candidate_line = src.parsed.lines[j];
			if (candidate_line.text.trim().length === 0) continue;
			if (!base_has_headers && SECTION_HEADER_RE.test(candidate_line.text)) continue;
			gaps[last_base_idx + 1].push({ src_idx, line: candidate_line, weight, offset_ms: alignment.offset_ms, service: src.service });
		}
	}

	const base_weight = service_weight(base.service, base.parsed.sync_type);
	const merged_lines: LyricsLine[] = [];
	for (let i = 0; i < base_lines.length; i++) {
		merged_lines.push(...merge_gap_entries(gaps[i], i > 0 ? merged_lines.at(-1) : undefined, base_lines[i], synced_base, total_sources));
		let line = merge_matched_line(base_lines[i], base_weight, aligned_per_line[i]);
		// A source's inline `(no shit)` that the base sings as its own next line is not a background vocal too
		const next = base_lines.at(i + 1);
		if (line.background && !base_lines[i].background && next && line_similarity(line.background.text.replace(/[()]/gu, ''), next.text) >= 0.8) {
			const { background: _, ...rest } = line;
			line = rest;
		}
		merged_lines.push(line);
	}
	merged_lines.push(...merge_gap_entries(gaps[base_lines.length], merged_lines.at(-1), undefined, synced_base, total_sources));

	const songwriters = merge_songwriters([base.parsed, ...others.map(o => o.parsed)]);
	return {
		sync_type: base.parsed.sync_type,
		lines: merged_lines,
		...(songwriters ? { songwriters } : {})
	};
}

/**
 * Picks the candidate inside `level` whose text agrees best with all candidates in `all`
 * (so even `< 3` candidates in a sync tier can break ties using majority agreement from other tiers).
 */
function pick_level_consensus<T extends MergeCandidate>(level: readonly T[], all: readonly T[]): T {
	if (level.length <= 1 || all.length < 3) return level[0];
	let best = level[0];
	let best_total = -1;
	for (const candidate of level) {
		let total = 0;
		for (const other of all) {
			if (other.id !== candidate.id) total += lyrics_similarity(candidate.parsed, other.parsed);
		}
		if (total > best_total) {
			best_total = total;
			best = candidate;
		}
	}
	return best;
}

function pick_consensus_base<T extends MergeCandidate>(ranked: readonly T[]): T {
	const levels: T[][] = [];
	for (const c of ranked) {
		const last = levels.at(-1);
		if (last?.[0].sync_type === c.sync_type) last.push(c);
		else levels.push([c]);
	}

	for (const level of levels) {
		const candidate = pick_level_consensus(level, ranked);
		const others = ranked.filter(c => c.id !== candidate.id);
		const agreeing_with_candidate = others.filter(o => is_same_song(candidate.parsed, o.parsed)).length;
		if (others.length >= 2) {
			const consensus_other = pick_consensus(others);
			if (consensus_other) {
				const strong_group = [
					consensus_other,
					...others.filter(o => o.id !== consensus_other.id && lyrics_similarity(consensus_other.parsed, o.parsed) >= 0.55)
				];
				if (strong_group.length >= 2) {
					const mean_sim = strong_group.reduce((s, o) => s + lyrics_similarity(candidate.parsed, o.parsed), 0) / strong_group.length;
					const non_subset = candidate.parsed.lines.length >= strong_group[0].parsed.lines.length * 0.5;
					// Low text similarity alone is a censored or misspelled copy (`f***`, `untill`) when every other source
					// still takes it for the same song and it is no longer than theirs; a wrong song is one some of them
					// don't, and a longer one carries text they lack (KuGou's interleaved translations)
					const censored_copy = agreeing_with_candidate === others.length && candidate.parsed.lines.length <= strong_group[0].parsed.lines.length;
					if (agreeing_with_candidate === 0 || (non_subset && mean_sim < 0.35 && !censored_copy)) {
						continue;
					}
				}
			}
		}
		return candidate;
	}
	return pick_level_consensus(levels[0], ranked);
}

/**
 * Picks the best base candidate (respecting `rank_lyrics` and cross-source consensus, rejecting wrong-song
 * outliers; `'ILLUSI'` always wins while upgrading to the highest compatible sync), then merges all agreeing
 * candidates into a single best `ParsedLyrics`.
 */
export function merge_lyrics_candidates<T extends MergeCandidate>(candidates: readonly T[]): { base: T; merged: ParsedLyrics } | undefined {
	if (candidates.length === 0) return undefined;
	if (candidates.length === 1) return { base: candidates[0], merged: candidates[0].parsed };

	const ranked = rank_lyrics(candidates);
	const illusi_rows = ranked.filter(c => c.service === 'ILLUSI');
	if (illusi_rows.length > 0) {
		const illusi_base = illusi_rows[0];
		const raw_candidates = ranked.filter(c => c.service !== 'ILLUSI');
		const compatible_raw = raw_candidates.filter(c => is_same_song(illusi_base.parsed, c.parsed));
		if (compatible_raw.length === 0) {
			return { base: illusi_base, merged: illusi_base.parsed };
		}
		const highest_raw_rank = Math.max(...compatible_raw.map(c => SYNC_RANK[c.sync_type]));
		if (highest_raw_rank > SYNC_RANK[illusi_base.sync_type]) {
			const timing_base = pick_consensus_base(compatible_raw);
			const others = [illusi_base, ...compatible_raw.filter(c => c.id !== timing_base.id)];
			const merged = merge_with_base(
				{ parsed: timing_base.parsed, service: timing_base.service },
				others.map(c => ({ parsed: c.parsed, service: c.service }))
			);
			return { base: { ...illusi_base, sync_type: merged.sync_type }, merged };
		}
		const merged = merge_with_base(
			{ parsed: illusi_base.parsed, service: illusi_base.service },
			compatible_raw.map(c => ({ parsed: c.parsed, service: c.service }))
		);
		return { base: illusi_base, merged };
	}

	const chosen = pick_consensus_base(ranked);
	const compatible = ranked.filter(c => c.id !== chosen.id && is_same_song(chosen.parsed, c.parsed));
	const merged = merge_with_base(
		{ parsed: chosen.parsed, service: chosen.service },
		compatible.map(c => ({ parsed: c.parsed, service: c.service }))
	);
	return { base: chosen, merged };
}

/**
 * Incrementally merges newly arrived `incoming` lyrics into `current` lyrics: keeps/upgrades to the
 * richer sync type, fills in missing lines & adlibs, prefers uncensored words, and fixes misspellings.
 */
export function merge_lyrics(current: ParsedLyrics, incoming: ParsedLyrics, options: MergeOptions = {}): ParsedLyrics {
	if (!is_same_song(current, incoming)) return current;
	const current_rank = SYNC_RANK[current.sync_type];
	const incoming_rank = SYNC_RANK[incoming.sync_type];

	if (incoming_rank > current_rank) {
		return merge_with_base(
			{ parsed: incoming },
			[{ parsed: current, weight: options.prefer_incoming ? 0.9 : 1.05 }]
		);
	}
	return merge_with_base(
		{ parsed: current },
		[{ parsed: incoming, weight: options.prefer_incoming ? 1.5 : 1 }]
	);
}

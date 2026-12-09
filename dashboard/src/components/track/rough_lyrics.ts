export interface RoughLine { start_ms: number; end_ms: number; text: string; /** First line after a silence longer than a line */ stanza: boolean }

/** A line aims for about this long, in whole bars. */
const LINE_MS = 3000;

const median = (xs: number[]) => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)];

/** Bar starts: the downbeats, or every fourth beat when there are none. */
export function bar_starts(downbeats: number[] | null, beats: number[] | null): number[] {
	if (downbeats && downbeats.length >= 2) return downbeats;
	return (beats ?? []).filter((_, i) => i % 4 === 0);
}

/**
 * Whisper's words in order, broken into lines on the bar grid: a line holds the same number of bars (about
 * `LINE_MS` long) counted from the bar its first word lands in, and restarts after an empty bar. A word starting up
 * to half a beat before a bar belongs to that bar (a pickup). Without a grid, lines break on second-long gaps.
 */
export function rough_lyrics(words: string[], word_times: number[], bars: number[]): RoughLine[] {
	const spans = words.map((text, i) => ({ text: text.trim(), start: word_times[2 * i], end: word_times[2 * i + 1] }))
		.filter(w => w.text && Number.isFinite(w.start) && Number.isFinite(w.end));
	if (spans.length === 0) return [];
	const lines: RoughLine[] = [];
	let current: typeof spans = [];
	let stanza = false;
	const flush = (next_stanza: boolean) => {
		if (current.length) {
			const text = current.map(w => w.text).join(' ');
			lines.push({ start_ms: current[0].start, end_ms: current.at(-1)!.end, text: text[0].toUpperCase() + text.slice(1), stanza });
		}
		current = [];
		stanza = next_stanza;
	};

	if (bars.length < 2) {
		for (const w of spans) {
			const last = current.at(-1);
			if (last && (w.start - last.end >= 1000 || w.end - current[0].start > LINE_MS * 1.5)) flush(w.start - last.end >= 3000);
			current.push(w);
		}
		flush(false);
		return lines;
	}

	const bar_ms = median(bars.slice(1).map((b, i) => b - bars[i]));
	const per_line = Math.min(4, Math.max(1, Math.round(LINE_MS / bar_ms)));
	const lead = bar_ms / 8;
	const bar_of = (ms: number) => {
		if (ms < bars[0]) return Math.floor((ms - bars[0]) / bar_ms);
		const last = bars.length - 1;
		if (ms >= bars[last]) return last + Math.floor((ms - bars[last]) / bar_ms);
		let lo = 0, hi = last;
		while (lo < hi) {
			const mid = (lo + hi + 1) >> 1;
			if (bars[mid] <= ms) lo = mid;
			else hi = mid - 1;
		}
		return lo;
	};

	let phrase = 0;
	let last_bar = 0;
	for (const w of spans) {
		const b = bar_of(w.start + lead);
		if (current.length === 0) phrase = b;
		else if (b - last_bar >= 2) {
			flush(b - last_bar > per_line);
			phrase = b;
		} else if (b >= phrase + per_line) {
			flush(false);
			phrase += Math.floor((b - phrase) / per_line) * per_line;
		}
		current.push(w);
		last_bar = b;
	}
	flush(false);
	return lines;
}

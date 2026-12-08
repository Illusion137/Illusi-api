export interface LyricLine { start_ms: number | null; end_ms: number | null; text: string }

/** `mm:ss.xx`, `hh:mm:ss.xxx` or `12.5s` (TTML clock values) in ms; null when unreadable. */
export function clock_ms(value: string | null | undefined): number | null {
	if (!value) return null;
	const v = value.trim();
	if (/^[\d.]+s$/u.test(v)) return Math.round(parseFloat(v) * 1000);
	const parts = v.split(':').map(Number);
	if (parts.some(n => !Number.isFinite(n))) return null;
	const seconds = parts.reduce((acc, n) => acc * 60 + n, 0);
	return Math.round(seconds * 1000);
}

/** LRC (`[mm:ss.xx]` lines; enhanced `<mm:ss.xx>` word tags are dropped). */
export function parse_lrc(raw: string): LyricLine[] {
	const lines: LyricLine[] = [];
	for (const row of raw.split(/\r?\n/u)) {
		const stamps = [...row.matchAll(/\[(\d{1,3}:\d{1,2}(?:[.:]\d{1,3})?)\]/gu)];
		const text = row.replace(/\[[^\]]*\]/gu, '').replace(/<\d{1,3}:\d{1,2}(?:[.:]\d{1,3})?>/gu, '').trim();
		if (stamps.length === 0) {
			if (text && !/^\[[a-z]+:/iu.test(row)) lines.push({ start_ms: null, end_ms: null, text });
			continue;
		}
		for (const s of stamps) lines.push({ start_ms: clock_ms(s[1].replace(/:(\d{1,3})$/u, '.$1')), end_ms: null, text });
	}
	return lines.sort((a, b) => (a.start_ms ?? 0) - (b.start_ms ?? 0));
}

/** TTML `<p begin end>` lines (spans joined); needs a DOM, so only in the browser. */
export function parse_ttml(raw: string): LyricLine[] {
	const doc = new DOMParser().parseFromString(raw, 'application/xml');
	if (doc.querySelector('parsererror')) return [];
	return [...doc.getElementsByTagName('p')].map((p) => {
		const spans = [...p.getElementsByTagName('span')].filter(s => !s.getAttribute('ttm:role') && !s.closest('[ttm\\:role]'));
		const text = (spans.length ? spans.map(s => s.textContent ?? '').join(' ') : p.textContent ?? '').replace(/\s+/gu, ' ').trim();
		return { start_ms: clock_ms(p.getAttribute('begin')), end_ms: clock_ms(p.getAttribute('end')), text };
	}).filter(l => l.text);
}

export function parse_lyrics(format: string, raw: string): LyricLine[] {
	if (format === 'TTML') return parse_ttml(raw);
	if (format === 'LRC') return parse_lrc(raw);
	return raw.split(/\r?\n/u).map(text => ({ start_ms: null, end_ms: null, text: text.trim() })).filter(l => l.text);
}

/** Index of the line playing at `ms`: the last one that started. */
export function current_line(lines: LyricLine[], ms: number): number {
	let found = -1;
	for (let i = 0; i < lines.length; i++) {
		const s = lines[i].start_ms;
		if (s === null) continue;
		if (s <= ms) found = i;
		else break;
	}
	return found;
}

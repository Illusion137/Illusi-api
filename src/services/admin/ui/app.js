'use strict';

const API = '/api/v1';
const REFRESH_KEY = 'illusi_admin_refresh';

// ---- DOM ----

function h(tag, attrs, ...children) {
	const el = document.createElement(tag);
	for (const [k, v] of Object.entries(attrs ?? {})) {
		if (v == null || v === false) continue;
		if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
		else if (k === 'class') el.className = v;
		else if (k in el && typeof v !== 'string') el[k] = v;
		else el.setAttribute(k, v === true ? '' : v);
	}
	append(el, children);
	return el;
}

function append(el, children) {
	for (const c of children.flat(Infinity)) {
		if (c == null || c === false) continue;
		el.append(c instanceof Node ? c : document.createTextNode(String(c)));
	}
}

function replace(el, ...children) {
	el.replaceChildren();
	append(el, children);
}

/**
 * Swaps `el`'s content for fresher content of the same kind (after an action or a reload) without losing the place:
 * the page's scroll position and the sideways scroll of each table in it are put back.
 */
function rerender(el, ...children) {
	const { scrollX, scrollY } = window;
	const wraps = [...el.querySelectorAll('.table-wrap')].map(w => [w.scrollLeft, w.scrollTop]);
	replace(el, ...children);
	el.querySelectorAll('.table-wrap').forEach((w, i) => { if (wraps[i]) [w.scrollLeft, w.scrollTop] = wraps[i]; });
	window.scrollTo(scrollX, scrollY);
}

/** A placeholder while the first load runs; a reload keeps the old content on screen until the new one arrives. */
function loading(el, placeholder) {
	if (el.childElementCount === 0) replace(el, placeholder);
}

/** Pager clicks start the new page at its top. */
const to_top = go => (page) => {
	go(page);
	window.scrollTo(0, 0);
};

// ---- Kept state and scroll ----

const STATE_PREFIX = 'illusi_admin:';

/** What `keep` last saved under `key` in this tab, over `defaults`: filters, pages and searches survive leaving a view. */
function kept(key, defaults) {
	try {
		const saved = JSON.parse(sessionStorage.getItem(STATE_PREFIX + key) ?? 'null');
		if (saved && typeof saved === 'object') return { ...defaults, ...saved };
	} catch { /* storage off: start fresh */ }
	return { ...defaults };
}

function keep(key, state) {
	try {
		sessionStorage.setItem(STATE_PREFIX + key, JSON.stringify(state));
	} catch { /* storage off: nothing kept */ }
}

/**
 * Each history entry remembers where the page was scrolled, so Back lands where you left and a new page starts at the
 * top. Lists that outlive a page (marked `data-scroll`, like the table list) keep their own scroll, so picking an
 * entry near the bottom doesn't throw the list back to the top. Content arrives after the page is built, so the
 * position is put back once the page is tall enough, unless you scroll first.
 */
const page_scroll = new Map(Object.entries(kept('scroll', {})));
const list_scroll = new Map();
const settled_lists = new WeakSet();
let entry_key = null;
let pending_scroll = null;
history.scrollRestoration = 'manual';

function remember_scroll() {
	if (!entry_key) return;
	page_scroll.set(entry_key, window.scrollY);
	while (page_scroll.size > 100) page_scroll.delete(page_scroll.keys().next().value);
	keep('scroll', Object.fromEntries(page_scroll));
	document.querySelectorAll('[data-scroll]').forEach((el) => { list_scroll.set(el.dataset.scroll, el.scrollTop); });
}

/** Called as a page is entered (hashchange or load): saves the page being left and finds where the new one was. */
function enter_entry() {
	remember_scroll();
	let key = history.state?.admin_key;
	if (!key) {
		key = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;
		history.replaceState({ ...history.state, admin_key: key }, '');
	}
	entry_key = key;
	pending_scroll = page_scroll.get(key) ?? 0;
	window.scrollTo(0, 0);
	if (pending_scroll === 0) pending_scroll = null;
}

function settle_scroll() {
	document.querySelectorAll('[data-scroll]').forEach((el) => {
		if (settled_lists.has(el) || el.scrollHeight <= el.clientHeight) return;
		settled_lists.add(el);
		el.scrollTop = list_scroll.get(el.dataset.scroll) ?? 0;
	});
	if (pending_scroll !== null && document.documentElement.scrollHeight - window.innerHeight >= pending_scroll) {
		window.scrollTo(0, pending_scroll);
		pending_scroll = null;
	}
}

let settle_queued = false;
new MutationObserver(() => {
	if (settle_queued) return;
	settle_queued = true;
	requestAnimationFrame(() => {
		settle_queued = false;
		settle_scroll();
	});
}).observe(document.body, { childList: true, subtree: true });
for (const type of ['wheel', 'touchmove', 'keydown', 'mousedown']) window.addEventListener(type, () => { pending_scroll = null; }, { passive: true });
window.addEventListener('pagehide', remember_scroll);

// ---- Service ids ----

const SERVICE_URLS = {
	youtube_id: (v, kind) => kind === 'artist' ? `https://www.youtube.com/channel/${v}` : kind === 'album' ? `https://music.youtube.com/playlist?list=${v}` : `https://www.youtube.com/watch?v=${v}`,
	spotify_id: (v, kind) => kind ? `https://open.spotify.com/${kind}/${v}` : null,
	soundcloud_permalink: v => `https://soundcloud.com/${v}`,
	deezer_id: (v, kind) => kind ? `https://www.deezer.com/${kind}/${v}` : null,
	tidal_id: (v, kind) => kind ? `https://tidal.com/browse/${kind}/${v}` : null,
	genius_id: (v, kind) => kind === 'track' ? `https://genius.com/songs/${v}` : kind === 'artist' ? `https://genius.com/artists/${v}` : null
};

const ENTITY_TABLES = { tracks_table: 'track', albums_table: 'album', artists_table: 'artist' };
const SERVICE_ID_META = ['illusi_id', 'created_at', 'modified_at'];

/** An entity's filled service ids as chips, each linking out where the service has a page for it. */
function service_ids_chips(ids, kind) {
	const entries = Object.entries(ids ?? {}).filter(([c, v]) => v != null && v !== '' && !SERVICE_ID_META.includes(c));
	if (entries.length === 0) return h('span', { class: 'muted small' }, 'no service ids');
	return h('div', { class: 'sids' }, entries.map(([c, v]) => {
		const url = SERVICE_URLS[c]?.(encodeURIComponent(String(v)).replace(/%2F/gu, '/'), kind);
		return h('span', { class: 'sid', title: `${c}: ${v}` },
			h('span', { class: 'sid-k' }, c.replace(/_id$/u, '')),
			url ? h('a', { href: url, target: '_blank', rel: 'noopener noreferrer', onclick: e => e.stopPropagation() }, String(v)) : h('span', null, String(v)));
	}));
}

/** Service ids of many entities in one call: `{ [illusi_id]: { column: value } }`. */
async function service_ids_of(ids) {
	const unique_ids = [...new Set(ids.filter(Boolean))];
	if (unique_ids.length === 0) return {};
	const out = {};
	for (let i = 0; i < unique_ids.length; i += 500) Object.assign(out, (await api('POST', '/admin/service_ids/batch', { ids: unique_ids.slice(i, i + 500) })).items);
	return out;
}

function toast(message, kind = '') {
	const el = h('div', { class: `toast ${kind}` }, message);
	document.body.append(el);
	setTimeout(() => el.remove(), 4000);
}

function json(value) {
	return h('pre', null, JSON.stringify(value, null, 2));
}

function badge(text, kind = '') {
	return h('span', { class: `badge ${kind}` }, text);
}

function status_badge(ok, yes = 'ok', no = 'down') {
	return badge(ok ? yes : no, ok ? 'ok' : 'bad');
}

function kv(pairs) {
	return h('dl', { class: 'kv' }, pairs.filter(Boolean).map(([k, v]) => [h('dt', null, k), h('dd', null, v ?? h('span', { class: 'muted' }, '—'))]));
}

function select(options, value, onchange) {
	return h('select', { onchange: e => onchange(e.target.value) },
		options.map(o => {
			const [v, label] = Array.isArray(o) ? o : [o, o];
			return h('option', { value: v, selected: v === value }, label);
		}));
}

function link_track(id, label) {
	return h('a', { href: `#/tracks/${id}` }, label ?? id);
}

function short_id(id) {
	return id ? String(id).slice(0, 8) : '';
}

// ---- Formatting ----

function ago(value) {
	if (!value) return '—';
	const s = Math.round((Date.now() - new Date(value).getTime()) / 1000);
	if (s < 0) return 'just now';
	if (s < 60) return `${s}s ago`;
	if (s < 3600) return `${Math.floor(s / 60)}m ago`;
	if (s < 86400) return `${Math.floor(s / 3600)}h ago`;
	return `${Math.floor(s / 86400)}d ago`;
}

function duration(s) {
	const d = Math.floor(s / 86400);
	const hrs = Math.floor(s % 86400 / 3600);
	const m = Math.floor(s % 3600 / 60);
	if (d > 0) return `${d}d ${hrs}h`;
	if (hrs > 0) return `${hrs}h ${m}m`;
	return `${m}m ${s % 60}s`;
}

function bytes(n) {
	if (n < 1024) return `${n} B`;
	if (n < 1024 ** 2) return `${(n / 1024).toFixed(1)} KB`;
	if (n < 1024 ** 3) return `${(n / 1024 ** 2).toFixed(1)} MB`;
	return `${(n / 1024 ** 3).toFixed(2)} GB`;
}

function datetime(value) {
	if (!value) return '—';
	const d = new Date(value);
	return h('span', { title: d.toISOString() }, d.toLocaleString());
}

function ms(n) {
	if (n == null) return '—';
	const s = Math.round(n / 1000);
	return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

function preview(value) {
	if (value === null || value === undefined) return 'null';
	if (typeof value === 'string') return value;
	return JSON.stringify(value);
}

// ---- API ----

class ApiError extends Error {
	constructor(status, message, body) {
		super(message);
		this.status = status;
		this.body = body;
	}
}

const auth = {
	access: null,
	refresh: (() => { try { return sessionStorage.getItem(REFRESH_KEY); } catch { return null; } })(),
	set(tokens) {
		this.access = tokens?.access_token ?? null;
		this.refresh = tokens?.refresh_token ?? null;
		try {
			if (this.refresh) sessionStorage.setItem(REFRESH_KEY, this.refresh);
			else sessionStorage.removeItem(REFRESH_KEY);
		} catch { /* storage unavailable: the session lasts until reload */ }
	}
};

let refreshing = null;

function refresh_tokens() {
	refreshing ??= (async () => {
		if (!auth.refresh) throw new ApiError(401, 'signed out');
		const res = await fetch(`${API}/auth/refresh`, {
			method: 'POST',
			headers: { 'content-type': 'application/json' },
			body: JSON.stringify({ refresh_token: auth.refresh })
		});
		if (!res.ok) {
			auth.set(null);
			throw new ApiError(401, 'session expired');
		}
		auth.set(await res.json());
	})().finally(() => { refreshing = null; });
	return refreshing;
}

async function api(method, path, body, retry = true) {
	if (!auth.access && auth.refresh) await refresh_tokens();
	const headers = {};
	if (auth.access) headers.authorization = `Bearer ${auth.access}`;
	if (body !== undefined) headers['content-type'] = 'application/json';
	const res = await fetch(`${API}${path}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
	if (res.status === 401 && retry && auth.refresh) {
		auth.access = null;
		await refresh_tokens();
		return api(method, path, body, false);
	}
	const text = await res.text();
	let data = null;
	try {
		data = text ? JSON.parse(text) : null;
	} catch {
		data = text;
	}
	if (res.status === 401) {
		auth.set(null);
		render();
	}
	if (!res.ok) throw new ApiError(res.status, data?.error ?? res.statusText, data);
	return data;
}

function qs(params) {
	const s = new URLSearchParams();
	for (const [k, v] of Object.entries(params)) if (v !== undefined && v !== null && v !== '') s.set(k, String(v));
	const out = s.toString();
	return out ? `?${out}` : '';
}

/** Runs an action from a button: disables it meanwhile and reports failures. */
async function act(button, fn, success) {
	if (button) button.disabled = true;
	try {
		const result = await fn();
		if (success) toast(success);
		return result;
	} catch (err) {
		toast(err.message, 'bad');
		throw err;
	} finally {
		if (button) button.disabled = false;
	}
}

function error_view(err) {
	return h('div', { class: 'card error' }, `${err.status ? `${err.status}: ` : ''}${err.message}`);
}

// ---- Shell ----

const PAGES = [
	['status', 'Status'],
	['logs', 'Logs'],
	['backups', 'Backups'],
	['review', 'Review'],
	['backpack', 'Backpack'],
	['tracks', 'Tracks'],
	['users', 'Users'],
	['tables', 'Tables'],
	['audit', 'Audit log']
];

const app = document.getElementById('app');
let me = null;
let cleanup = null;
let nav_counts = {};

async function render() {
	enter_entry();
	cleanup?.();
	cleanup = null;
	hide_fk_preview();
	if (!auth.access && !auth.refresh) {
		me = null;
		replace(app, login_view());
		return;
	}
	if (!me) {
		try {
			me = await api('GET', '/auth/me');
			await api('GET', '/admin/status');
		} catch (err) {
			if (err.status === 403) {
				toast(err.body?.code === 'EMAIL_NOT_VERIFIED' ? 'Confirm your email address first' : 'This account is not an admin', 'bad');
				await logout();
				return;
			}
			if (!auth.refresh) {
				replace(app, login_view());
				return;
			}
			replace(app, h('main', null, error_view(err)));
			return;
		}
	}
	const [name, ...params] = location.hash.replace(/^#\/?/u, '').split('/').map(decodeURIComponent);
	const page = PAGES.some(([p]) => p === name) ? name : 'status';
	const main = h('main');
	replace(app, h('div', { class: 'layout' }, sidebar(page), main));
	cleanup = VIEWS[page](main, params.filter(Boolean)) ?? null;
}

function sidebar(active) {
	return h('nav', { class: 'sidebar' },
		h('div', { class: 'brand' }, 'Illusi Admin'),
		PAGES.map(([p, label]) => h('a', { href: `#/${p}`, class: p === active ? 'active' : '' },
			label, nav_counts[p] ? badge(String(nav_counts[p]), p === active ? '' : 'warn') : null)),
		h('div', { class: 'spacer' }),
		h('div', { class: 'who' }, me?.email ?? ''),
		h('a', { href: '#', onclick: (e) => { e.preventDefault(); void logout(); } }, 'Sign out'));
}

async function logout() {
	if (auth.access) await api('POST', '/auth/logout', undefined, false).catch(() => undefined);
	auth.set(null);
	me = null;
	render();
}

function login_view() {
	const error = h('div', { class: 'error small' });
	const email = h('input', { type: 'email', placeholder: 'Email', autocomplete: 'username', required: true });
	const password = h('input', { type: 'password', placeholder: 'Password', autocomplete: 'current-password', required: true });
	const submit = h('button', { class: 'primary', type: 'submit' }, 'Sign in');
	const form = h('form', {
		onsubmit: async (e) => {
			e.preventDefault();
			submit.disabled = true;
			error.textContent = '';
			try {
				const res = await fetch(`${API}/auth/login`, {
					method: 'POST',
					headers: { 'content-type': 'application/json' },
					body: JSON.stringify({ email: email.value, password: password.value, device_name: 'Admin dashboard' })
				});
				const body = await res.json().catch(() => ({}));
				if (!res.ok) throw new Error(body.error ?? `sign-in failed (${res.status})`);
				auth.set(body);
				render();
			} catch (err) {
				error.textContent = err.message;
			} finally {
				submit.disabled = false;
			}
		}
	}, email, password, submit, error);
	setTimeout(() => email.focus());
	return h('div', { class: 'login' }, h('h1', null, 'Illusi Admin'), form);
}

window.addEventListener('hashchange', () => render());

/** Calls `fn` now and every `interval_ms` while the page is visible; returns a stop function. */
function poll(fn, interval_ms) {
	let timer = null;
	let stopped = false;
	const tick = async () => {
		if (stopped) return;
		if (document.visibilityState === 'visible') await fn().catch(() => undefined);
		if (!stopped) timer = setTimeout(tick, interval_ms);
	};
	void tick();
	return () => {
		stopped = true;
		clearTimeout(timer);
	};
}

function pager(data, page, go) {
	if (!data.total && !data.has_more) return null;
	const pages = data.total != null ? Math.max(1, Math.ceil(data.total / data.limit)) : null;
	return h('div', { class: 'row', style: 'margin-top:12px' },
		h('button', { class: 'small', disabled: page <= 1, onclick: () => go(page - 1) }, '← Prev'),
		h('span', { class: 'muted small' }, pages ? `Page ${page} of ${pages} · ${data.total} total` : `Page ${page}`),
		h('button', { class: 'small', disabled: !data.has_more, onclick: () => go(page + 1) }, 'Next →'));
}

// ---- Status ----

function status_view(main) {
	const body = h('div', { class: 'stack' }, h('div', { class: 'empty' }, 'Loading…'));
	const updated = h('span', { class: 'muted small' });
	main.append(h('h1', null, 'System status', updated), body);
	return poll(async () => {
		try {
			const s = await api('GET', '/admin/status');
			const open_reviews = Object.values(s.queues.review).reduce((a, b) => a + b, 0);
			const backups = s.backups.ok ? 0 : '!';
			if (nav_counts.review !== open_reviews || nav_counts.backpack !== s.queues.backpacked_tracks || nav_counts.backups !== backups) {
				nav_counts = { review: open_reviews, backpack: s.queues.backpacked_tracks, backups };
				main.parentElement?.querySelector('nav')?.replaceWith(sidebar('status'));
			}
			replace(updated, `updated ${new Date(s.time).toLocaleTimeString()} · refreshes every 15s`);
			replace(body, status_cards(s));
		} catch (err) {
			replace(body, error_view(err));
		}
	}, 15_000);
}

function status_cards(s) {
	const p = s.process;
	const d = s.disk;
	const disk_used = d.total_gb ? (d.total_gb - d.free_gb) / d.total_gb : 0;
	const disk_class = d.uploads_refused ? 'bad' : d.ok ? '' : 'warn';
	const overall = s.database.ok && s.analyzer.ok && d.ok && s.backups.ok && !p.draining && s.leaders.every(l => l.held || l.role === 'background_services' && !p.background_services);

	return [
		h('div', { class: 'card spread' },
			h('div', { class: 'row' }, h('h2', { style: 'margin:0' }, overall ? 'All systems operational' : 'Attention needed'), status_badge(overall, 'healthy', 'degraded')),
			h('span', { class: 'muted' }, `version ${p.version} · ${p.environment}`)),
		h('div', { class: 'grid' },
			h('div', { class: 'card' },
				h('div', { class: 'spread' }, h('h2', null, 'API process'), p.draining ? badge('draining', 'warn') : badge('serving', 'ok')),
				kv([
					['Host', h('span', { class: 'mono' }, p.host)],
					['Uptime', duration(p.uptime_s)],
					['Node', p.node],
					['Memory', `${p.memory_mb.rss} MB RSS · ${p.memory_mb.heap_used} MB heap`],
					['PID', p.pid]
				]),
				h('p', { class: 'muted small' }, 'The replica that answered this request.')),
			h('div', { class: 'card' },
				h('div', { class: 'spread' }, h('h2', null, 'Database'), status_badge(s.database.ok)),
				kv([
					['Latency', `${s.database.latency_ms} ms`],
					['Size', `${s.database.size_gb} GB`],
					['Pool', `${s.database.pool.total} open · ${s.database.pool.idle} idle · ${s.database.pool.waiting} waiting`],
					s.database.error && ['Error', h('span', { class: 'error' }, s.database.error)]
				])),
			h('div', { class: 'card' },
				h('div', { class: 'spread' }, h('h2', null, 'Analyzer'), status_badge(s.analyzer.ok, 'reachable', 'unreachable')),
				kv([['Latency', `${s.analyzer.latency_ms} ms`], ['URL', h('span', { class: 'mono' }, s.analyzer.url)]])),
			h('div', { class: 'card' },
				h('div', { class: 'spread' }, h('h2', null, 'Disk'), d.error ? badge('unknown', 'bad') : d.uploads_refused ? badge('uploads refused', 'bad') : status_badge(d.ok, 'ok', 'low')),
				d.error ? h('p', { class: 'error' }, d.error) : [
					h('div', { class: `bar ${disk_class}` }, h('div', { style: `width:${Math.round(disk_used * 100)}%` })),
					kv([
						['Free', `${d.free_gb} GB of ${d.total_gb} GB`],
						['Alert below', `${d.warn_below_gb} GB`],
						['Uploads refused below', `${d.uploads_refused_below_gb} GB`],
						['Path', h('span', { class: 'mono' }, d.path)]
					])
				]),
			backup_card(s.backups, true)),
		h('div', { class: 'grid' },
			h('div', { class: 'card' },
				h('h2', null, 'Work queues'),
				kv([
					['Open review items', h('a', { href: '#/review' }, String(Object.values(s.queues.review).reduce((a, b) => a + b, 0)))],
					...Object.entries(s.queues.review).map(([k, n]) => [h('span', { class: 'small' }, `· ${k}`), String(n)]),
					['Service id conflicts', `${s.queues.service_id_conflicts.open ?? 0} open · ${s.queues.service_id_conflicts.deferred ?? 0} deferred`],
					['Backpacked tracks', h('a', { href: '#/backpack' }, String(s.queues.backpacked_tracks))],
					['Exports', `${s.queues.exports.PENDING ?? 0} pending · ${s.queues.exports.RUNNING ?? 0} running · ${s.queues.exports.FAILED ?? 0} failed`],
					['Users', h('a', { href: '#/users' }, `${s.queues.users.total} (${s.queues.users.unverified} unverified)`)],
					['Animated covers', `${s.queues.animated_artwork.found ?? 0} found · ${s.queues.animated_artwork.none ?? 0} none · ${s.queues.animated_artwork.failed ?? 0} failed`]
				])),
			h('div', { class: 'card' },
				h('h2', null, 'Leader roles'),
				h('table', null,
					h('thead', null, h('tr', null, h('th', null, 'Role'), h('th', null, 'Holder'), h('th', null, 'Since'))),
					h('tbody', null, s.leaders.map(l => h('tr', null,
						h('td', null, l.role),
						h('td', null, l.held ? h('span', { class: 'mono' }, l.client_addr ?? 'local') : badge('nobody', 'bad')),
						h('td', null, l.held ? ago(l.since) : '—')))))),
			h('div', { class: 'card' },
				h('h2', null, 'Log activity today'),
				s.logs.length === 0
					? h('p', { class: 'muted' }, 'No log files yet today.')
					: h('table', null,
						h('thead', null, h('tr', null, h('th', null, 'Service'), h('th', null, 'Last write'), h('th', { class: 'num' }, 'Size'))),
						h('tbody', null, s.logs.map((l) => {
							const stale = Date.now() - new Date(l.last_write).getTime() > 30 * 60_000;
							return h('tr', null,
								h('td', null, h('a', { href: `#/logs/${l.service}` }, l.service)),
								h('td', null, stale ? badge(ago(l.last_write), 'warn') : ago(l.last_write)),
								h('td', { class: 'num' }, bytes(l.size)));
						}))))),
		h('div', { class: 'card' },
			h('h2', null, 'Database connections by process'),
			h('div', { style: 'overflow-x:auto' }, h('table', null,
				h('thead', null, h('tr', null, h('th', null, 'Application'), h('th', null, 'Address'), h('th', { class: 'num' }, 'Connections'), h('th', { class: 'num' }, 'Active'), h('th', null, 'Oldest'))),
				h('tbody', null, s.database.connections.map(c => h('tr', null,
					h('td', { class: 'mono' }, c.application_name),
					h('td', { class: 'mono' }, c.client_addr ?? 'local'),
					h('td', { class: 'num' }, c.connections),
					h('td', { class: 'num' }, c.active),
					h('td', null, ago(c.since))))))))
	];
}

// ---- Backups ----

/** The newest scheduled dump and the last backup run; `link` adds a way to the Backups page (on the status page). */
function backup_card(b, link = false) {
	const last = b.last_run;
	return h('div', { class: 'card' },
		h('div', { class: 'spread' }, h('h2', null, 'Database backups'), status_badge(b.ok, 'ok', b.newest ? 'failing' : 'none')),
		kv([
			['Newest dump', b.newest
				? [stale_badge(b.newest.taken_at, b.stale_after_hours), ' ', h('span', { class: 'muted small' }, bytes(b.newest.size))]
				: h('span', { class: 'error' }, 'none')],
			['Last run', last ? [status_badge(last.ok, 'ok', `failed (exit ${last.exit_code})`), ' ', ago(last.finished_at)] : h('span', { class: 'muted' }, 'not recorded yet')],
			last && !last.ok && ['Error', h('span', { class: 'error mono small' }, last.message)],
			b.error && ['Error', h('span', { class: 'error' }, b.error)]
		]),
		h('p', { class: 'muted small' }, `Daily at 02:30. Stale after ${b.stale_after_hours} h.`, link ? [' ', h('a', { href: '#/backups' }, 'All backups →')] : null));
}

function stale_badge(taken_at, stale_after_hours) {
	const stale = Date.now() - new Date(taken_at).getTime() > stale_after_hours * 3600_000;
	return stale ? badge(ago(taken_at), 'bad') : h('span', null, ago(taken_at));
}

function backup_table(files, empty) {
	if (files.length === 0) return h('p', { class: 'muted' }, empty);
	return h('div', { class: 'table-wrap' }, h('table', null,
		h('thead', null, h('tr', null, h('th', null, 'File'), h('th', null, 'Taken'), h('th', null, 'Age'), h('th', { class: 'num' }, 'Size'), h('th', null, 'Kind'))),
		h('tbody', null, files.map(f => h('tr', null,
			h('td', { class: 'mono' }, f.name),
			h('td', null, datetime(f.taken_at)),
			h('td', null, ago(f.taken_at)),
			h('td', { class: 'num' }, bytes(f.size)),
			h('td', null, f.scheduled ? badge('daily', 'info') : badge('manual'), ' ', f.encrypted ? badge('encrypted', 'ok') : badge('plain', 'warn')))))));
}

function backups_view(main) {
	const body = h('div', { class: 'stack' }, h('div', { class: 'empty' }, 'Loading…'));
	const updated = h('span', { class: 'muted small' });
	main.append(h('h1', null, 'Backups', updated), body);
	return poll(async () => {
		try {
			const b = await api('GET', '/admin/backups');
			replace(updated, `updated ${new Date().toLocaleTimeString()} · refreshes every 60s`);
			const rt = b.restore_test;
			rerender(body,
				h('div', { class: 'grid' },
					backup_card(b),
					h('div', { class: 'card' },
						h('div', { class: 'spread' }, h('h2', null, 'Restore test'), rt ? status_badge(rt.ok, 'passed', 'failed') : badge('not run yet')),
						kv([
							['Last run', rt ? ago(rt.finished_at) : null],
							['Result', rt ? h('span', { class: rt.ok ? '' : 'error' }, rt.message) : null]
						]),
						h('p', { class: 'muted small' }, 'Monthly: restores the newest dump into a throwaway Postgres and compares row counts.')),
					h('div', { class: 'card' },
						h('div', { class: 'spread' }, h('h2', null, 'Off-site copy'),
							!b.bucket.configured ? badge('off', 'warn') : b.bucket.error ? badge('unreachable', 'bad') : status_badge(b.bucket.files.length > 0, `${b.bucket.files.length} dumps`, 'empty')),
						b.bucket.configured
							? kv([
								['Bucket', h('span', { class: 'mono' }, b.bucket.bucket)],
								['Newest', b.bucket.files[0] ? stale_badge(b.bucket.files[0].taken_at, b.stale_after_hours) : null],
								b.bucket.error && ['Error', h('span', { class: 'error' }, b.bucket.error)]
							])
							: h('p', { class: 'muted' }, 'BACKUP_S3_ENDPOINT is empty: dumps stay on this VPS only.'))),
				h('div', { class: 'card' },
					h('h2', null, 'On this VPS'),
					h('p', { class: 'muted small' }, h('span', { class: 'mono' }, b.dir), ' · 7 daily, then one a week up to 21 days. Manual dumps are never pruned.'),
					backup_table(b.local, 'No dumps.')),
				b.bucket.configured && h('div', { class: 'card' },
					h('h2', null, 'In the bucket'),
					b.bucket.error ? h('p', { class: 'error' }, b.bucket.error) : backup_table(b.bucket.files, 'No dumps.')),
				h('p', { class: 'muted small' }, 'Restore: ', h('span', { class: 'mono' }, 'scripts/backup.sh decrypt <file> | scripts/compose.sh exec -T db pg_restore --clean --if-exists -U illusi -d illusi')));
		} catch (err) {
			replace(body, error_view(err));
		}
	}, 60_000);
}

// ---- Logs ----

function logs_view(main, [service_param]) {
	const today = new Date().toISOString().slice(0, 10);
	const f = { ...kept('logs', { service: 'api', level: 'info', access: false, scope: '', request_id: '', user_id: '', q: '' }), day: today };
	if (service_param) f.service = service_param;
	let files = [];
	let rows = [];
	let last_line = null;
	let has_more = false;
	let stop_tail = null;

	const tbody = h('tbody');
	const footer = h('div', { class: 'row', style: 'margin-top:12px' });
	const status = h('span', { class: 'muted small' });
	const controls = h('div', { class: 'toolbar' });

	const input = (key, placeholder, width = '160px') => h('input', {
		value: f[key], placeholder, style: `width:${width}`,
		oninput: (e) => { f[key] = e.target.value.trim(); },
		onkeydown: (e) => { if (e.key === 'Enter') void load(); }
	});

	const draw_controls = () => {
		const services = [...new Set(files.map(x => x.service))];
		if (!services.includes(f.service)) services.unshift(f.service);
		const days = [...new Set(files.filter(x => x.service === f.service).map(x => x.day))];
		if (!days.includes(f.day)) days.unshift(f.day);
		const tail = h('label', { class: 'check' }, h('input', {
			type: 'checkbox', checked: stop_tail !== null, disabled: f.day !== today,
			onchange: (e) => { if (e.target.checked) start_tail(); else stop_tailing(); }
		}), 'Live tail');
		replace(controls,
			select(services, f.service, (v) => { f.service = v; void load(); }),
			select(days, f.day, (v) => { f.day = v; stop_tailing(); void load(); }),
			select([['debug', 'debug+'], ['info', 'info+'], ['warn', 'warn+'], ['error', 'error']], f.level, (v) => { f.level = v; void load(); }),
			h('label', { class: 'check' }, h('input', { type: 'checkbox', checked: f.access, onchange: (e) => { f.access = e.target.checked; void load(); } }), 'Access log'),
			input('scope', 'scope', '110px'),
			input('request_id', 'request id'),
			input('user_id', 'user id'),
			input('q', 'text contains…', '200px'),
			h('button', { class: 'primary', onclick: () => void load() }, 'Search'),
			tail);
	};

	const level_class = e => e.level === 'error' ? 'lvl-error' : e.level === 'warn' ? 'lvl-warn' : e.level === 'debug' ? 'lvl-debug' : '';

	const message = (e) => {
		if (e.scope === 'access') return `${e.method} ${e.path} → ${e.status} ${e.duration_ms}ms${e.aborted ? ' (aborted)' : ''}`;
		const data = e.data === undefined ? '' : ` ${typeof e.data === 'object' && e.data?.message ? e.data.message : preview(e.data)}`;
		return `${e.msg ?? ''}${data}`;
	};

	const filter_by = (key, value) => (ev) => {
		ev.stopPropagation();
		f[key] = value;
		draw_controls();
		void load();
	};

	const row_el = ({ line, entry: e }) => {
		const tr = h('tr', { class: `log-row clickable ${level_class(e)}` },
			h('td', { class: 'nowrap muted' }, e.time ? new Date(e.time).toLocaleTimeString() : `#${line}`),
			h('td', null, e.level === 'error' ? badge('error', 'bad') : e.level === 'warn' ? badge('warn', 'warn') : e.level),
			h('td', null, e.scope ? h('a', { href: '#', onclick: filter_by('scope', e.scope) }, e.scope) : ''),
			h('td', { class: 'msg' }, message(e)),
			h('td', null, e.request_id ? h('a', { href: '#', class: 'mono', title: e.request_id, onclick: filter_by('request_id', e.request_id) }, short_id(e.request_id)) : ''),
			h('td', null, e.user_id ? h('a', { href: '#', class: 'mono', title: e.user_id, onclick: filter_by('user_id', e.user_id) }, short_id(e.user_id)) : ''));
		tr.addEventListener('click', () => {
			if (tr.nextSibling?.classList?.contains('log-detail')) tr.nextSibling.remove();
			else tr.after(h('tr', { class: 'log-detail' }, h('td', { colspan: 6 }, json(e))));
		});
		return tr;
	};

	const draw_rows = () => {
		replace(tbody, rows.length === 0 ? h('tr', null, h('td', { colspan: 6, class: 'empty' }, 'No matching lines.')) : rows.map(row_el));
		replace(footer, has_more ? h('button', { onclick: () => void load_older() }, 'Load older') : h('span', { class: 'muted small' }, rows.length ? 'Start of file' : ''));
		replace(status, `${rows.length} lines shown`);
	};

	const params = extra => qs({ ...f, access: String(f.access), limit: 200, ...extra });

	async function load() {
		const { day: _day, ...kept_filters } = f;
		keep('logs', kept_filters);
		replace(tbody, h('tr', null, h('td', { colspan: 6, class: 'empty' }, 'Loading…')));
		draw_controls();
		try {
			const res = await api('GET', `/admin/logs${params({})}`);
			rows = res.lines;
			has_more = res.has_more;
			last_line = res.last_line;
		} catch (err) {
			rows = [];
			has_more = false;
			replace(tbody, h('tr', null, h('td', { colspan: 6, class: 'empty error' }, err.message)));
			replace(footer);
			return;
		}
		draw_rows();
	}

	async function load_older() {
		const before = rows.at(-1)?.line;
		if (!before) return;
		const res = await act(null, () => api('GET', `/admin/logs${params({ before })}`));
		rows = rows.concat(res.lines);
		has_more = res.has_more;
		draw_rows();
	}

	function start_tail() {
		stop_tail = poll(async () => {
			if (last_line == null) return;
			const res = await api('GET', `/admin/logs${params({ after: last_line })}`);
			if (res.last_line != null) last_line = res.last_line;
			if (res.lines.length === 0) return;
			rows = res.lines.concat(rows).slice(0, 2000);
			draw_rows();
		}, 4000);
	}

	function stop_tailing() {
		stop_tail?.();
		stop_tail = null;
	}

	main.append(
		h('h1', null, 'Logs', status),
		controls,
		h('div', { class: 'table-wrap' }, h('table', null,
			h('thead', null, h('tr', null, h('th', null, 'Time'), h('th', null, 'Level'), h('th', null, 'Scope'), h('th', null, 'Message'), h('th', null, 'Request'), h('th', null, 'User'))),
			tbody)),
		footer);

	void (async () => {
		try {
			files = (await api('GET', '/admin/logs/files')).files;
		} catch (err) {
			replace(main, h('h1', null, 'Logs'), error_view(err));
			return;
		}
		await load();
	})();
	return stop_tailing;
}

// ---- Review ----

const REVIEW_KINDS = ['FIELD_CONFLICT', 'SERVICE_ID_CONFLICT', 'LYRICS_PARSE_FAILURE', 'GENIUS_MATCH_REJECTED', 'AUTO_MERGE', 'AUTO_SPLIT'];

function entity_label(context) {
	const e = context?.entity;
	if (!e) return context?.entity_id ?? '?';
	return e.title ?? e.name ?? context.entity_id;
}

function entity_link(context) {
	const id = context?.redirected_to ?? context?.entity_id;
	const label = entity_label(context);
	const kind = context?.kind;
	return h('span', null,
		kind === 'track' ? link_track(id, label) : h('strong', null, label),
		' ', kind ? badge(kind) : null,
		' ', h('span', { class: 'mono muted small', title: id }, short_id(id)),
		context?.redirected_to ? h('span', { class: 'muted small' }, ` (merged from ${short_id(context.entity_id)})`) : null);
}

const REVIEW_SORTS = [['newest', 'Newest first', 'age', 'desc'], ['oldest', 'Oldest first', 'age', 'asc'], ['occurrences', 'Most reported', 'occurrences', undefined]];

function review_view(main) {
	const f = kept('review', { status: 'OPEN', kind: '', sort: 'newest', hide_auto: true, page: 1 });
	const list = h('div', { class: 'stack' });
	const controls = h('div', { class: 'toolbar' });
	const count = h('span', { class: 'muted small' });

	const draw_controls = () => replace(controls,
		select([['OPEN', 'Open'], ['APPLIED', 'Applied'], ['DISMISSED', 'Dismissed']], f.status, (v) => { f.status = v; f.page = 1; void load(); }),
		select([['', 'All kinds'], ...REVIEW_KINDS], f.kind, (v) => { f.kind = v; f.page = 1; void load(); }),
		select(REVIEW_SORTS.map(([v, label]) => [v, label]), f.sort, (v) => { f.sort = v; f.page = 1; void load(); }),
		h('label', { class: 'check', title: 'Merges and splits reconciliation already made on its own only need acknowledging' },
			h('input', { type: 'checkbox', checked: f.hide_auto, disabled: Boolean(f.kind), onchange: (e) => { f.hide_auto = e.target.checked; f.page = 1; void load(); } }),
			'Hide automatic merges & splits'),
		h('button', { onclick: () => void load() }, 'Reload'));

	async function load() {
		keep('review', f);
		draw_controls();
		loading(list, h('div', { class: 'empty' }, 'Loading…'));
		const [, , sort, order] = REVIEW_SORTS.find(([v]) => v === f.sort) ?? REVIEW_SORTS[0];
		try {
			const data = await api('GET', `/admin/review${qs({ status: f.status, kind: f.kind, sort, order, hide_auto: f.hide_auto && !f.kind ? 'true' : undefined, page: f.page })}`);
			const sids = await service_ids_of(data.items.flatMap(item => [item.context, ...(item.group ?? [])].filter(Boolean).map(c => c.redirected_to ?? c.entity_id)))
				.catch(() => ({}));
			replace(count, `${data.total} items`);
			if (f.status === 'OPEN' && !f.kind && !f.hide_auto) nav_counts.review = data.total;
			rerender(list,
				data.items.length === 0 ? h('div', { class: 'card empty' }, 'Nothing to review.') : data.items.map(item => review_card(item, load, sids)),
				pager(data, f.page, to_top((p) => { f.page = p; void load(); })));
		} catch (err) {
			replace(list, error_view(err));
		}
	}

	main.append(h('h1', null, 'Review queue', count), controls, list);
	void load();
}

function review_card(item, reload, sids = {}) {
	const proposals = item.proposed_values ?? [];
	const open = item.status === 'OPEN';
	const is_conflict = item.kind === 'SERVICE_ID_CONFLICT';
	const appliable = open && (is_conflict || item.field);
	let selected = default_proposal(item.kind, proposals);
	let custom = null;

	const labels = new Map();
	for (const c of [item.context, ...(item.group ?? [])]) if (c) labels.set(c.redirected_to ?? c.entity_id, c).set(c.entity_id, c);
	const ref = id => labels.has(id) ? entity_link(labels.get(id)) : h('span', { class: 'mono' }, short_id(id));

	const proposals_el = h('div');
	const draw_proposals = () => replace(proposals_el, proposals.map((p, i) => h('label', { class: `proposal ${i === selected && custom === null ? 'selected' : ''}` },
		appliable ? h('input', { type: 'radio', name: `p-${item.id}`, checked: i === selected && custom === null, onchange: () => { selected = i; custom = null; draw_proposals(); } }) : null,
		h('div', { style: 'flex:1;min-width:0' },
			h('div', { class: 'muted small' }, `${p.occurrences} report${p.occurrences === 1 ? '' : 's'} · ${p.source_user_ids?.length ?? 0} user${p.source_user_ids?.length === 1 ? '' : 's'}`),
			is_conflict && p.value?.steps ? p.value.steps.map(s => h('div', { class: 'step' }, plan_step(s, ref))) : json(p.value),
			p.evidence ? h('details', null, h('summary', { class: 'muted small' }, 'Evidence'), json(p.evidence)) : null))));
	draw_proposals();

	const custom_input = item.field && appliable ? h('textarea', {
		rows: 2,
		placeholder: 'Or type a value to apply instead (JSON or plain text)',
		oninput: (e) => {
			custom = e.target.value.trim() === '' ? null : e.target.value;
			draw_proposals();
		}
	}) : null;

	const apply_btn = h('button', {
		class: 'primary',
		disabled: !appliable,
		onclick: async () => {
			const body = {};
			if (custom !== null) {
				try {
					body.value = JSON.parse(custom);
				} catch {
					body.value = custom;
				}
			} else if (selected >= 0) body.proposal_index = selected;
			await act(apply_btn, () => api('POST', `/admin/review/${item.id}/apply`, body), 'Applied');
			reload();
		}
	}, is_conflict ? 'Apply plan' : 'Apply');

	const dismiss_btn = h('button', {
		disabled: !open,
		onclick: async () => {
			await act(dismiss_btn, () => api('POST', `/admin/review/${item.id}/dismiss`), item.kind.startsWith('AUTO_') ? 'Acknowledged' : 'Dismissed');
			reload();
		}
	}, item.kind.startsWith('AUTO_') ? 'Acknowledge' : 'Dismiss');

	return h('div', { class: 'card' },
		h('div', { class: 'spread' },
			h('div', { class: 'row' }, badge(item.kind, is_conflict ? 'warn' : 'info'), entity_link(item.context), item.field ? h('code', null, item.field) : null),
			h('span', { class: 'muted small' }, `#${item.id} · ${item.occurrences}× · ${ago(item.created_at)}`, item.status !== 'OPEN' ? [' · ', badge(item.status)] : null)),
		item.field ? [h('h3', null, 'Current value'), json(item.current_value)] : null,
		proposals.length ? [h('h3', null, is_conflict ? 'Proposed plans' : 'Proposals'), proposals_el] : null,
		custom_input,
		is_conflict && item.conflicts?.length ? [
			h('h3', null, 'Service id conflicts'),
			h('div', { style: 'overflow-x:auto' }, h('table', null,
				h('thead', null, h('tr', null, h('th', null, 'Column'), h('th', null, 'Existing'), h('th', null, 'Incoming'), h('th', null, 'On'), h('th', null, 'Other'), h('th', null, 'Source'), h('th', null, 'Status'))),
				h('tbody', null, item.conflicts.map(c => h('tr', null,
					h('td', { class: 'mono' }, c.column),
					h('td', { class: 'mono' }, c.existing_value ?? '—'),
					h('td', { class: 'mono' }, c.incoming_value),
					h('td', null, ref(c.illusi_id)),
					h('td', null, c.other_illusi_id ? ref(c.other_illusi_id) : '—'),
					h('td', null, c.source),
					h('td', null, badge(c.status)))))))
		] : null,
		review_service_ids(item, sids),
		h('details', null, h('summary', { class: 'muted small' }, 'Entity context'), json({ context: item.context, group: item.group, details: item.details })),
		open ? h('div', { class: 'row', style: 'margin-top:12px' }, apply_btn, dismiss_btn) : null);
}

/** Every entity a card is about, with all its service ids: the evidence for a merge, split or id conflict. */
function review_service_ids(item, sids) {
	const seen = new Set();
	const entities = [item.context, ...(item.group ?? [])].filter((c) => {
		const id = c?.redirected_to ?? c?.entity_id;
		if (!id || seen.has(id)) return false;
		seen.add(id);
		return true;
	});
	if (entities.length === 0) return null;
	return [h('h3', null, 'Service ids'), h('div', { class: 'sid-rows' }, entities.map(c => h('div', { class: 'sid-row' },
		h('div', null, entity_link(c)),
		service_ids_chips(sids[c.redirected_to ?? c.entity_id], c.kind))))];
}

function default_proposal(kind, proposals) {
	if (proposals.length === 0) return -1;
	if (kind === 'SERVICE_ID_CONFLICT') return proposals.length - 1;
	let best = 0;
	for (let i = 1; i < proposals.length; i++) if (proposals[i].occurrences > proposals[best].occurrences) best = i;
	return best;
}

function plan_step(s, ref) {
	const values = s.values ? h('code', null, Object.entries(s.values).map(([k, v]) => `${k}=${v}`).join(', ')) : null;
	if (s.type === 'merge') return h('div', null, badge('merge'), ' ', ref(s.loser), ' → into ', ref(s.survivor));
	if (s.type === 'move') return h('div', null, badge('move'), ' ', values, ' from ', ref(s.from), ' to ', ref(s.to));
	return h('div', null, badge('split'), ' ', values, ' off ', ref(s.from), ' into a new entity');
}

// ---- Backpack ----

function backpack_view(main) {
	const f = kept('backpack', { sort: 'reports', exhausted: false, page: 1 });
	const body = h('div');
	const controls = h('div', { class: 'toolbar' });
	const count = h('span', { class: 'muted small' });

	const draw_controls = () => replace(controls,
		select([['reports', 'Most reported'], ['age', 'Longest backpacked']], f.sort, (v) => { f.sort = v; f.page = 1; void load(); }),
		h('label', { class: 'check' }, h('input', { type: 'checkbox', checked: f.exhausted, onchange: (e) => { f.exhausted = e.target.checked; f.page = 1; void load(); } }), 'Stuck (research found nothing anywhere)'),
		h('button', { onclick: () => void load() }, 'Reload'));

	async function load() {
		keep('backpack', f);
		draw_controls();
		loading(body, h('div', { class: 'empty' }, 'Loading…'));
		try {
			const data = await api('GET', `/admin/backpack${qs({ sort: f.sort, exhausted: f.exhausted ? 'true' : undefined, page: f.page })}`);
			replace(count, `${data.total} tracks`);
			rerender(body,
				h('div', { class: 'table-wrap' }, h('table', null,
					h('thead', null, h('tr', null,
						h('th', null, 'Track'), h('th', { class: 'num' }, 'Reports'), h('th', { class: 'num' }, 'Users'), h('th', null, 'Reported on'),
						h('th', null, 'Research'), h('th', null, 'Service ids'), h('th', null, 'Backpacked'), h('th', null, 'Last report'), h('th'))),
					h('tbody', null, data.items.length === 0
						? h('tr', null, h('td', { colspan: 9, class: 'empty' }, 'No backpacked tracks.'))
						: data.items.map(t => backpack_row(t, load))))),
				pager(data, f.page, to_top((p) => { f.page = p; void load(); })));
		} catch (err) {
			replace(body, error_view(err));
		}
	}

	main.append(h('h1', null, 'Backpack', count),
		h('p', { class: 'muted' }, 'Tracks no client could play or download. They clear when someone uploads media or research finds a playable id.'),
		controls, body);
	void load();
}

function research_badges(research) {
	if (!research) return h('span', { class: 'muted' }, 'not started');
	return h('div', { class: 'row' }, Object.entries(research).map(([service, st]) =>
		badge(`${service}: ${st.toLowerCase().replace('_', ' ')}`, st === 'FOUND' ? 'ok' : st === 'NOT_FOUND' ? 'bad' : '')));
}

function backpack_row(t, reload) {
	const clear = h('button', {
		class: 'small',
		onclick: async (e) => {
			e.stopPropagation();
			if (!confirm(`Clear the backpacked flag on "${t.title}"?`)) return;
			await act(clear, () => api('PATCH', `/admin/entities/tracks/${t.id}`, { backpacked: false }), 'Cleared');
			reload();
		}
	}, 'Clear');
	return h('tr', { class: 'clickable', onclick: () => { location.hash = `#/tracks/${t.id}`; } },
		h('td', null, h('strong', null, t.title), h('div', { class: 'muted small' }, [t.artists.join(', '), t.album].filter(Boolean).join(' · '))),
		h('td', { class: 'num' }, t.reports),
		h('td', { class: 'num' }, t.reporters),
		h('td', null, t.reported_services.join(', ')),
		h('td', null, research_badges(t.research)),
		h('td', null, service_ids_chips(t.service_ids, 'track')),
		h('td', { class: 'nowrap' }, ago(t.backpacked_at)),
		h('td', { class: 'nowrap' }, ago(t.last_reported_at)),
		h('td', null, clear));
}

// ---- Tracks ----

function tracks_view(main, [id]) {
	if (id) return track_detail_view(main, id);
	const f = kept('tracks', { q: '' });
	const tray = h('div');
	const results = h('div');
	let items = [];
	const draw_tray = () => replace(tray, merge_tray(draw));
	const draw = () => {
		draw_tray();
		results.querySelectorAll('input[data-merge]').forEach((box) => { box.checked = merge_picked(box.dataset.merge); });
	};
	const search = async () => {
		keep('tracks', f);
		if (!f.q) return replace(results);
		loading(results, h('div', { class: 'empty' }, 'Searching…'));
		try {
			const data = await api('GET', `/admin/tracks${qs({ q: f.q, limit: 100 })}`);
			items = data.items;
			const all = h('input', {
				type: 'checkbox', title: 'Select every result for merging',
				onchange: (e) => { for (const t of items) merge_toggle(t, e.target.checked); draw(); }
			});
			rerender(results, h('div', { class: 'table-wrap' }, h('table', null,
				h('thead', null, h('tr', null, h('th', null, items.length > 1 ? all : null), h('th', null, 'Title'), h('th', null, 'Artists'), h('th', null, 'Album'), h('th', null, 'Length'), h('th', null, 'Service ids'), h('th', { class: 'num' }, 'Media'), h('th'))),
				h('tbody', null, items.length === 0
					? h('tr', null, h('td', { colspan: 8, class: 'empty' }, 'No tracks found.'))
					: items.map(t => h('tr', { class: 'clickable', onclick: () => { location.hash = `#/tracks/${t.id}`; } },
						h('td', { onclick: e => e.stopPropagation() }, h('input', {
							type: 'checkbox', 'data-merge': t.id, checked: merge_picked(t.id), title: 'Select for merging',
							onchange: (e) => { merge_toggle(t, e.target.checked); draw(); }
						})),
						h('td', null, h('strong', null, t.title)),
						h('td', null, t.artists.join(', ')),
						h('td', null, t.album ?? '—'),
						h('td', null, ms(t.duration_ms)),
						h('td', null, service_ids_chips(t.service_ids, 'track')),
						h('td', { class: 'num' }, t.media_count),
						h('td', null, t.backpacked ? badge('backpacked', 'warn') : null)))))));
		} catch (err) {
			replace(results, error_view(err));
		}
	};
	const input = h('input', {
		placeholder: 'Track title or id', style: 'width:min(420px,100%)', value: f.q,
		oninput: (e) => { f.q = e.target.value.trim(); },
		onkeydown: (e) => { if (e.key === 'Enter') void search(); }
	});
	main.append(h('h1', null, 'Tracks'), h('div', { class: 'toolbar' }, input, h('button', { class: 'primary', onclick: () => void search() }, 'Search')), tray, results);
	draw_tray();
	if (f.q) void search();
	else setTimeout(() => input.focus());
}

// ---- Merging tracks ----

/** Tracks picked for merging, kept across searches so copies with different titles can be gathered from several. */
const MERGE_GAP_MS = 1500;
let merge_picks = kept('merge', { tracks: [], survivor: null });

function merge_save() {
	keep('merge', merge_picks);
}

function merge_picked(id) {
	return merge_picks.tracks.some(t => t.id === id);
}

function merge_toggle(t, on) {
	const summary = { id: t.id, title: t.title, artists: t.artists, album: t.album, duration_ms: t.duration_ms, service_ids: t.service_ids, media_count: t.media_count, backpacked: t.backpacked };
	merge_picks.tracks = merge_picks.tracks.filter(x => x.id !== t.id);
	if (on) merge_picks.tracks.push(summary);
	if (!merge_picked(merge_picks.survivor)) merge_picks.survivor = null;
	merge_save();
}

/** The copy that stays when none is chosen: the one with the most service ids, then media, then not backpacked. */
function merge_default_survivor(tracks) {
	const score = t => [Object.keys(t.service_ids ?? {}).length, t.media_count ?? 0, t.backpacked ? 0 : 1];
	return [...tracks].sort((a, b) => {
		const [x, y] = [score(a), score(b)];
		return y[0] - x[0] || y[1] - x[1] || y[2] - x[2];
	})[0];
}

/**
 * The picked tracks with the one to keep, gaps in length flagged (more than 1.5 s apart is another recording),
 * and the merge button. `on_change` redraws whatever shows the picks; `on_merged` reloads a page already on the kept track.
 */
function merge_tray(on_change, on_merged = on_change) {
	const tracks = merge_picks.tracks;
	if (tracks.length === 0) return null;
	const survivor = tracks.find(t => t.id === merge_picks.survivor) ?? merge_default_survivor(tracks);
	const changed = () => { merge_save(); on_change(); };
	const clear = () => { merge_picks = { tracks: [], survivor: null }; changed(); };
	const losers = tracks.filter(t => t.id !== survivor.id);
	const gap = t => t.duration_ms != null && survivor.duration_ms != null ? Math.abs(t.duration_ms - survivor.duration_ms) : null;
	const far = losers.filter(t => gap(t) > MERGE_GAP_MS);

	const go = h('button', {
		class: 'primary', disabled: losers.length === 0,
		onclick: async () => {
			const lines = [`Merge ${losers.length} track${losers.length === 1 ? '' : 's'} into "${survivor.title}" (${short_id(survivor.id)})?`, '',
				...losers.map(t => `• ${t.title} — ${t.artists.join(', ')} (${ms(t.duration_ms)})`)];
			if (far.length > 0) lines.push('', `${far.length} differ in length by more than ${MERGE_GAP_MS / 1000} s and are likely other recordings.`);
			lines.push('', 'Libraries, playlists and media move to the kept track; the others redirect to it.');
			if (!confirm(lines.join('\n'))) return;
			const r = await act(go, () => api('POST', '/admin/tracks/merge', { survivor: survivor.id, losers: losers.map(t => t.id) }));
			if (r.skipped.length > 0) toast(`Merged ${r.merged.length}; skipped ${r.skipped.map(x => `${short_id(x.id)} (${x.reason})`).join(', ')}`, 'bad');
			else toast(`Merged ${r.merged.length} into "${survivor.title}"`);
			const kept_ids = new Set(r.skipped.map(x => x.id));
			merge_picks = { tracks: tracks.filter(t => kept_ids.has(t.id)), survivor: null };
			if (merge_picks.tracks.length > 0) merge_picks.tracks.unshift(survivor);
			merge_save();
			if (location.hash === `#/tracks/${r.survivor}`) on_merged();
			else location.hash = `#/tracks/${r.survivor}`;
		}
	}, losers.length === 0 ? 'Pick another track to merge' : `Merge ${losers.length} into kept track`);

	return h('div', { class: 'card merge-tray' },
		h('div', { class: 'spread' },
			h('h2', { style: 'margin:0' }, `Merge tracks (${tracks.length} selected)`),
			h('div', { class: 'row' }, h('button', { class: 'small', onclick: clear }, 'Clear'))),
		h('p', { class: 'muted small' }, 'Pick the track to keep. Select more from other searches; the selection stays until you merge or clear it.'),
		h('div', { class: 'table-wrap' }, h('table', null,
			h('thead', null, h('tr', null, h('th', null, 'Keep'), h('th', null, 'Title'), h('th', null, 'Artists'), h('th', null, 'Album'), h('th', null, 'Length'), h('th', null, 'Service ids'), h('th', { class: 'num' }, 'Media'), h('th'))),
			h('tbody', null, tracks.map((t) => {
				const g = t.id === survivor.id ? null : gap(t);
				return h('tr', { class: t.id === survivor.id ? 'merge-keep' : '' },
					h('td', null, h('input', { type: 'radio', name: 'merge-survivor', checked: t.id === survivor.id, onchange: () => { merge_picks.survivor = t.id; changed(); } })),
					h('td', null, link_track(t.id, h('strong', null, t.title)), t.backpacked ? [' ', badge('backpacked', 'warn')] : null),
					h('td', null, t.artists.join(', ')),
					h('td', null, t.album ?? '—'),
					h('td', { class: 'nowrap' }, ms(t.duration_ms), g > MERGE_GAP_MS ? [' ', badge(`±${(g / 1000).toFixed(1)} s`, 'bad')] : null),
					h('td', null, service_ids_chips(t.service_ids, 'track')),
					h('td', { class: 'num' }, t.media_count ?? '—'),
					h('td', null, h('button', { class: 'small', title: 'Remove from selection', onclick: () => { merge_toggle(t, false); on_change(); } }, '✕')));
			})))),
		far.length > 0 ? h('p', { class: 'small', style: 'color:var(--bad)' }, `${far.length} track${far.length === 1 ? '' : 's'} differ in length from the kept one by more than ${MERGE_GAP_MS / 1000} s: likely a different recording.`) : null,
		h('div', { class: 'row', style: 'margin-top:12px' }, go));
}

function track_detail_view(main, id) {
	const tray = h('div');
	const body = h('div', { class: 'stack' }, h('div', { class: 'empty' }, 'Loading…'));
	main.append(h('h1', null, h('a', { href: '#/tracks' }, 'Tracks'), h('span', { class: 'muted' }, '/'), short_id(id)), tray, body);
	let last = null;
	const draw_tray = () => {
		replace(tray, merge_tray(draw_tray, load));
		if (last) rerender(body, track_sections(last, load, draw_tray));
	};

	async function load() {
		try {
			const d = await api('GET', `/admin/tracks/${encodeURIComponent(id)}`);
			if (d.redirected_from) history.replaceState(history.state, '', `#/tracks/${d.track.id}`);
			last = d;
			draw_tray();
		} catch (err) {
			replace(body, error_view(err));
		}
	}
	void load();
}

/**
 * A search box over artists or albums: typing lists matches (same name first, most credited first), Enter or a
 * click picks one, and the last entry creates a new one with the typed name. `on_pick` gets `{ id, name }` or
 * `{ name, create: true }`.
 */
function entity_picker(kind, placeholder, on_pick) {
	const list = h('div', { class: 'picker-list', hidden: true });
	let timer = null;
	let seq = 0;
	let options = [];
	let active = 0;
	const close = () => { list.hidden = true; options = []; };
	const pick = (o) => {
		input.value = '';
		close();
		on_pick(o);
	};
	const draw = () => {
		replace(list, options.map((o, i) => h('div', {
			class: `picker-option${i === active ? ' active' : ''}`,
			onmousedown: (e) => { e.preventDefault(); pick(o); }
		}, o.create
			? [h('strong', null, `Create ${kind} “${o.name}”`)]
			: [h('span', null, o.name), h('span', { class: 'muted small' }, ' ', o.detail)])));
		list.hidden = options.length === 0;
	};
	const search = async (q) => {
		const mine = ++seq;
		try {
			const data = await api('GET', `/admin/search/${kind === 'artist' ? 'artists' : 'albums'}${qs({ q })}`);
			if (mine !== seq) return;
			options = data.items.map(x => ({
				id: x.id,
				name: x.name,
				detail: kind === 'artist'
					? `${x.tracks} track${x.tracks === 1 ? '' : 's'} · ${short_id(x.id)}`
					: [x.artist, x.album_type?.toLowerCase(), x.release_date?.slice(0, 4), `${x.tracks} tracks`].filter(Boolean).join(' · ')
			}));
			options.push({ name: q, create: true });
			active = 0;
			draw();
		} catch (err) {
			toast(err.message, 'bad');
		}
	};
	const input = h('input', {
		placeholder,
		style: 'width:100%',
		oninput: () => {
			clearTimeout(timer);
			const q = input.value.trim();
			if (!q) return close();
			timer = setTimeout(() => void search(q), 200);
		},
		onkeydown: (e) => {
			if (list.hidden) return;
			if (e.key === 'ArrowDown') { active = Math.min(active + 1, options.length - 1); draw(); e.preventDefault(); }
			else if (e.key === 'ArrowUp') { active = Math.max(active - 1, 0); draw(); e.preventDefault(); }
			else if (e.key === 'Enter' && options[active]) { pick(options[active]); e.preventDefault(); }
			else if (e.key === 'Escape') close();
		},
		onblur: () => setTimeout(close, 150)
	});
	return h('div', { class: 'picker' }, input, list);
}

/** The track's artists (in credit order) and album, edited together and saved in one request. */
function credits_card(t, credits, reload) {
	let artists = credits.artists.map(a => ({ id: a.id, name: a.name }));
	const primary = credits.albums.find(a => a.primary) ?? null;
	let album = primary ? { id: primary.id, name: primary.name, artist: primary.artist } : null;
	let album_changed = false;
	const track_number = h('input', { type: 'number', min: 1, value: primary?.track_number ?? '', style: 'width:90px', placeholder: '#' });
	const unlink = new Set();
	const artists_el = h('div', { class: 'stack-tight' });
	const album_el = h('div');

	const move = (i, by) => {
		const j = i + by;
		if (j < 0 || j >= artists.length) return;
		[artists[i], artists[j]] = [artists[j], artists[i]];
		draw_artists();
	};
	const artist_href = a => a.id ? fk_href({ table: 'artists_table', column: 'id' }, a.id) : null;
	function draw_artists() {
		replace(artists_el, artists.length === 0
			? h('p', { class: 'muted' }, 'No artists. A track needs at least one.')
			: artists.map((a, i) => h('div', { class: 'chip-row' },
				h('span', { class: 'muted small', style: 'width:52px' }, i === 0 ? 'primary' : `#${i + 1}`),
				h('span', { class: 'grow' }, a.id ? h('a', { href: artist_href(a) }, a.name) : a.name, a.id ? null : [' ', badge('new', 'info')]),
				h('button', { class: 'small', title: 'Move up', disabled: i === 0, onclick: () => move(i, -1) }, '↑'),
				h('button', { class: 'small', title: 'Move down', disabled: i === artists.length - 1, onclick: () => move(i, 1) }, '↓'),
				h('button', { class: 'small danger', title: 'Remove', onclick: () => { artists.splice(i, 1); draw_artists(); } }, '✕'))));
	}
	function draw_album() {
		replace(album_el,
			h('div', { class: 'chip-row' },
				h('span', { class: 'grow' }, album
					? [album.id ? h('a', { href: fk_href({ table: 'albums_table', column: 'id' }, album.id) }, album.name) : album.name,
						album.artist ? h('span', { class: 'muted' }, ` · ${album.artist}`) : null, album.id ? null : [' ', badge('new', 'info')]]
					: h('span', { class: 'muted' }, 'No album')),
				track_number,
				album ? h('button', { class: 'small danger', onclick: () => { album = null; album_changed = true; draw_album(); } }, 'No album') : null),
			credits.albums.filter(a => !a.primary).length > 0 ? [
				h('h3', null, 'Also on'),
				credits.albums.filter(a => !a.primary).map(a => h('label', { class: 'check', style: 'display:flex' },
					h('input', { type: 'checkbox', checked: unlink.has(a.id), onchange: (e) => { if (e.target.checked) unlink.add(a.id); else unlink.delete(a.id); } }),
					'Unlink ', h('a', { href: fk_href({ table: 'albums_table', column: 'id' }, a.id) }, a.name),
					a.artist ? h('span', null, ` · ${a.artist}`) : null, a.track_number ? h('span', null, ` · #${a.track_number}`) : null))
			] : null);
	}
	draw_artists();
	draw_album();

	const save = h('button', {
		class: 'primary',
		onclick: async () => {
			if (artists.length === 0) return toast('Add at least one artist', 'bad');
			const body = { artists: artists.map(a => (a.id ? { id: a.id } : { name: a.name })) };
			if (album_changed) body.album = album ? (album.id ? { id: album.id } : { name: album.name }) : null;
			const n = track_number.value.trim();
			if (album && n !== String(primary?.track_number ?? '')) body.track_number = n === '' ? null : Number(n);
			if (unlink.size > 0) body.unlink_albums = [...unlink];
			await act(save, () => api('PUT', `/admin/tracks/${t.id}/credits`, body), 'Credits saved');
			reload();
		}
	}, 'Save credits');

	return h('div', { class: 'card' },
		h('h2', null, 'Credits'),
		h('div', { class: 'grid' },
			h('div', null,
				h('h3', { style: 'margin-top:0' }, 'Artists'),
				artists_el,
				h('div', { style: 'margin-top:8px' }, entity_picker('artist', 'Add an artist…', (a) => {
					if (a.id && artists.some(x => x.id === a.id)) return toast('Already credited');
					artists.push({ id: a.id ?? null, name: a.name });
					draw_artists();
				}))),
			h('div', null,
				h('h3', { style: 'margin-top:0' }, 'Album'),
				album_el,
				h('div', { style: 'margin-top:8px' }, entity_picker('album', 'Move to another album…', (a) => {
					album = { id: a.id ?? null, name: a.name, artist: a.id ? null : artists[0]?.name ?? null };
					album_changed = true;
					draw_album();
				})))),
		h('div', { class: 'row', style: 'margin-top:12px' }, save,
			h('button', { onclick: () => reload() }, 'Reset'),
			h('span', { class: 'muted small' }, 'The first artist is the primary one. A new album is by the primary artist.')));
}

function track_sections(d, reload, on_merge_change) {
	const t = d.track;
	const picked = merge_picked(t.id);
	const pick = h('button', {
		title: 'Gather this track with others to merge them into one',
		onclick: () => { merge_toggle(t, !picked); on_merge_change(); }
	}, picked ? 'Unselect for merge' : 'Select for merge');
	const duplicates = h('button', {
		title: 'Select this track and search for others with its title',
		onclick: () => {
			merge_toggle(t, true);
			if (!merge_picks.survivor) merge_picks.survivor = t.id;
			merge_save();
			keep('tracks', { q: t.title });
			location.hash = '#/tracks';
		}
	}, 'Find duplicates');
	const toggle = h('button', {
		onclick: async () => {
			await act(toggle, () => api('PATCH', `/admin/entities/tracks/${t.id}`, { backpacked: !t.backpacked }), t.backpacked ? 'Cleared' : 'Backpacked');
			reload();
		}
	}, t.backpacked ? 'Clear backpacked' : 'Mark backpacked');

	const sids = d.service_ids ?? {};
	const id_columns = Object.keys(sids).filter(k => !['illusi_id', 'created_at', 'modified_at'].includes(k));
	const id_inputs = Object.fromEntries(id_columns.map(c => [c, h('input', { value: sids[c] ?? '', class: 'mono', style: 'width:100%' })]));
	const save_ids = h('button', {
		class: 'primary',
		onclick: async () => {
			const patch = {};
			for (const c of id_columns) {
				const v = id_inputs[c].value.trim();
				if (v !== String(sids[c] ?? '')) patch[c] = v === '' ? null : v;
			}
			if (Object.keys(patch).length === 0) return toast('Nothing changed');
			await act(save_ids, () => api('PATCH', `/admin/entities/service_ids/${t.id}`, patch), 'Service ids saved');
			reload();
		}
	}, 'Save service ids');

	return [
		h('div', { class: 'card' },
			h('div', { class: 'spread' },
				h('div', null, h('h2', { style: 'margin:0' }, t.title), h('div', { class: 'muted' }, [t.artists.join(', '), t.album].filter(Boolean).join(' · '))),
				h('div', { class: 'row' }, t.backpacked ? badge('backpacked', 'warn') : null, t.imported ? badge('imported') : null, duplicates, pick, toggle)),
			h('div', { style: 'margin-top:12px' }, kv([
				['Id', h('span', { class: 'mono' }, t.id)],
				['Service ids', service_ids_chips(d.service_ids, 'track')],
				['Length', ms(t.duration_ms)],
				['Backpacked since', t.backpacked_at ? datetime(t.backpacked_at) : null],
				['Created', datetime(t.created_at)],
				['Modified', datetime(t.modified_at)]
			]))),
		d.credits ? credits_card(t, d.credits, reload) : null,
		h('div', { class: 'card' },
			h('h2', null, `Media (${d.media.length})`),
			d.media.length === 0 ? h('p', { class: 'muted' }, 'No stored media.') : h('div', { style: 'overflow-x:auto' }, h('table', null,
				h('thead', null, h('tr', null, h('th', null, 'Resource'), h('th', null, 'Quality'), h('th', null, 'Uploaded by'), h('th', null, 'Uploaded'), h('th'))),
				h('tbody', null, d.media.map((m) => {
					const del = h('button', {
						class: 'small danger',
						onclick: async () => {
							if (!confirm(`Delete media ${m.resource_id}? The file is removed from disk and cannot be restored.`)) return;
							await act(del, () => api('DELETE', `/admin/media/${m.id}`), 'Media removed');
							reload();
						}
					}, 'Delete');
					return h('tr', null,
						h('td', { class: 'mono' }, m.resource_id),
						h('td', null, m.quality ?? '—'),
						h('td', null, m.uploader ?? (m.uploaded_by ? short_id(m.uploaded_by) : '—')),
						h('td', null, datetime(m.created_at)),
						h('td', null, del));
				}))))),
		h('div', { class: 'card' },
			h('h2', null, 'Service ids'),
			d.service_ids ? [
				h('div', { class: 'kv', style: 'grid-template-columns:max-content 1fr' }, id_columns.map(c => [h('dt', { class: 'mono' }, c), h('dd', null, id_inputs[c])])),
				h('div', { class: 'row', style: 'margin-top:12px' }, save_ids, h('span', { class: 'muted small' }, 'Setting a youtube, soundcloud, bandlab or audiomack id clears the backpacked flag.'))
			] : h('p', { class: 'muted' }, 'No service ids row.')),
		youtube_uploads_card(t, sids, d.youtube_uploads ?? [], reload),
		h('div', { class: 'grid' },
			h('div', { class: 'card' },
				h('h2', null, `Unavailable reports (${d.reports.length})`),
				d.reports.length === 0 ? h('p', { class: 'muted' }, 'None.') : h('table', null,
					h('thead', null, h('tr', null, h('th', null, 'User'), h('th', null, 'Service'), h('th', null, 'Reason'), h('th', null, 'When'))),
					h('tbody', null, d.reports.map(r => h('tr', null,
						h('td', null, r.username ?? short_id(r.user_id)), h('td', null, r.service), h('td', null, r.reason ?? '—'), h('td', { class: 'nowrap' }, ago(r.modified_at))))))),
			h('div', { class: 'card' },
				h('h2', null, 'Research'),
				d.research.length === 0 ? h('p', { class: 'muted' }, 'Not started.') : h('table', null,
					h('thead', null, h('tr', null, h('th', null, 'Service'), h('th', null, 'Status'), h('th', null, 'Found'), h('th', null, 'Checked'))),
					h('tbody', null, d.research.map(r => h('tr', null,
						h('td', null, r.service),
						h('td', null, badge(r.status, r.status === 'FOUND' ? 'ok' : r.status === 'NOT_FOUND' ? 'bad' : '')),
						h('td', { class: 'mono' }, r.found_value ?? '—'),
						h('td', { class: 'nowrap' }, ago(r.checked_at)))))))),
		h('div', { class: 'card' },
			h('h2', null, 'Recent audit entries'),
			d.audit.length === 0 ? h('p', { class: 'muted' }, 'None.') : audit_table(d.audit))
	];
}

/** The other YouTube uploads the track keeps: the one playing is in its service ids; a dead one is never switched to. */
function youtube_uploads_card(t, sids, uploads, reload) {
	if (uploads.length === 0) return null;
	return h('div', { class: 'card' },
		h('h2', null, `Kept YouTube uploads (${uploads.length})`),
		h('p', { class: 'muted small' }, 'Other uploads of this song found through merges and contributions. When the current one stops playing, the track switches to the newest live one.'),
		h('div', { style: 'overflow-x:auto' }, h('table', null,
			h('thead', null, h('tr', null, h('th', null, 'YouTube id'), h('th', null, 'State'), h('th', null, 'Kept since'), h('th'))),
			h('tbody', null, uploads.map((u) => {
				const current = sids.youtube_id === u.youtube_id;
				const use = current || u.unavailable_at ? null : h('button', {
					class: 'small',
					onclick: async () => {
						if (!confirm(`Play ${u.youtube_id} for "${t.title}" instead of ${sids.youtube_id ?? 'nothing'}?`)) return;
						await act(use, () => api('PATCH', `/admin/entities/service_ids/${t.id}`, { youtube_id: u.youtube_id }), 'YouTube id switched');
						reload();
					}
				}, 'Use this one');
				return h('tr', null,
					h('td', { class: 'mono' }, h('a', { href: SERVICE_URLS.youtube_id(u.youtube_id, 'track'), target: '_blank', rel: 'noopener noreferrer' }, u.youtube_id)),
					h('td', null, current ? badge('current', 'info') : null, ' ', u.unavailable_at ? badge(`dead since ${datetime(u.unavailable_at)}`, 'bad') : badge('live', 'ok')),
					h('td', { class: 'nowrap' }, ago(u.created_at)),
					h('td', null, use));
			})))));
}

// ---- Users ----

function users_view(main) {
	const f = kept('users', { q: '', role: '', page: 1 });
	const body = h('div');
	const count = h('span', { class: 'muted small' });

	async function load() {
		keep('users', f);
		loading(body, h('div', { class: 'empty' }, 'Loading…'));
		try {
			const data = await api('GET', `/admin/users${qs(f)}`);
			replace(count, `${data.total} users`);
			rerender(body,
				h('div', { class: 'table-wrap' }, h('table', null,
					h('thead', null, h('tr', null, h('th', null, 'User'), h('th', null, 'Role'), h('th', null, 'Email'), h('th', { class: 'num' }, 'Sessions'), h('th', null, 'Last seen'), h('th', null, 'Joined'), h('th', null, 'Actions'))),
					h('tbody', null, data.items.length === 0 ? h('tr', null, h('td', { colspan: 7, class: 'empty' }, 'No users found.')) : data.items.map(u => user_row(u, load))))),
				pager(data, f.page, to_top((p) => { f.page = p; void load(); })));
		} catch (err) {
			replace(body, error_view(err));
		}
	}

	const input = h('input', {
		placeholder: 'Email, username or id', style: 'width:min(320px,100%)', value: f.q,
		oninput: (e) => { f.q = e.target.value.trim(); },
		onkeydown: (e) => { if (e.key === 'Enter') { f.page = 1; void load(); } }
	});
	main.append(h('h1', null, 'Users', count),
		h('div', { class: 'toolbar' }, input,
			select([['', 'All roles'], ['ADMIN', 'Admins'], ['USER', 'Users']], f.role, (v) => { f.role = v; f.page = 1; void load(); }),
			h('button', { class: 'primary', onclick: () => { f.page = 1; void load(); } }, 'Search')),
		body);
	void load();
}

function user_row(u, reload) {
	const self = u.id === me?.id;
	const patch = (body, message) => async (e) => {
		await act(e.currentTarget, () => api('PATCH', `/admin/users/${u.id}`, body), message);
		reload();
	};
	const revoke = async (e) => {
		if (!confirm(`Sign ${u.username} out of every device?`)) return;
		await act(e.currentTarget, () => api('POST', `/admin/users/${u.id}/revoke_sessions`), 'Sessions revoked');
		reload();
	};
	const remove = async (e) => {
		const typed = prompt(`Delete ${u.username} and all their personal data? This cannot be undone.\nType their email (${u.email}) to confirm.`);
		if (typed === null) return;
		if (typed.trim().toLowerCase() !== u.email) return toast('Email did not match; nothing deleted', 'bad');
		await act(e.currentTarget, () => api('DELETE', `/admin/users/${u.id}`), 'User deleted');
		reload();
	};
	return h('tr', null,
		h('td', null, h('strong', null, u.username), self ? h('span', { class: 'muted small' }, ' (you)') : null, h('div', { class: 'mono muted small' }, u.id)),
		h('td', null, u.role === 'ADMIN' ? badge('admin', 'info') : badge('user')),
		h('td', null, u.email, ' ', u.email_verified_at ? null : badge('unverified', 'warn')),
		h('td', { class: 'num' }, u.active_sessions),
		h('td', { class: 'nowrap' }, ago(u.last_seen_at)),
		h('td', { class: 'nowrap' }, ago(u.created_at)),
		h('td', null, h('div', { class: 'row' },
			u.role === 'ADMIN'
				? h('button', { class: 'small', disabled: self, onclick: patch({ role: 'USER' }, 'Admin role removed') }, 'Remove admin')
				: h('button', { class: 'small', onclick: patch({ role: 'ADMIN' }, 'Promoted to admin') }, 'Make admin'),
			u.email_verified_at
				? h('button', { class: 'small', onclick: patch({ email_verified: false }, 'Marked unverified') }, 'Unverify')
				: h('button', { class: 'small', onclick: patch({ email_verified: true }, 'Marked verified') }, 'Verify'),
			h('button', { class: 'small', disabled: u.active_sessions === 0, onclick: revoke }, 'Sign out'),
			h('button', { class: 'small danger', disabled: self, onclick: remove }, 'Delete'))));
}

// ---- Tables ----

const FILTER_OPS = [['eq', '='], ['neq', '≠'], ['gt', '>'], ['gte', '≥'], ['lt', '<'], ['lte', '≤'], ['contains', 'contains'], ['is_null', 'is null'], ['not_null', 'is not null']];
const SCALAR_KINDS = ['text', 'uuid', 'enum', 'boolean', 'integer', 'number', 'timestamp', 'date'];
let table_list = null;

function tables_view(main, [name, column, value]) {
	const list = h('div', { class: 'db-list', 'data-scroll': 'tables' }, h('div', { class: 'empty' }, 'Loading…'));
	const content = h('div', { class: 'db-content' });
	const side = kept('tables', { q: '' });
	main.append(h('div', { class: 'db-layout' }, h('div', { class: 'db-side' },
		h('input', { placeholder: 'Find a table…', value: side.q, oninput: (e) => { side.q = e.target.value.trim().toLowerCase(); keep('tables', side); draw_list(); } }), list), content));

	const draw_list = () => replace(list, table_list.filter(t => t.name.includes(side.q)).map(t => h('a', { href: `#/tables/${t.name}`, class: t.name === name ? 'active' : '' },
		h('span', { class: 'ellipsis' }, t.name.replace(/_table$/u, '')),
		t.row_estimate != null ? h('span', { class: 'muted small' }, compact(t.row_estimate)) : null)));

	let close_drawer = null;
	void (async () => {
		try {
			table_list ??= (await api('GET', '/admin/tables')).tables;
		} catch (err) {
			replace(content, error_view(err));
			return;
		}
		draw_list();
		const table = table_list.find(t => t.name === name);
		if (!table) {
			replace(content, h('div', { class: 'card empty' }, name ? `No table named ${name}.` : `Pick one of ${table_list.length} tables.`));
			return;
		}
		close_drawer = table_grid(content, table, column && value !== undefined ? { column, value } : null);
	})();
	return () => close_drawer?.();
}

// Foreign keys: a link to the row it points at (`#/tables/<table>/<column>/<value>`), with a preview card on hover.

const preview_cache = new Map();
let hover_card = null;

function fk_href(ref, value) {
	return `#/tables/${ref.table}/${encodeURIComponent(ref.column)}/${encodeURIComponent(String(value))}`;
}

/** The value as the target key column expects it: a URL or a cell gives text, integer keys need a number. */
function key_value(table_name, column, raw) {
	const c = table_list?.find(t => t.name === table_name)?.columns.find(x => x.name === column);
	return c && (c.kind === 'integer' || c.kind === 'number') ? Number(raw) : raw;
}

function fk_link(ref, value, text) {
	let timer = null;
	const a = h('a', {
		href: fk_href(ref, value),
		class: 'fk',
		onclick: e => e.stopPropagation(),
		onmouseenter: () => { timer = setTimeout(() => void show_fk_preview(a, ref, value), 250); },
		onmouseleave: () => {
			clearTimeout(timer);
			hide_fk_preview();
		}
	}, text);
	return a;
}

function hide_fk_preview() {
	hover_card?.remove();
	hover_card = null;
}

function place_card(card, anchor) {
	const r = anchor.getBoundingClientRect();
	const below = r.bottom + 6 + card.offsetHeight <= window.innerHeight;
	card.style.top = `${below ? r.bottom + 6 : Math.max(8, r.top - 6 - card.offsetHeight)}px`;
	card.style.left = `${Math.max(8, Math.min(r.left, window.innerWidth - card.offsetWidth - 8))}px`;
}

async function show_fk_preview(anchor, ref, value) {
	hide_fk_preview();
	const card = h('div', { class: 'fk-preview' }, h('div', { class: 'muted small' }, 'Loading…'));
	hover_card = card;
	document.body.append(card);
	place_card(card, anchor);
	const id = `${ref.table}:${value}`;
	let data = preview_cache.get(id);
	if (!data) {
		try {
			data = await api('POST', `/admin/tables/${encodeURIComponent(ref.table)}/preview`, { key: { [ref.column]: key_value(ref.table, ref.column, value) } });
			preview_cache.set(id, data);
		} catch (err) {
			if (hover_card === card) replace(card, h('div', { class: 'error small' }, err.status === 404 ? 'That row no longer exists.' : err.message));
			return;
		}
	}
	if (hover_card !== card) return;
	replace(card,
		h('div', { class: 'spread' },
			h('strong', { class: 'ellipsis' }, data.label ?? String(value)),
			h('span', { class: 'row' }, data.entity ? badge(data.entity.kind) : null, h('span', { class: 'muted small' }, ref.table.replace(/_table$/u, '')))),
		h('dl', { class: 'kv' }, data.fields.map(([k, v]) => [h('dt', { class: 'mono' }, k), h('dd', { class: 'mono' }, preview(v))])),
		h('div', { class: 'muted small' }, 'Click to open'));
	place_card(card, anchor);
}

function compact(n) {
	if (n < 1000) return String(n);
	if (n < 1e6) return `${(n / 1000).toFixed(n < 1e4 ? 1 : 0)}k`;
	return `${(n / 1e6).toFixed(1)}M`;
}

function cell_text(value) {
	if (value === null || value === undefined) return null;
	if (typeof value === 'object') return JSON.stringify(value);
	return String(value);
}

/** `focus`: a `{ column, value }` the grid opens filtered on; when that's the key, the row's drawer opens too. */
function table_grid(content, table, focus) {
	// A followed foreign key opens on that row alone; otherwise the table opens as it was last left.
	const state_key = `table:${table.name}`;
	const f = focus
		? { page: 1, limit: 50, sort: '', dir: 'asc', filters: [{ column: focus.column, op: 'eq', value: focus.value }] }
		: kept(state_key, { page: 1, limit: 50, sort: '', dir: 'asc', filters: [] });
	const entity_kind = ENTITY_TABLES[table.name];
	const id_column = entity_kind ? 'id' : null;
	let row_sids = {};
	let open_focused = Boolean(focus && table.primary_key.length === 1 && table.primary_key[0] === focus.column);
	let rows = [];
	let has_more = false;
	let drawer = null;
	const body = h('div');
	const chips = h('div', { class: 'row' });
	const filterable = table.columns.filter(c => !c.redacted);

	const draft = { column: filterable[0]?.name ?? '', op: 'eq', value: '' };
	const value_input = h('input', { placeholder: 'value', style: 'width:180px', oninput: (e) => { draft.value = e.target.value; }, onkeydown: (e) => { if (e.key === 'Enter') add_filter(); } });
	const add_filter = () => {
		const needs_value = !['is_null', 'not_null'].includes(draft.op);
		if (needs_value && draft.value === '') return toast('Enter a value to filter by', 'bad');
		f.filters.push({ column: draft.column, op: draft.op, ...needs_value ? { value: draft.value } : {} });
		draft.value = '';
		value_input.value = '';
		f.page = 1;
		void load();
	};
	const draw_chips = () => replace(chips, f.filters.map((x, i) => h('span', { class: 'chip' },
		h('span', { class: 'mono' }, `${x.column} ${FILTER_OPS.find(([o]) => o === x.op)[1]}${x.value !== undefined ? ` ${x.value}` : ''}`),
		h('button', { class: 'small', title: 'Remove filter', onclick: () => { f.filters.splice(i, 1); f.page = 1; void load(); } }, '×'))));

	const sortable = c => !c.redacted && SCALAR_KINDS.includes(c.kind);
	const sort_by = (c) => {
		if (!sortable(c)) return;
		if (f.sort !== c.name) Object.assign(f, { sort: c.name, dir: 'asc' });
		else if (f.dir === 'asc') f.dir = 'desc';
		else Object.assign(f, { sort: '', dir: 'asc' });
		f.page = 1;
		void load();
	};

	const header = () => h('tr', null, id_column ? h('th', null, 'service ids', h('div', { class: 'type' }, 'service_ids_table')) : null, table.columns.map(c => h('th', { class: sortable(c) ? 'sortable' : '', title: `${c.sql_type}${c.nullable ? '' : ' not null'}`, onclick: () => sort_by(c) },
		c.name, c.primary_key ? h('span', { class: 'key' }, ' 🔑') : null,
		f.sort === c.name ? (f.dir === 'asc' ? ' ▲' : ' ▼') : null,
		h('div', { class: 'type' }, c.sql_type))));

	const cell = (c, row) => {
		if (c.redacted) return h('td', { class: 'cell muted' }, 'hidden');
		const text = cell_text(row[c.name]);
		if (text === null) return h('td', { class: 'cell null' }, 'NULL');
		if (c.references) return h('td', { class: 'cell' }, fk_link(c.references, row[c.name], text));
		return h('td', { class: `cell ${c.kind === 'integer' || c.kind === 'number' ? 'num' : ''}`, title: text.length > 60 ? text.slice(0, 2000) : null }, text);
	};

	const open_row = row => show_drawer(Object.fromEntries(table.primary_key.map(k => [k, row[k]])), row);

	const show_drawer = (key, row) => {
		drawer?.remove();
		drawer = row_drawer(table, key, {
			on_saved: (updated) => {
				const i = rows.indexOf(row);
				if (i >= 0) rows[i] = { ...updated, _truncated: [] };
				draw();
			},
			on_created: () => void load(),
			on_deleted: () => void load(),
			on_close: () => { drawer = null; }
		});
		document.body.append(drawer);
	};

	const sids_cell = r => h('td', { class: 'cell sids-cell' }, service_ids_chips(row_sids[r[id_column]], entity_kind));
	const draw = () => rerender(body,
		h('div', { class: 'table-wrap db-grid' }, h('table', null,
			h('thead', null, header()),
			h('tbody', null, rows.length === 0
				? h('tr', null, h('td', { colspan: table.columns.length + (id_column ? 1 : 0), class: 'empty' }, f.filters.length ? 'No rows match these filters.' : 'This table is empty.'))
				: rows.map(r => h('tr', { class: 'clickable', onclick: () => open_row(r) }, id_column ? sids_cell(r) : null, table.columns.map(c => cell(c, r))))))),
		h('div', { class: 'row', style: 'margin-top:12px' },
			h('button', { class: 'small', disabled: f.page <= 1, onclick: () => { f.page--; void load(); window.scrollTo(0, 0); } }, '← Prev'),
			h('span', { class: 'muted small' }, `Page ${f.page} · rows ${rows.length ? (f.page - 1) * f.limit + 1 : 0}–${(f.page - 1) * f.limit + rows.length}`),
			h('button', { class: 'small', disabled: !has_more, onclick: () => { f.page++; void load(); window.scrollTo(0, 0); } }, 'Next →'),
			select([['25', '25 rows'], ['50', '50 rows'], ['100', '100 rows'], ['200', '200 rows']], String(f.limit), (v) => { f.limit = Number(v); f.page = 1; void load(); })));

	async function load() {
		if (!focus) keep(state_key, f);
		draw_chips();
		try {
			const data = await api('GET', `/admin/tables/${encodeURIComponent(table.name)}/rows${qs({
				page: f.page, limit: f.limit, sort: f.sort, dir: f.sort ? f.dir : undefined, filters: f.filters.length ? JSON.stringify(f.filters) : undefined
			})}`);
			rows = data.items;
			has_more = data.has_more;
			if (id_column) row_sids = await service_ids_of(rows.map(r => r[id_column])).catch(() => ({}));
			draw();
			if (open_focused && rows.length === 1) open_row(rows[0]);
			open_focused = false;
		} catch (err) {
			replace(body, error_view(err));
		}
	}

	replace(content,
		h('h1', null, table.name,
			table.editable ? null : badge('read-only', 'warn'),
			h('span', { class: 'muted small' }, table.row_estimate != null ? `~${table.row_estimate.toLocaleString()} rows` : ''),
			h('span', { class: 'muted small' }, `key: ${table.primary_key.join(', ')}`)),
		h('div', { class: 'toolbar' },
			select(filterable.map(c => c.name), draft.column, (v) => { draft.column = v; }),
			select(FILTER_OPS, draft.op, (v) => { draft.op = v; value_input.disabled = ['is_null', 'not_null'].includes(v); }),
			value_input,
			h('button', { onclick: add_filter }, 'Add filter'),
			h('button', { onclick: () => void load() }, 'Reload'),
			h('span', { class: 'grow' }),
			h('button', { class: 'primary', disabled: Boolean(table.insert_blocked), title: table.insert_blocked ?? '', onclick: () => show_drawer(null, null) }, '+ Insert row')),
		chips,
		body);
	void load();
	return () => drawer?.remove();
}

/** Text in an input for a stored value, and back. */
function field_text(c, v) {
	if (v === null || v === undefined) return '';
	if (c.kind === 'json' || c.kind === 'array' || c.kind === 'vector') return JSON.stringify(v, null, 2);
	return String(v);
}

function field_value(c, text) {
	switch (c.kind) {
		case 'integer': case 'number': {
			if (text.trim() === '') throw new Error(`${c.name}: enter a number or tick NULL`);
			const n = Number(text);
			if (!Number.isFinite(n)) throw new Error(`${c.name}: not a number`);
			return n;
		}
		case 'boolean': return text === 'true';
		case 'json': case 'array':
			try {
				return JSON.parse(text);
			} catch {
				throw new Error(`${c.name}: not valid JSON`);
			}
		default: return text;
	}
}

const table_path = (table, suffix) => `/admin/tables/${encodeURIComponent(table.name)}/${suffix}`;

function delete_summary(table, preview) {
	const lines = [`Delete this row from ${table.name}?`];
	const effects = preview.dependents.filter(d => d.action !== 'blocks');
	if (effects.length) {
		lines.push('', 'This also:');
		for (const d of effects) lines.push(d.action === 'delete' ? `• deletes ${d.rows} row${d.rows === 1 ? '' : 's'} in ${d.table}` : `• clears the link in ${d.rows} row${d.rows === 1 ? '' : 's'} of ${d.table}`);
	}
	if (preview.soft_delete_column) lines.push('', `The apps learn about deletions in this table through its "${preview.soft_delete_column}" column. Setting ${preview.soft_delete_column} = true instead keeps them in sync.`);
	lines.push('', 'The deleted row is kept in the audit log.');
	return lines.join('\n');
}

/** The side panel: edits the row with `key`, or fills in a new row when `key` is null. */
function row_drawer(table, key, { on_saved, on_created, on_deleted, on_close }) {
	const body = h('div', { class: 'stack' });
	const title = h('h2', { style: 'margin:0' });
	const subtitle = h('div', { class: 'mono muted small', style: 'margin:4px 0 16px' });
	const close = () => {
		el.remove();
		on_close();
	};
	const on_key = (e) => { if (e.key === 'Escape') close(); };
	document.addEventListener('keydown', on_key);
	const ids_slot = h('div');
	const el = h('aside', { class: 'drawer' }, h('div', { class: 'spread' }, title, h('button', { class: 'small', onclick: close }, 'Close')), subtitle, ids_slot, body);
	el.remove = ((remove) => () => { document.removeEventListener('keydown', on_key); remove(); })(el.remove.bind(el));

	const show_row = (row) => {
		key = Object.fromEntries(table.primary_key.map(k => [k, row[k]]));
		replace(title, table.name);
		replace(subtitle, Object.entries(key).map(([k, v]) => `${k} = ${v}`).join(' · '));
		draw_fields(row);
		void draw_ids(row);
	};

	// Tracks, albums and artists: all their service ids (and a track's kept uploads) above the fields.
	async function draw_ids(row) {
		const kind = ENTITY_TABLES[table.name];
		if (!kind) return replace(ids_slot);
		const id = row.id;
		try {
			const d = await api('GET', `/admin/service_ids/${encodeURIComponent(id)}`);
			replace(ids_slot, h('div', { class: 'drawer-ids' },
				h('div', { class: 'spread' }, h('strong', null, 'Service ids'),
					d.service_ids ? h('a', { href: fk_href({ table: 'service_ids_table', column: 'illusi_id' }, id), class: 'small' }, 'Edit row') : null),
				service_ids_chips(d.service_ids, d.kind),
				d.youtube_uploads.length ? h('div', { class: 'muted small', style: 'margin-top:8px' }, 'Kept YouTube uploads: ',
					d.youtube_uploads.map(u => h('span', { class: `mono ${u.unavailable_at ? 'dead' : ''}`, title: u.unavailable_at ? `dead since ${datetime(u.unavailable_at)}` : 'live' }, u.youtube_id, ' '))) : null,
				kind === 'track' ? h('div', { style: 'margin-top:8px' }, h('a', { href: `#/tracks/${id}`, class: 'small' }, 'Open track page →')) : null));
		} catch (err) {
			replace(ids_slot, h('div', { class: 'error small' }, err.message));
		}
	}

	if (key) {
		replace(title, table.name);
		replace(subtitle, Object.entries(key).map(([k, v]) => `${k} = ${v}`).join(' · '));
		replace(body, h('div', { class: 'empty' }, 'Loading…'));
		void (async () => {
			try {
				show_row(await api('POST', table_path(table, 'row'), { key }));
			} catch (err) {
				replace(body, error_view(err));
			}
		})();
	} else {
		draw_insert();
	}

	function draw_insert() {
		replace(title, `New row in ${table.name}`);
		replace(subtitle, 'Columns left on "default" get their database default.');
		const fields = table.columns.filter(c => c.insertable).map(c => field_editor(c, undefined, 'insert'));
		const automatic = table.columns.filter(c => !c.insertable).map(c => c.name);
		const insert = h('button', {
			class: 'primary',
			onclick: async () => {
				const values = {};
				try {
					for (const fe of fields) if (fe.changed()) values[fe.column.name] = fe.value();
				} catch (err) {
					return toast(err.message, 'bad');
				}
				const row = await act(insert, () => api('POST', table_path(table, 'rows'), { values }), 'Row inserted');
				on_created(row);
				show_row(row);
			}
		}, 'Insert row');
		replace(body,
			fields.map(fe => fe.el),
			automatic.length ? h('p', { class: 'muted small' }, `Set automatically: ${automatic.join(', ')}`) : null,
			h('div', { class: 'row drawer-actions' }, insert, h('span', { class: 'muted small' }, 'The new row goes to the audit log.')));
	}

	function draw_fields(row) {
		const fields = table.columns.map(c => field_editor(c, row[c.name], 'edit'));
		const save = h('button', {
			class: 'primary',
			onclick: async () => {
				const values = {};
				try {
					for (const fe of fields) if (fe.changed()) values[fe.column.name] = fe.value();
				} catch (err) {
					return toast(err.message, 'bad');
				}
				if (Object.keys(values).length === 0) return toast('Nothing changed');
				const updated = await act(save, () => api('PATCH', table_path(table, 'rows'), { key, values }), 'Row saved');
				on_saved(updated);
				draw_fields(updated);
			}
		}, 'Save changes');
		const remove = h('button', {
			class: 'danger',
			title: table.delete_blocked ?? '',
			disabled: Boolean(table.delete_blocked),
			onclick: async () => {
				const preview = await act(remove, () => api('POST', table_path(table, 'delete_preview'), { key }));
				if (preview.blocked) {
					const blockers = preview.dependents.filter(d => d.action === 'blocks').map(d => `${d.rows} in ${d.table}`).join(', ');
					return toast(`Can't delete: other rows still point to this one (${blockers}). Remove or change them first.`, 'bad');
				}
				if (!confirm(delete_summary(table, preview))) return;
				await act(remove, () => api('DELETE', table_path(table, 'rows'), { key }), 'Row deleted');
				close();
				on_deleted();
			}
		}, 'Delete row');
		replace(body,
			fields.map(fe => fe.el),
			table.editable
				? h('div', { class: 'row drawer-actions' }, save, h('span', { class: 'muted small grow' }, 'Only changed fields are saved; every edit goes to the audit log.'), remove)
				: h('p', { class: 'muted small' }, 'This table is read-only.'),
			table.editable && table.delete_blocked ? h('p', { class: 'muted small' }, table.delete_blocked) : null);
	}

	return el;
}

/**
 * One column in the side panel. Editing, the checkbox is NULL; inserting, it is "default" for columns with a database
 * default (or NULL for other nullable ones) and the column is only sent once unticked.
 */
function field_editor(c, original, mode) {
	const inserting = mode === 'insert';
	const label = h('div', { class: 'field-label' },
		h('span', { class: 'mono' }, c.name), ' ',
		h('span', { class: 'muted small' }, c.sql_type, c.nullable ? '' : ' · not null'),
		c.primary_key ? badge('key') : null,
		!inserting && !c.editable && !c.redacted ? badge('read-only') : null,
		!inserting && c.references && original != null ? [' ', fk_link(c.references, original, `open in ${c.references.table.replace(/_table$/u, '')} ↗`)] : null);
	if (c.redacted) return { column: c, el: h('div', { class: 'field' }, label, h('div', { class: 'muted' }, 'Hidden: never sent to the dashboard.')), changed: () => false };
	if (!inserting && !c.editable) {
		const text = field_text(c, original);
		return { column: c, el: h('div', { class: 'field' }, label, original === null ? h('div', { class: 'null' }, 'NULL') : text.includes('\n') || text.length > 80 ? h('pre', null, text) : h('div', { class: 'mono value' }, text)), changed: () => false };
	}

	const initial = inserting ? '' : field_text(c, original);
	let input;
	if (c.kind === 'enum' || c.kind === 'boolean') {
		const options = c.kind === 'enum' ? c.enum_values : ['true', 'false'];
		input = h('select', null, options.map(o => h('option', { value: o, selected: o === initial }, o)));
		if (!initial) input.value = options[0];
	} else if (c.kind === 'json' || c.kind === 'array' || c.sql_type === 'text' || initial.length > 80) {
		input = h('textarea', { rows: Math.min(14, Math.max(2, initial.split('\n').length + 1)) }, initial);
	} else {
		input = h('input', { value: initial, class: c.kind === 'text' ? '' : 'mono', placeholder: c.kind === 'timestamp' ? '2026-01-31T12:00:00Z' : c.kind === 'date' ? '2026-01-31' : '' });
	}

	const toggle_label = inserting ? (c.has_default ? 'default' : c.nullable ? 'NULL' : null) : (c.nullable ? 'NULL' : null);
	const toggle = toggle_label ? h('input', { type: 'checkbox', checked: inserting || original === null, onchange: () => { input.disabled = toggle.checked; } }) : null;
	input.disabled = Boolean(toggle?.checked);

	return {
		column: c,
		el: h('div', { class: 'field' }, label, input, toggle ? h('label', { class: 'check small' }, toggle, toggle_label) : null),
		changed: inserting
			? () => !toggle?.checked
			: () => (toggle?.checked ?? false) !== (original === null) || !toggle?.checked && input.value !== initial,
		value: () => !inserting && toggle?.checked ? null : field_value(c, input.value)
	};
}

// ---- Audit ----

function audit_table(items) {
	return h('div', { style: 'overflow-x:auto' }, h('table', null,
		h('thead', null, h('tr', null, h('th', null, 'When'), h('th', null, 'Action'), h('th', null, 'Actor'), h('th', null, 'Entity'), h('th', null, 'Details'))),
		h('tbody', null, items.map(a => h('tr', null,
			h('td', { class: 'nowrap' }, datetime(a.created_at)),
			h('td', null, badge(a.action, a.action.includes('delete') ? 'bad' : 'info')),
			h('td', null, a.actor, a.actor_username ? h('div', { class: 'muted small' }, a.actor_username) : null),
			h('td', null, a.entity_table ? h('div', { class: 'small muted' }, a.entity_table) : null,
				a.entity_id ? (a.entity_table === 'tracks_table' || a.entity_table === 'media_table' ? link_track(a.entity_id, short_id(a.entity_id)) : h('span', { class: 'mono', title: a.entity_id }, short_id(a.entity_id))) : null),
			h('td', { style: 'min-width:280px' }, h('details', null, h('summary', { class: 'small ellipsis' }, preview(a.details)), json(a.details))))))));
}

function audit_view(main) {
	const f = kept('audit', { action: '', actor: '', entity_id: '' });
	let items = [];
	let has_more = false;
	const body = h('div');

	const input = (key, placeholder) => h('input', {
		placeholder, style: 'width:180px', value: f[key],
		oninput: (e) => { f[key] = e.target.value.trim(); },
		onkeydown: (e) => { if (e.key === 'Enter') void load(); }
	});

	const draw = () => rerender(body,
		h('div', { class: 'table-wrap' }, items.length === 0 ? h('div', { class: 'empty' }, 'No entries.') : audit_table(items)),
		has_more ? h('div', { style: 'margin-top:12px' }, h('button', { onclick: () => void load(items.at(-1).id) }, 'Load more')) : null);

	async function load(before_id) {
		keep('audit', f);
		try {
			const data = await api('GET', `/admin/audit${qs({ ...f, before_id })}`);
			items = before_id ? items.concat(data.items) : data.items;
			has_more = data.has_more;
			draw();
		} catch (err) {
			replace(body, error_view(err));
		}
	}

	main.append(h('h1', null, 'Audit log'),
		h('div', { class: 'toolbar' },
			input('action', 'action (e.g. merge)'),
			input('actor', 'actor (admin, reconcile)'),
			input('entity_id', 'entity id'),
			h('button', { class: 'primary', onclick: () => void load() }, 'Filter')),
		body);
	void load();
}

const VIEWS = {
	status: status_view,
	logs: logs_view,
	backups: backups_view,
	review: review_view,
	backpack: backpack_view,
	tracks: tracks_view,
	users: users_view,
	tables: tables_view,
	audit: audit_view
};

render();

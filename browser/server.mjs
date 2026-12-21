// Fetches genius.com for the API's on-demand Genius lookups (src/services/lyrics/genius_server.ts) from inside a
// headful, stealth-patched Chromium under Xvfb. Cloudflare challenges Node's own HTTP client on its TLS fingerprint
// even with a solved cf_clearance cookie, so the requests themselves have to come from the browser.
// Only reachable on the compose network. One request at a time in one warm page; the browser closes after
// BROWSER_IDLE_MS without requests and is relaunched on the next one (or after a crash).
//   GET  /health
//   POST /fetch { url, kind: 'html' | 'json', timeout_ms? } → { status, headers, body, outcome, clicks, ms }
// html: the page is navigated to `url` and the document's raw HTML is returned.
// json: `fetch(url)` runs inside the warm genius.com page (same-origin, its cookies), as the site's own scripts do.
// outcome: 'no_challenge' | 'passed' (cleared by waiting) | 'passed_after_click' (Turnstile checkbox) | 'failed'.
import { createServer } from 'node:http';
import { chromium } from 'patchright-core';

const PORT = Number(process.env.PORT ?? 8790);
const HOST = process.env.HOST ?? '0.0.0.0';
const EXECUTABLE = process.env.CHROMIUM_PATH ?? '/usr/bin/chromium';
const IDLE_MS = Number(process.env.BROWSER_IDLE_MS ?? 600_000);
const DEFAULT_TIMEOUT_MS = 45_000;
const MAX_TIMEOUT_MS = 120_000;
/** Wait this long for a challenge to clear on its own before looking for the checkbox. */
const PASSIVE_WAIT_MS = Number(process.env.BROWSER_PASSIVE_WAIT_MS ?? 8_000);
const MAX_CLICKS = Number(process.env.BROWSER_MAX_CLICKS ?? 3);
/**
 * Only the document and JSON are needed: images, media, fonts and third-party requests (ads, trackers) are dropped,
 * which roughly halves a lyrics page's load time and the browser's memory on the Pi. genius.com's own scripts and
 * Cloudflare's challenge still load.
 */
const BLOCK_ASSETS = process.env.BROWSER_BLOCK_ASSETS !== 'false';
const FIRST_PARTY = host => host === 'genius.com' || host.endsWith('.genius.com') || host === 'challenges.cloudflare.com';
const ALLOWED_HOSTS = new Set((process.env.BROWSER_ALLOWED_HOSTS ?? 'genius.com').split(',').map(h => h.trim()).filter(Boolean));
const HOME = 'https://genius.com/';

let browser = null;
let page = null;
let idle_timer = null;
let queue = Promise.resolve();

function log(msg, extra = {}) {
	process.stdout.write(`${JSON.stringify({ time: new Date().toISOString(), msg, ...extra })}\n`);
}

/** One request at a time. */
function serial(task) {
	const run = queue.then(task, task);
	queue = run.catch(() => {});
	return run;
}

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const rand = (min, max) => min + Math.random() * (max - min);
const is_challenge_title = title => /just a moment|attention required|verify you are human|checking your browser|un instant/iu.test(title);

async function close_browser(reason) {
	const b = browser;
	browser = null;
	page = null;
	if (b) {
		await b.close().catch(() => {});
		log('browser closed', { reason });
	}
}

function touch_idle() {
	clearTimeout(idle_timer);
	idle_timer = setTimeout(() => { serial(() => close_browser('idle')).catch(() => {}); }, IDLE_MS);
	idle_timer.unref();
}

/** The warm page, launching the browser first when it's closed or crashed. */
async function warm_page() {
	if (browser?.isConnected() && page && !page.isClosed()) return page;
	await close_browser('relaunch');
	const started = Date.now();
	const b = await chromium.launch({
		executablePath: EXECUTABLE,
		headless: false,
		args: ['--no-sandbox', '--disable-dev-shm-usage', '--window-size=1280,900']
	});
	b.on('disconnected', () => {
		if (browser === b) {
			browser = null;
			page = null;
			log('browser disconnected');
		}
	});
	// patchright: no viewport override, so the window and screen sizes agree.
	const ctx = await b.newContext({ viewport: null, locale: 'en-US' });
	if (BLOCK_ASSETS) {
		await ctx.route('**/*', (route) => {
			const request = route.request();
			const type = request.resourceType();
			const host = new URL(request.url()).hostname;
			return type === 'image' || type === 'media' || type === 'font' || !FIRST_PARTY(host) ? route.abort() : route.continue();
		});
	}
	browser = b;
	page = await ctx.newPage();
	log('browser launched', { version: b.version(), ms: Date.now() - started });
	return page;
}

async function on_challenge(p) {
	return is_challenge_title(await p.title().catch(() => ''));
}

/** Polls until the page is past the challenge or `until`. */
async function wait_cleared(p, until) {
	while (Date.now() < until) {
		if (!(await on_challenge(p))) return true;
		await sleep(500);
	}
	return !(await on_challenge(p));
}

/** The Turnstile iframe's box: its frame comes from challenges.cloudflare.com (patchright reaches closed shadow roots). */
async function turnstile_box(p) {
	for (const frame of p.frames()) {
		if (!frame.url().includes('challenges.cloudflare.com')) continue;
		const element = await frame.frameElement().catch(() => null);
		const box = element ? await element.boundingBox().catch(() => null) : null;
		if (box && box.width > 20 && box.height > 20) return box;
	}
	return null;
}

/** Moves along a slightly curved path in small steps, as a hand would, then clicks with a human press length. */
async function human_click(p, x, y) {
	const start = { x: rand(100, 400), y: rand(100, 300) };
	const bend = { x: (start.x + x) / 2 + rand(-60, 60), y: (start.y + y) / 2 + rand(-40, 40) };
	const steps = Math.round(rand(18, 30));
	await p.mouse.move(start.x, start.y);
	for (let i = 1; i <= steps; i++) {
		const t = i / steps;
		const ease = t < 0.5 ? 2 * t * t : 1 - (-2 * t + 2) ** 2 / 2;
		await p.mouse.move((1 - ease) ** 2 * start.x + 2 * (1 - ease) * ease * bend.x + ease ** 2 * x, (1 - ease) ** 2 * start.y + 2 * (1 - ease) * ease * bend.y + ease ** 2 * y);
		await sleep(rand(8, 25));
	}
	await sleep(rand(80, 250));
	await p.mouse.down();
	await sleep(rand(60, 140));
	await p.mouse.up();
}

/** Gets the page past a challenge it is showing: waits, then clicks the Turnstile checkbox a bounded number of times. */
async function solve(p, deadline) {
	if (await wait_cleared(p, Math.min(deadline, Date.now() + PASSIVE_WAIT_MS))) return { outcome: 'passed', clicks: 0 };
	let clicks = 0;
	while (clicks < MAX_CLICKS && Date.now() < deadline) {
		const box = await turnstile_box(p);
		if (!box) {
			// The widget may still be rendering, or the challenge may be passing on its own.
			if (await wait_cleared(p, Math.min(deadline, Date.now() + 3_000))) return { outcome: 'passed', clicks };
			continue;
		}
		clicks++;
		// The checkbox sits at the widget's left edge, vertically centred.
		await human_click(p, box.x + rand(22, 34), box.y + box.height / 2 + rand(-4, 4));
		if (await wait_cleared(p, Math.min(deadline, Date.now() + 10_000))) return { outcome: 'passed_after_click', clicks };
	}
	return { outcome: 'failed', clicks };
}

const challenged_response = r => r?.headers()['cf-mitigated'] === 'challenge';

/** Navigates the warm page to `url`, solving a challenge on the way; the response is the real document's. */
async function navigate(p, url, deadline) {
	let response = await p.goto(url, { waitUntil: 'domcontentloaded', timeout: Math.max(5_000, deadline - Date.now()) });
	if (!challenged_response(response) && !(await on_challenge(p))) return { response, outcome: 'no_challenge', clicks: 0 };
	const solved = await solve(p, deadline);
	if (solved.outcome !== 'failed') response = await p.goto(url, { waitUntil: 'domcontentloaded', timeout: Math.max(5_000, deadline - Date.now()) });
	return { response, ...solved };
}

async function fetch_html(p, url, deadline) {
	const nav = await navigate(p, url, deadline);
	const r = nav.response;
	return { status: r?.status() ?? 0, headers: pick_headers(r?.headers() ?? {}), body: r ? await r.text() : '', outcome: nav.outcome, clicks: nav.clicks };
}

async function in_page_fetch(p, url) {
	return p.evaluate(async (u) => {
		const res = await fetch(u, { headers: { 'accept': 'application/json, text/plain, */*', 'x-requested-with': 'XMLHttpRequest' }, credentials: 'include' });
		return { status: res.status, headers: { 'content-type': res.headers.get('content-type'), 'cf-mitigated': res.headers.get('cf-mitigated') }, body: await res.text() };
	}, url);
}

async function fetch_json(p, url, deadline) {
	let outcome = 'no_challenge';
	let clicks = 0;
	// Same-origin with the site: the warm page has to be on genius.com and past any challenge.
	if (!p.url().startsWith(HOME) || await on_challenge(p)) ({ outcome, clicks } = await navigate(p, HOME, deadline));
	let r = await in_page_fetch(p, url);
	if (r.headers['cf-mitigated'] === 'challenge' && outcome !== 'failed') {
		// Challenged mid-session: solve it on a page load, then try once more.
		const nav = await navigate(p, HOME, deadline);
		outcome = nav.outcome;
		clicks += nav.clicks;
		if (outcome !== 'failed') r = await in_page_fetch(p, url);
	}
	return { ...r, outcome, clicks };
}

function pick_headers(h) {
	return { 'content-type': h['content-type'] ?? null, 'cf-mitigated': h['cf-mitigated'] ?? null };
}

async function handle(body) {
	const url = new URL(String(body.url ?? ''));
	if (url.protocol !== 'https:' || !ALLOWED_HOSTS.has(url.hostname.replace(/^www\./u, ''))) throw Object.assign(new Error(`host not allowed: ${url.hostname}`), { status: 400 });
	const kind = body.kind === 'json' ? 'json' : 'html';
	const timeout_ms = Math.min(MAX_TIMEOUT_MS, Math.max(5_000, Number(body.timeout_ms) || DEFAULT_TIMEOUT_MS));
	return serial(async () => {
		const started = Date.now();
		const deadline = started + timeout_ms;
		touch_idle();
		try {
			const p = await warm_page();
			const out = kind === 'json' ? await fetch_json(p, url.href, deadline) : await fetch_html(p, url.href, deadline);
			const ms = Date.now() - started;
			log('fetch', { kind, path: url.pathname, status: out.status, outcome: out.outcome, clicks: out.clicks, bytes: out.body.length, ms });
			return { ...out, ms };
		} catch (e) {
			// A crashed or wedged browser is relaunched on the next request.
			if (!browser?.isConnected()) await close_browser('crashed');
			throw e;
		}
	});
}

function read_json(req) {
	return new Promise((resolve, reject) => {
		let data = '';
		req.setEncoding('utf8');
		req.on('data', (chunk) => {
			data += chunk;
			if (data.length > 64 * 1024) reject(Object.assign(new Error('body too large'), { status: 413 }));
		});
		req.on('end', () => {
			try { resolve(data ? JSON.parse(data) : {}); } catch { reject(Object.assign(new Error('invalid json'), { status: 400 })); }
		});
		req.on('error', reject);
	});
}

const server = createServer(async (req, res) => {
	const send = (status, payload) => {
		res.writeHead(status, { 'content-type': 'application/json' });
		res.end(JSON.stringify(payload));
	};
	try {
		if (req.method === 'GET' && req.url === '/health') return send(200, { ok: true, browser: browser?.isConnected() ?? false });
		if (req.method === 'POST' && req.url === '/fetch') return send(200, await handle(await read_json(req)));
		send(404, { error: 'not found' });
	} catch (e) {
		log('request failed', { path: req.url, error: String(e?.message ?? e) });
		send(e?.status ?? 502, { error: String(e?.message ?? e) });
	}
});

server.listen(PORT, HOST, () => log('listening', { port: PORT }));
for (const signal of ['SIGTERM', 'SIGINT']) {
	process.on(signal, () => {
		server.close();
		close_browser('shutdown').finally(() => process.exit(0));
	});
}

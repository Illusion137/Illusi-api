// Solves genius.com's Cloudflare challenge in a headful, stealth-patched Chromium (under Xvfb) and hands the API the
// cookies and User-Agent; the API sends them with its own requests (src/services/lyrics/genius_clearance.ts).
// Only reachable on the compose network. One solve at a time; the browser is closed after every solve.
//   GET  /health
//   POST /clearance { url, timeout_ms? } → { user_agent, cookies, status, outcome }
// outcome: 'no_challenge' | 'passed' (cleared by waiting) | 'passed_after_click' (Turnstile checkbox clicked).
import { createServer } from 'node:http';
import { chromium } from 'patchright-core';

const PORT = Number(process.env.PORT ?? 8790);
const HOST = process.env.HOST ?? '0.0.0.0';
const EXECUTABLE = process.env.CHROMIUM_PATH ?? '/usr/bin/chromium';
const DEFAULT_TIMEOUT_MS = 45_000;
const MAX_TIMEOUT_MS = 120_000;
/** Wait this long for the challenge to clear on its own before looking for the checkbox. */
const PASSIVE_WAIT_MS = Number(process.env.BROWSER_PASSIVE_WAIT_MS ?? 8_000);
const MAX_CLICKS = Number(process.env.BROWSER_MAX_CLICKS ?? 3);
const ALLOWED_HOSTS = new Set((process.env.BROWSER_ALLOWED_HOSTS ?? 'genius.com').split(',').map(h => h.trim()).filter(Boolean));

let queue = Promise.resolve();

function log(msg, extra = {}) {
	process.stdout.write(`${JSON.stringify({ time: new Date().toISOString(), msg, ...extra })}\n`);
}

/** One solve at a time. */
function serial(task) {
	const run = queue.then(task, task);
	queue = run.catch(() => {});
	return run;
}

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const rand = (min, max) => min + Math.random() * (max - min);
const is_challenge_title = title => /just a moment|attention required|verify you are human|checking your browser|un instant/iu.test(title);

async function cleared(page, ctx, url) {
	const title = await page.title().catch(() => '');
	const cookies = await ctx.cookies(url);
	return !is_challenge_title(title) && cookies.some(c => c.name === 'cf_clearance');
}

/** Polls until cleared or `until`. */
async function wait_cleared(page, ctx, url, until) {
	while (Date.now() < until) {
		if (await cleared(page, ctx, url)) return true;
		await sleep(500);
	}
	return cleared(page, ctx, url);
}

/** The Turnstile iframe's box: its frame comes from challenges.cloudflare.com (patchright reaches closed shadow roots). */
async function turnstile_box(page) {
	for (const frame of page.frames()) {
		if (!frame.url().includes('challenges.cloudflare.com')) continue;
		const element = await frame.frameElement().catch(() => null);
		const box = element ? await element.boundingBox().catch(() => null) : null;
		if (box && box.width > 20 && box.height > 20) return box;
	}
	return null;
}

/** Moves along a slightly curved path in small steps, as a hand would, then clicks with a human press length. */
async function human_click(page, x, y) {
	const start = { x: rand(100, 400), y: rand(100, 300) };
	const bend = { x: (start.x + x) / 2 + rand(-60, 60), y: (start.y + y) / 2 + rand(-40, 40) };
	const steps = Math.round(rand(18, 30));
	await page.mouse.move(start.x, start.y);
	for (let i = 1; i <= steps; i++) {
		const t = i / steps;
		const ease = t < 0.5 ? 2 * t * t : 1 - (-2 * t + 2) ** 2 / 2;
		const px = (1 - ease) ** 2 * start.x + 2 * (1 - ease) * ease * bend.x + ease ** 2 * x;
		const py = (1 - ease) ** 2 * start.y + 2 * (1 - ease) * ease * bend.y + ease ** 2 * y;
		await page.mouse.move(px, py);
		await sleep(rand(8, 25));
	}
	await sleep(rand(80, 250));
	await page.mouse.down();
	await sleep(rand(60, 140));
	await page.mouse.up();
}

async function solve(url, timeout_ms) {
	const started = Date.now();
	const deadline = started + timeout_ms;
	// A fresh profile per solve: no state to go stale between solves, and nothing left running.
	const browser = await chromium.launch({
		executablePath: EXECUTABLE,
		headless: false,
		args: ['--no-sandbox', '--disable-dev-shm-usage', '--window-size=1280,900']
	});
	try {
		// patchright: no viewport override, so the window and screen sizes agree.
		const ctx = await browser.newContext({ viewport: null, locale: 'en-US' });
		const page = await ctx.newPage();
		const response = await page.goto(url, { waitUntil: 'domcontentloaded', timeout: timeout_ms });
		const status = response?.status() ?? 0;
		const challenged = response?.headers()['cf-mitigated'] === 'challenge' || is_challenge_title(await page.title().catch(() => ''));
		let outcome = 'no_challenge';
		let clicks = 0;
		if (challenged) {
			outcome = 'failed';
			if (await wait_cleared(page, ctx, url, Math.min(deadline, Date.now() + PASSIVE_WAIT_MS))) outcome = 'passed';
			while (outcome === 'failed' && clicks < MAX_CLICKS && Date.now() < deadline) {
				const box = await turnstile_box(page);
				if (!box) {
					// The widget may still be rendering, or the challenge may be passing on its own.
					if (await wait_cleared(page, ctx, url, Math.min(deadline, Date.now() + 3_000))) outcome = 'passed';
					continue;
				}
				clicks++;
				// The checkbox sits at the widget's left edge, vertically centred.
				await human_click(page, box.x + rand(22, 34), box.y + box.height / 2 + rand(-4, 4));
				if (await wait_cleared(page, ctx, url, Math.min(deadline, Date.now() + 10_000))) outcome = 'passed_after_click';
			}
		}
		const user_agent = await page.evaluate(() => navigator.userAgent);
		const cookies = (await ctx.cookies(url)).map(({ name, value, domain, path, expires }) => ({ name, value, domain, path, expires }));
		const has_clearance = cookies.some(c => c.name === 'cf_clearance');
		log('clearance', { host: new URL(url).hostname, status, outcome, clicks, has_clearance, ms: Date.now() - started });
		return { user_agent, cookies, status, outcome, clicks, blocked: outcome === 'failed' };
	} finally {
		await browser.close().catch(() => {});
	}
}

async function handle(body) {
	const url = new URL(String(body.url ?? ''));
	if (url.protocol !== 'https:' || !ALLOWED_HOSTS.has(url.hostname.replace(/^www\./u, ''))) throw Object.assign(new Error(`host not allowed: ${url.hostname}`), { status: 400 });
	const timeout_ms = Math.min(MAX_TIMEOUT_MS, Math.max(5_000, Number(body.timeout_ms) || DEFAULT_TIMEOUT_MS));
	return serial(() => solve(url.href, timeout_ms));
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
		if (req.method === 'GET' && req.url === '/health') return send(200, { ok: true });
		if (req.method === 'POST' && req.url === '/clearance') return send(200, await handle(await read_json(req)));
		send(404, { error: 'not found' });
	} catch (e) {
		log('request failed', { path: req.url, error: String(e?.message ?? e) });
		send(e?.status ?? 502, { error: String(e?.message ?? e) });
	}
});

server.listen(PORT, HOST, () => log('listening', { port: PORT }));
for (const signal of ['SIGTERM', 'SIGINT']) process.on(signal, () => server.close(() => process.exit(0)));

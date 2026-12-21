#!/usr/bin/env node
// Stands in for curl-impersonate in the in-process lyrics tests: answers genius.com URLs from files in
// $FAKE_GENIUS_DIR (search.json, page.html), the way the real binary reports them to lib-origin's curl transport
// (body on stdout, `--write-out` status and header JSON on stderr). A query containing "challenge" is challenged.
import { appendFileSync, readFileSync } from 'node:fs';
import path from 'node:path';

const args = process.argv.slice(2);
if (args.includes('--version')) {
	process.stdout.write('curl 8.23.0-IMPERSONATE (fake)\n');
	process.exit(0);
}
const url = new URL(args[args.indexOf('--url') + 1]);
const dir = process.env.FAKE_GENIUS_DIR;
appendFileSync(path.join(dir, 'requests.log'), `${url.href}\n`);
const marker = args[args.indexOf('--write-out') + 1].replace('%{stderr}', '').split('%{http_code}')[0];
const reply = (status, body, headers) => {
	process.stdout.write(body);
	process.stderr.write(`${marker}${status}\n${JSON.stringify(headers)}`);
};
if (url.search.includes('challenge')) reply(403, '<title>Just a moment...</title>', { 'cf-mitigated': ['challenge'], 'content-type': ['text/html'] });
else if (url.pathname.startsWith('/api/')) reply(200, readFileSync(path.join(dir, 'search.json')), { 'content-type': ['application/json'], 'set-cookie': ['__cf_bm=fake; Path=/; Domain=genius.com'] });
else reply(200, readFileSync(path.join(dir, 'page.html')), { 'content-type': ['text/html'] });

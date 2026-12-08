import { mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest';
import { config } from '../../config';
import { backup_summary, list_bucket_backups, list_local_backups } from './backups';

const dir = mkdtempSync(path.join(tmpdir(), 'illusi-admin-backups-'));
const saved = { ...config };
afterAll(() => { rmSync(dir, { recursive: true, force: true }); });
afterEach(() => {
	Object.assign(config, saved);
	vi.unstubAllGlobals();
	vi.useRealTimers();
});

const stamp = (d: Date) => d.toISOString().replace(/[-:]|\.\d{3}/gu, '');
const recent = new Date(Date.now() - 3 * 3600_000);
recent.setUTCMilliseconds(0);
writeFileSync(path.join(dir, `illusi-${stamp(recent)}.dump.gpg`), 'x'.repeat(10));
writeFileSync(path.join(dir, 'illusi-20261117T013002Z.dump.gpg'), 'x');
writeFileSync(path.join(dir, 'manual-pre-wipe.dump'), 'xx');
utimesSync(path.join(dir, 'manual-pre-wipe.dump'), new Date('2026-11-23T05:28:20Z'), new Date('2026-11-23T05:28:20Z'));
writeFileSync(path.join(dir, 'illusi-20261206T013000Z.dump.gpg.partial'), 'x');
writeFileSync(path.join(dir, '.last-run.json'), '{}');

describe('list_local_backups', () => {
	it('lists dumps newest first, dated by name or else by mtime, skipping partial and status files', async () => {
		const files = await list_local_backups(dir);
		expect(files).toEqual([
			{ name: `illusi-${stamp(recent)}.dump.gpg`, size: 10, taken_at: recent.toISOString(), scheduled: true, encrypted: true },
			{ name: 'manual-pre-wipe.dump', size: 2, taken_at: '2026-11-23T05:28:20.000Z', scheduled: false, encrypted: false },
			{ name: 'illusi-20261117T013002Z.dump.gpg', size: 1, taken_at: '2026-11-17T01:30:02.000Z', scheduled: true, encrypted: true }
		]);
	});

	it('is empty for a missing directory', async () => {
		expect(await list_local_backups(path.join(dir, 'missing'))).toEqual([]);
	});
});

describe('backup_summary', () => {
	it('is ok with a recent scheduled dump and a successful last run', async () => {
		config.BACKUP_DIR = dir;
		writeFileSync(path.join(dir, '.last-run.json'), JSON.stringify({ finished_at: recent.toISOString(), ok: true, exit_code: 0, message: 'ok' }));
		const s = await backup_summary();
		expect(s.ok).toBe(true);
		expect(s.newest?.taken_at).toBe(recent.toISOString());
	});

	it('is not ok when the last run failed', async () => {
		config.BACKUP_DIR = dir;
		writeFileSync(path.join(dir, '.last-run.json'), JSON.stringify({ finished_at: recent.toISOString(), ok: false, exit_code: 2, message: 'failed' }));
		expect((await backup_summary()).ok).toBe(false);
	});

	it('is not ok when the newest scheduled dump is over a day old', async () => {
		config.BACKUP_DIR = dir;
		vi.useFakeTimers({ now: recent.getTime() + 30 * 3600_000, toFake: ['Date'] });
		const s = await backup_summary();
		expect(s.ok).toBe(false);
		expect(s.stale_after_hours).toBe(26);
	});
});

describe('list_bucket_backups', () => {
	it('is null without a bucket', async () => {
		config.BACKUP_S3_ENDPOINT = '';
		expect(await list_bucket_backups()).toBeNull();
	});

	it('lists the scheduled dumps under the prefix with a signed ListObjectsV2 request', async () => {
		Object.assign(config, { BACKUP_S3_ENDPOINT: 'https://eu2.contabostorage.com', BACKUP_S3_BUCKET: 'illusi-backups', BACKUP_S3_ACCESS_KEY: 'a', BACKUP_S3_SECRET_KEY: 's' });
		const fetch_mock = vi.fn(async (_url: URL, _init: RequestInit) => new Response(`<?xml version="1.0"?><ListBucketResult>
			<Contents><Key>db/illusi-20261120T013009Z.dump.gpg</Key><LastModified>2026-11-20T01:30:12.000Z</LastModified><Size>239711</Size></Contents>
			<Contents><Key>db/illusi-20261121T013007Z.dump.gpg</Key><LastModified>2026-11-21T01:30:10.000Z</LastModified><Size>239712</Size></Contents>
			<Contents><Key>db/notes.txt</Key><LastModified>2026-11-21T01:30:10.000Z</LastModified><Size>3</Size></Contents>
		</ListBucketResult>`));
		vi.stubGlobal('fetch', fetch_mock);
		const files = await list_bucket_backups();
		expect(files?.map(f => [f.name, f.size])).toEqual([['illusi-20261121T013007Z.dump.gpg', 239712], ['illusi-20261120T013009Z.dump.gpg', 239711]]);
		const [url, init] = fetch_mock.mock.calls[0];
		expect(url.toString()).toBe('https://eu2.contabostorage.com/illusi-backups?list-type=2&prefix=db%2F');
		expect((init.headers as Record<string, string>).authorization).toMatch(/^AWS4-HMAC-SHA256 /u);
	});

	it('reports the error code of a refused request', async () => {
		Object.assign(config, { BACKUP_S3_ENDPOINT: 'https://eu2.contabostorage.com', BACKUP_S3_BUCKET: 'b' });
		vi.stubGlobal('fetch', vi.fn(async () => new Response('<Error><Code>AccessDenied</Code></Error>', { status: 403 })));
		await expect(list_bucket_backups()).rejects.toThrow('the bucket answered 403 (AccessDenied)');
	});
});

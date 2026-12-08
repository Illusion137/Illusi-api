import { readdir, readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import { config } from '../../config';
import { sign_s3_request } from '../media/remote';

/** scripts/backup.sh runs daily at 02:30; past this the newest scheduled dump counts as stale. */
const STALE_AFTER_HOURS = 26;
const SCHEDULED_RE = /^illusi-(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})Z\.dump(\.gpg)?$/u;

export interface BackupFile {
	name: string;
	size: number;
	/** From the file name for scheduled dumps, else when the file was last written. */
	taken_at: string;
	/** Written by the daily timer (`illusi-<stamp>.dump[.gpg]`); anything else was dumped by hand. */
	scheduled: boolean;
	encrypted: boolean;
}

/** What scripts/lib/run_status.sh writes after each backup or restore test. */
export interface RunStatus { finished_at: string; ok: boolean; exit_code: number; message: string }

function backup_file(name: string, size: number, modified_at: Date): BackupFile {
	const m = SCHEDULED_RE.exec(name);
	const taken_at = m ? new Date(`${m[1]}-${m[2]}-${m[3]}T${m[4]}:${m[5]}:${m[6]}Z`) : modified_at;
	return { name, size, taken_at: taken_at.toISOString(), scheduled: m !== null, encrypted: name.endsWith('.gpg') };
}

const newest_first = (a: BackupFile, b: BackupFile) => b.taken_at.localeCompare(a.taken_at);

/** Dumps in BACKUP_DIR (the dotfiles and half-written `.partial` files left out), newest first. */
export async function list_local_backups(dir = config.BACKUP_DIR): Promise<BackupFile[]> {
	let names: string[];
	try {
		names = await readdir(dir);
	} catch (err) {
		if ((err as NodeJS.ErrnoException).code === 'ENOENT') return [];
		throw err;
	}
	const files: BackupFile[] = [];
	for (const name of names) {
		if (name.startsWith('.') || name.endsWith('.partial') || !/\.dump(\.gpg)?$/u.test(name)) continue;
		const s = await stat(path.join(dir, name));
		if (s.isFile()) files.push(backup_file(name, s.size, s.mtime));
	}
	return files.sort(newest_first);
}

async function read_run_status(file: string): Promise<RunStatus | null> {
	try {
		return JSON.parse(await readFile(file, 'utf8')) as RunStatus;
	} catch {
		return null;
	}
}

/** Scheduled dumps in the backup bucket, newest first; null when no bucket is configured. */
export async function list_bucket_backups(): Promise<BackupFile[] | null> {
	if (!config.BACKUP_S3_ENDPOINT) return null;
	const url = new URL(`${config.BACKUP_S3_ENDPOINT}/${config.BACKUP_S3_BUCKET}`);
	url.searchParams.set('list-type', '2');
	url.searchParams.set('prefix', `${config.BACKUP_S3_DB_PREFIX}/`);
	const { host: _host, ...headers } = sign_s3_request({
		method: 'GET',
		url,
		region: config.BACKUP_S3_REGION,
		access_key: config.BACKUP_S3_ACCESS_KEY,
		secret_key: config.BACKUP_S3_SECRET_KEY,
		now: new Date()
	});
	const res = await fetch(url, { headers, signal: AbortSignal.timeout(15_000) });
	const body = await res.text();
	if (!res.ok) {
		const code = /<Code>([^<]+)<\/Code>/u.exec(body)?.[1];
		throw new Error(`the bucket answered ${res.status}${code ? ` (${code})` : ''}`);
	}
	const files: BackupFile[] = [];
	for (const [, entry] of body.matchAll(/<Contents>([\s\S]*?)<\/Contents>/gu)) {
		const tag = (name: string) => new RegExp(`<${name}>([^<]*)</${name}>`, 'u').exec(entry)?.[1] ?? '';
		const name = path.posix.basename(tag('Key'));
		if (SCHEDULED_RE.test(name)) files.push(backup_file(name, Number(tag('Size')), new Date(tag('LastModified'))));
	}
	return files.sort(newest_first);
}

/** For the status page: is the newest scheduled dump recent, and did the last run work? Local files only (cheap). */
export async function backup_summary() {
	try {
		const [files, last_run] = await Promise.all([list_local_backups(), read_run_status(path.join(config.BACKUP_DIR, '.last-run.json'))]);
		const newest = files.find(f => f.scheduled) ?? null;
		const fresh = newest !== null && Date.now() - new Date(newest.taken_at).getTime() < STALE_AFTER_HOURS * 3600_000;
		return { ok: fresh && last_run?.ok !== false, newest, last_run, stale_after_hours: STALE_AFTER_HOURS };
	} catch (err) {
		return { ok: false, newest: null, last_run: null, stale_after_hours: STALE_AFTER_HOURS, error: (err as Error).message };
	}
}

/** Everything the dashboard's Backups page shows. */
export async function backups_overview() {
	const [summary, local, restore_test, bucket] = await Promise.all([
		backup_summary(),
		list_local_backups(),
		read_run_status(path.join(config.BACKUP_DIR, '.restore-test.json')),
		list_bucket_backups().then(files => ({ files, error: null }), (err: Error) => ({ files: [], error: err.message }))
	]);
	return {
		...summary,
		dir: config.BACKUP_DIR,
		local,
		restore_test,
		bucket: { configured: Boolean(config.BACKUP_S3_ENDPOINT), bucket: config.BACKUP_S3_BUCKET || null, ...bucket }
	};
}

import { createHash, createHmac } from 'node:crypto';
import { config } from '../../config';
import { logger } from '../../core/log';

const log = logger('media');

/**
 * Public URL of a file in the media bucket, keyed by its path under MEDIA_DIR (`<uuid>.m4a`, `artwork/<uuid>.jpg`),
 * or null when there is no bucket. scripts/backup-media.sh moves files there, so a file missing locally is served from it.
 */
export function remote_media_url(key: string): string | null {
	return config.MEDIA_PUBLIC_URL ? `${config.MEDIA_PUBLIC_URL}/${key}` : null;
}

const sha256 = (data: string) => createHash('sha256').update(data).digest('hex');
const hmac = (key: string | Buffer, data: string) => createHmac('sha256', key).update(data).digest();

interface SignInput {
	method: string;
	url: URL;
	region: string;
	access_key: string;
	secret_key: string;
	now: Date;
	/** Extra headers to sign. */
	headers?: Record<string, string>;
}

// RFC 3986 encoding, as Signature V4 wants it for the canonical query string.
const uri_encode = (s: string) => encodeURIComponent(s).replace(/[!'()*]/gu, c => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);

/** AWS Signature V4 headers for an S3 request without a body. */
export function sign_s3_request(input: SignInput): Record<string, string> {
	const amz_date = input.now.toISOString().replace(/[-:]|\.\d{3}/gu, '');
	const day = amz_date.slice(0, 8);
	const payload_hash = sha256('');
	const headers: Record<string, string> = { 'host': input.url.host, 'x-amz-content-sha256': payload_hash, 'x-amz-date': amz_date };
	for (const [name, value] of Object.entries(input.headers ?? {})) headers[name.toLowerCase()] = value.trim();
	const names = Object.keys(headers).sort();
	const signed_headers = names.join(';');
	const query = [...input.url.searchParams].map(([k, v]) => `${uri_encode(k)}=${uri_encode(v)}`).sort().join('&');
	const canonical = [input.method, input.url.pathname, query, names.map(n => `${n}:${headers[n]}\n`).join(''), signed_headers, payload_hash].join('\n');
	const scope = `${day}/${input.region}/s3/aws4_request`;
	const string_to_sign = ['AWS4-HMAC-SHA256', amz_date, scope, sha256(canonical)].join('\n');
	const key = ['s3', 'aws4_request'].reduce(hmac, hmac(hmac(`AWS4${input.secret_key}`, day), input.region));
	const signature = createHmac('sha256', key).update(string_to_sign).digest('hex');
	headers.authorization = `AWS4-HMAC-SHA256 Credential=${input.access_key}/${scope}, SignedHeaders=${signed_headers}, Signature=${signature}`;
	return headers;
}

/**
 * Deletes files (paths under MEDIA_DIR) from the media bucket so their public URLs stop working. A file that isn't
 * there is fine. Does nothing without MEDIA_S3_ENDPOINT; failures are logged, never thrown.
 */
export async function delete_remote_media(keys: readonly string[]): Promise<void> {
	if (!config.MEDIA_S3_ENDPOINT) return;
	for (const key of keys) {
		const url = new URL(`${config.MEDIA_S3_ENDPOINT}/${config.MEDIA_S3_BUCKET}/${key}`);
		const { host: _host, ...headers } = sign_s3_request({
			method: 'DELETE',
			url,
			region: config.MEDIA_S3_REGION,
			access_key: config.MEDIA_S3_ACCESS_KEY,
			secret_key: config.MEDIA_S3_SECRET_KEY,
			now: new Date()
		});
		try {
			const res = await fetch(url, { method: 'DELETE', headers, signal: AbortSignal.timeout(15_000) });
			await res.body?.cancel();
			if (!res.ok && res.status !== 404) log.error('could not delete media from the bucket', { key, status: res.status });
		} catch (err) {
			log.error('could not delete media from the bucket', { key, err });
		}
	}
}

export interface RemoteObject { key: string; size: number; modified_at: Date }

const xml_unescape = (s: string) => s.replace(/&lt;/gu, '<').replace(/&gt;/gu, '>').replace(/&quot;/gu, '"').replace(/&apos;/gu, '\'').replace(/&amp;/gu, '&');

/** The objects of one ListObjectsV2 page (S3's XML, read without a parser: only Key, Size and LastModified are used). */
export function parse_list_page(xml: string): { objects: RemoteObject[]; next: string | null } {
	const objects: RemoteObject[] = [];
	for (const [, body] of xml.matchAll(/<Contents>([\s\S]*?)<\/Contents>/gu)) {
		const key = /<Key>([\s\S]*?)<\/Key>/u.exec(body)?.[1];
		if (key === undefined) continue;
		objects.push({
			key: xml_unescape(key),
			size: Number(/<Size>(\d+)<\/Size>/u.exec(body)?.[1] ?? 0),
			modified_at: new Date(/<LastModified>([^<]+)<\/LastModified>/u.exec(body)?.[1] ?? 0)
		});
	}
	const truncated = xml.includes('<IsTruncated>true</IsTruncated>');
	const next = /<NextContinuationToken>([^<]+)<\/NextContinuationToken>/u.exec(xml)?.[1];
	return { objects, next: truncated && next ? xml_unescape(next) : null };
}

/** Every object in the media bucket (paged, 1000 at a time), or null without a bucket. Throws when the bucket can't be listed. */
export async function list_remote_media(): Promise<RemoteObject[] | null> {
	if (!config.MEDIA_S3_ENDPOINT || !config.MEDIA_S3_BUCKET) return null;
	const out: RemoteObject[] = [];
	let token: string | null = null;
	do {
		const url = new URL(`${config.MEDIA_S3_ENDPOINT}/${config.MEDIA_S3_BUCKET}`);
		url.searchParams.set('list-type', '2');
		url.searchParams.set('max-keys', '1000');
		if (token) url.searchParams.set('continuation-token', token);
		const { host: _host, ...headers } = sign_s3_request({
			method: 'GET', url, region: config.MEDIA_S3_REGION, access_key: config.MEDIA_S3_ACCESS_KEY, secret_key: config.MEDIA_S3_SECRET_KEY, now: new Date()
		});
		const res = await fetch(url, { headers, signal: AbortSignal.timeout(30_000) });
		const body = await res.text();
		if (!res.ok) throw new Error(`listing the media bucket failed (${res.status})`);
		const page = parse_list_page(body);
		out.push(...page.objects);
		token = page.next;
	} while (token);
	return out;
}

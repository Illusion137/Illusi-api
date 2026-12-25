import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { rm } from 'node:fs/promises';
import path from 'node:path';
import { config } from '../../config';
import { HttpError } from '../../core/http';
import type { AudioKind } from './sniff';
import { MIME_BY_EXT } from './sniff';

export const M4A_KIND: AudioKind = { ext: 'm4a', mime: MIME_BY_EXT.m4a };

const STDERR_TAIL_BYTES = 2048;

class ProcessError extends Error {
	constructor(message: string, public timed_out: boolean) {
		super(message);
	}
}

/** Niceness for ffmpeg/ffprobe, so encodes yield the CPU to the API and the database. */
const NICENESS = '10';

/**
 * Runs a binary at lower CPU priority and resolves with its stdout; rejects with the tail of stderr on a non-zero
 * exit or timeout.
 */
function run(cmd: string, args: readonly string[], timeout_ms: number): Promise<string> {
	return new Promise((resolve, reject) => {
		const child = spawn('nice', ['-n', NICENESS, cmd, ...args], { stdio: ['ignore', 'pipe', 'pipe'] });
		let stdout = '';
		let stderr = '';
		let timed_out = false;
		const timer = setTimeout(() => {
			timed_out = true;
			child.kill('SIGKILL');
		}, timeout_ms);
		child.stdout.setEncoding('utf8').on('data', (chunk: string) => { stdout += chunk; });
		child.stderr.setEncoding('utf8').on('data', (chunk: string) => { stderr = (stderr + chunk).slice(-STDERR_TAIL_BYTES); });
		child.on('error', (err) => {
			clearTimeout(timer);
			reject(err);
		});
		child.on('close', (code) => {
			clearTimeout(timer);
			if (code === 0 && !timed_out) resolve(stdout);
			else reject(new ProcessError(timed_out ? `${cmd} timed out` : `${cmd} exited with ${code}: ${stderr.trim()}`, timed_out));
		});
	});
}

let active = 0;
const waiting: (() => void)[] = [];

/** Bounds how many ffmpeg processes run at once; the rest queue in arrival order. */
async function with_slot<T>(task: () => Promise<T>): Promise<T> {
	if (active >= Math.max(1, Math.floor(config.MEDIA_TRANSCODE_CONCURRENCY))) await new Promise<void>(resolve => waiting.push(resolve));
	else active++;
	try {
		return await task();
	} finally {
		const next = waiting.shift();
		if (next) next();
		else active--;
	}
}

interface AudioInfo {
	codec: string | null;
	duration_s: number | null;
}

/** Codec of the first audio stream (or null if none) and container duration in seconds, via one ffprobe call. */
async function audio_info(input: string): Promise<AudioInfo> {
	const out = await run('ffprobe', [
		'-v', 'error', '-select_streams', 'a:0',
		'-show_entries', 'stream=codec_name:format=duration',
		'-of', 'json', input
	], config.MEDIA_TRANSCODE_TIMEOUT_MS);
	const parsed = JSON.parse(out) as { streams?: { codec_name?: string }[]; format?: { duration?: string } };
	const codec = parsed.streams?.[0]?.codec_name?.trim() || null;
	const duration = parsed.format?.duration === undefined ? NaN : Number(parsed.format.duration);
	return { codec, duration_s: Number.isFinite(duration) && duration > 0 ? duration : null };
}

/**
 * Picks an AAC bitrate (in kbps) for oversized/compressible uploads that stays at or below the configured compressed
 * bitrate while fitting under `max_bytes` (with container headroom) on multi-hour tracks.
 */
export function compressed_bitrate_kbps(duration_s: number | null, max_bytes: number, configured_kbps: number): number {
	if (duration_s === null || !Number.isFinite(duration_s) || duration_s <= 0) return configured_kbps;
	// Leave 10% headroom for MP4 framing/faststart tables so the final file stays strictly <= max_bytes.
	const max_fit = Math.floor((max_bytes * 8 * 0.9) / duration_s / 1000);
	return Math.max(32, Math.min(configured_kbps, max_fit));
}

/**
 * Converts an upload to audio-only AAC in an `.m4a` container next to it and returns the new path. Normal-sized AAC
 * input (`compress = false`) is remuxed without re-encoding; other audio or oversized uploads (`compress = true`) are
 * encoded to AAC, stripping all video/cover/subtitle streams, with `+faststart` for ranged streaming. Undecodable
 * input is a 422; the caller owns the input file.
 */
export async function transcode_to_m4a(input: string, out_dir: string, compress = false): Promise<string> {
	const output = path.join(out_dir, `${randomUUID()}.m4a.part`);
	try {
		await with_slot(async () => {
			const info = await audio_info(input);
			if (info.codec === null) throw new HttpError(422, 'no audio stream found');
			const configured_compressed = Number.parseInt(config.MEDIA_COMPRESSED_AAC_BITRATE, 10) || 128;
			const bitrate = compress
				? `${compressed_bitrate_kbps(info.duration_s, config.MEDIA_MAX_BYTES, configured_compressed)}k`
				: config.MEDIA_AAC_BITRATE;
			const encode = !compress && info.codec === 'aac' ? ['-c:a', 'copy'] : ['-c:a', 'aac', '-b:a', bitrate];
			await run('ffmpeg', [
				'-nostdin', '-hide_banner', '-loglevel', 'error',
				'-i', input,
				'-map', '0:a:0', '-vn', '-sn', '-dn', ...encode,
				'-movflags', '+faststart', '-f', 'mp4', output
			], config.MEDIA_TRANSCODE_TIMEOUT_MS);
		});
		return output;
	} catch (err) {
		await rm(output, { force: true });
		if (err instanceof ProcessError) {
			if (err.timed_out) throw new HttpError(503, 'transcoding timed out');
			throw new HttpError(422, 'could not decode audio', { detail: err.message });
		}
		throw err;
	}
}

/**
 * Re-encodes an uploaded image as a baseline JPEG, or a WebP that keeps transparency, no larger than `max_px` on either
 * side (never upscaled), dropping every metadata block (EXIF GPS included). Undecodable input is a 422; the caller
 * owns both files.
 */
export async function normalize_image(input: string, output: string, max_px: number, format: 'jpeg' | 'webp' = 'jpeg'): Promise<void> {
	const px = String(Math.max(16, Math.floor(max_px)));
	const scale = `scale=w='min(${px},iw)':h='min(${px},ih)':force_original_aspect_ratio=decrease`;
	const encode = format === 'jpeg'
		? ['-vf', `${scale},format=yuvj420p`, '-q:v', '3', '-c:v', 'mjpeg', '-f', 'image2', '-update', '1']
		: ['-vf', `${scale},format=yuva420p`, '-quality', '80', '-c:v', 'libwebp', '-f', 'webp'];
	try {
		await with_slot(async () => {
			await run('ffmpeg', [
				'-nostdin', '-hide_banner', '-loglevel', 'error', '-y',
				'-i', input,
				'-map', '0:v:0', '-frames:v', '1', '-map_metadata', '-1',
				...encode, output
			], config.MEDIA_TRANSCODE_TIMEOUT_MS);
		});
	} catch (err) {
		await rm(output, { force: true });
		if (err instanceof ProcessError) {
			if (err.timed_out) throw new HttpError(503, 'image processing timed out');
			throw new HttpError(422, 'could not decode image', { detail: err.message });
		}
		throw err;
	}
}

/**
 * Remuxes a fragmented MP4 (an HLS rendition) into a plain MP4 with its index at the front, keeping only the first video
 * stream and nothing else: no re-encoding. Rejects with ffmpeg's error; the caller owns both files.
 */
export async function remux_video(input: string, output: string): Promise<void> {
	try {
		await with_slot(async () => {
			await run('ffmpeg', [
				'-nostdin', '-hide_banner', '-loglevel', 'error', '-y',
				'-i', input,
				'-map', '0:v:0', '-c', 'copy', '-an', '-sn', '-dn', '-map_metadata', '-1',
				'-movflags', '+faststart', '-f', 'mp4', output
			], config.MEDIA_TRANSCODE_TIMEOUT_MS);
		});
	} catch (err) {
		await rm(output, { force: true });
		throw err;
	}
}

export interface VideoInfo {
	codec: string | null;
	width: number | null;
	height: number | null;
	duration_ms: number | null;
}

/** First video stream's codec and size, and the container's duration, via one ffprobe call. */
export async function video_info(input: string): Promise<VideoInfo> {
	const out = await run('ffprobe', [
		'-v', 'error', '-select_streams', 'v:0',
		'-show_entries', 'stream=codec_name,width,height:format=duration',
		'-of', 'json', input
	], config.MEDIA_TRANSCODE_TIMEOUT_MS);
	const parsed = JSON.parse(out) as { streams?: { codec_name?: string; width?: number; height?: number }[]; format?: { duration?: string } };
	const stream = parsed.streams?.[0];
	const duration = parsed.format?.duration === undefined ? NaN : Number(parsed.format.duration);
	return {
		codec: stream?.codec_name?.trim() || null,
		width: stream?.width ?? null,
		height: stream?.height ?? null,
		duration_ms: Number.isFinite(duration) && duration > 0 ? Math.round(duration * 1000) : null
	};
}

/**
 * Turns an uploaded video (MP4, MOV, WebM, GIF…) into what the players loop: a plain H.264 MP4, first video stream
 * only, no audio or metadata, index at the front, no larger than `max_px` on either side. H.264 that already fits is
 * remuxed without re-encoding. Returns the output's size and length; undecodable input is a 422, the caller owns both files.
 */
export async function encode_artwork_video(input: string, output: string, max_px: number): Promise<VideoInfo & { duration_ms: number }> {
	try {
		const info = await with_slot(async () => {
			const probed = await video_info(input).catch((err: unknown) => {
				throw err instanceof ProcessError ? new HttpError(422, 'could not decode video', { detail: err.message }) : err;
			});
			if (probed.codec === null) throw new HttpError(422, 'no video stream found');
			const px = Math.max(16, Math.floor(max_px));
			const fits = probed.width !== null && probed.height !== null && probed.width <= px && probed.height <= px;
			// Even sides: yuv420p H.264 needs them.
			const scale = `scale=w='min(${px},iw)':h='min(${px},ih)':force_original_aspect_ratio=decrease,scale=trunc(iw/2)*2:trunc(ih/2)*2,format=yuv420p`;
			const encode = probed.codec === 'h264' && fits
				? ['-c:v', 'copy']
				: ['-vf', scale, '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '22', '-profile:v', 'high'];
			await run('ffmpeg', [
				'-nostdin', '-hide_banner', '-loglevel', 'error', '-y',
				'-i', input,
				'-map', '0:v:0', ...encode, '-an', '-sn', '-dn', '-map_metadata', '-1',
				'-movflags', '+faststart', '-f', 'mp4', output
			], config.MEDIA_TRANSCODE_TIMEOUT_MS);
			return video_info(output);
		});
		if (info.duration_ms === null) throw new HttpError(422, 'could not read the video\'s length');
		return { ...info, duration_ms: info.duration_ms };
	} catch (err) {
		await rm(output, { force: true });
		if (err instanceof ProcessError) {
			if (err.timed_out) throw new HttpError(503, 'video processing timed out');
			throw new HttpError(422, 'could not decode video', { detail: err.message });
		}
		throw err;
	}
}

export interface AudioTags {
	title: string | null;
	duration_ms: number | null;
}

/** An uploaded file's title tag (format or first stream, any case) and its length. */
export async function audio_tags(input: string): Promise<AudioTags> {
	const out = await run('ffprobe', [
		'-v', 'error', '-show_entries', 'format=duration:format_tags:stream_tags', '-of', 'json', input
	], config.MEDIA_TRANSCODE_TIMEOUT_MS);
	const parsed = JSON.parse(out) as { format?: { duration?: string; tags?: Record<string, string> }; streams?: { tags?: Record<string, string> }[] };
	const tags = new Map<string, string>();
	for (const source of [parsed.streams?.[0]?.tags, parsed.format?.tags]) {
		for (const [k, v] of Object.entries(source ?? {})) if (v.trim()) tags.set(k.toLowerCase(), v.trim());
	}
	const duration = parsed.format?.duration === undefined ? NaN : Number(parsed.format.duration);
	return {
		title: tags.get('title')?.slice(0, 256) ?? null,
		duration_ms: Number.isFinite(duration) && duration > 0 ? Math.round(duration * 1000) : null
	};
}

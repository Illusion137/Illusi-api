import './load_env';
import path from 'node:path';
import { z } from 'zod';

const num = (fallback: number) => z.coerce.number().default(fallback);

const schema = z.object({
	/** Role used for authenticated requests; row-level security applies to it. */
	DATABASE_URL: z.string().min(1),
	/** Table owner (bypasses RLS): migrations, background jobs and pre-authentication requests. Falls back to DATABASE_URL. */
	MIGRATE_DATABASE_URL: z.string().optional(),
	PORT: num(3000),
	NODE_ENV: z.string().default('development'),
	/** Express `trust proxy`. Behind the compose nginx-proxy the peer is a private docker address. */
	TRUST_PROXY: z.string().default('loopback'),
	/** How long a stopping container keeps finishing in-flight requests (must be below compose `stop_grace_period`). */
	SHUTDOWN_GRACE_MS: num(25_000),
	/** Git sha baked into the image, reported by /health. */
	APP_VERSION: z.string().default('dev'),
	/** Run the in-process iTunes/analyzer queues (only in the instance holding the leader lock). */
	BACKGROUND_SERVICES: z.stringbool().default(true),
	/** Sentry project DSN. Unset disables error reporting entirely. */
	SENTRY_DSN: z.string().optional(),
	/** Defaults to NODE_ENV. */
	SENTRY_ENVIRONMENT: z.string().optional(),
	SENTRY_TRACES_SAMPLE_RATE: num(0.1),
	/** Sentry Cron Monitor check-ins from the reconcile worker and scripts/cron.sh. Off: the jobs still run, unmonitored. */
	SENTRY_CRONS: z.stringbool().default(false),

	JWT_ACCESS_SECRET: z.string().min(32),
	ACTION_TOKEN_SECRET: z.string().min(32),
	ACCESS_TOKEN_TTL_S: num(15 * 60),
	REFRESH_TOKEN_TTL_DAYS: num(60),
	ACTION_TOKEN_TTL_S: num(10 * 60),
	/** UPLOAD_MEDIA tokens: a device uploads its files one after another, often slowly, so the token outlives the queue. */
	UPLOAD_ACTION_TOKEN_TTL_S: num(24 * 3600),
	/**
	 * A rotated refresh token presented again while its replacement was never used is a lost refresh response (network
	 * drop, app killed), not theft: it rotates again instead of revoking the login. Only within this many days.
	 */
	REFRESH_LOST_RESPONSE_DAYS: num(7),
	/** Password reset codes: lifetime and wrong guesses allowed per code. */
	PASSWORD_RESET_TTL_MIN: num(15),
	PASSWORD_RESET_MAX_ATTEMPTS: num(5),
	/** Never-verified accounts older than this are deleted, and their email can be registered again. */
	UNVERIFIED_ACCOUNT_TTL_DAYS: num(7),
	/** Whole-request limit (Node's default is 5 minutes, too short for a large upload on a slow connection). */
	REQUEST_TIMEOUT_MS: num(30 * 60_000),

	/** Resend API key. Unset logs the verification link instead of sending it (development and CI). */
	RESEND_API_KEY: z.string().optional(),
	/** Verified Resend sender, e.g. `Illusi <no-reply@mail.sumii.me>`. */
	EMAIL_FROM: z.string().default('Illusi <no-reply@sumii.me>'),
	/** Public base URL of this API, used in the confirmation link. */
	PUBLIC_API_URL: z.string().default('http://localhost:3000'),
	EMAIL_VERIFICATION_TTL_HOURS: num(24),
	/** Browsers may call the API from this domain and its subdomains (https only). */
	CORS_ALLOWED_DOMAIN: z.string().default('sumii.me'),

	ITUNES_COUNTRY: z.string().default('US'),
	ITUNES_LIVE_TO_BACKFILL: z.string().default('3:1'),
	ITUNES_REQUEST_INTERVAL_MS: num(3100),
	ITUNES_ABORT_MS: num(15_000),
	ITUNES_MATCH_THRESHOLD: num(0.9),
	ITUNES_NOT_FOUND_RETRY_DAYS: num(30),
	ITUNES_ERROR_RETRY_MINUTES: num(15),

	ANALYZER_URL: z.string().default('http://127.0.0.1:8765'),
	ANALYZER_TMP_DIR: z.string().default(path.resolve('data/analyzer_tmp')),
	ANALYZER_CONCURRENCY: num(1),
	ANALYZER_JOB_TIMEOUT_MS: num(5 * 60_000),
	/** `/vocals` runs six models (incl. Whisper, MMS_FA and Beat This!) over the whole track on CPU. */
	ANALYZER_VOCALS_TIMEOUT_MS: num(20 * 60_000),
	/** `/alignment` separates the stems first: minutes of CPU per track. */
	ANALYZER_ALIGNMENT_TIMEOUT_MS: num(20 * 60_000),
	MEDIA_DIR: z.string().default(path.resolve('data/media')),
	MEDIA_MAX_BYTES: num(200 * 1024 * 1024),
	/** Second threshold for larger/video uploads: read, audio-extracted and compressed down to <= MEDIA_MAX_BYTES before storage. */
	MEDIA_COMPRESSIBLE_MAX_BYTES: num(512 * 1024 * 1024),
	/** Behind nginx: `GET /media/:id` answers with `X-Accel-Redirect: <prefix><resource_id>` and nginx serves the file. Empty streams it from Node. */
	MEDIA_ACCEL_PREFIX: z.string().regex(/^(\/[a-z_]+\/)?$/u).default(''),
	/**
	 * Public base URL of the media bucket, which scripts/backup-media.sh moves files into. A media or artwork file no
	 * longer under MEDIA_DIR is answered with a redirect to `<url>/<path under MEDIA_DIR>`. Empty: media stays on disk.
	 */
	MEDIA_PUBLIC_URL: z.string().trim().regex(/^(https?:\/\/\S+)?$/u).default('').transform(url => url.replace(/\/+$/u, '')),
	/** The media bucket's S3 API (scheme and host only, e.g. https://eu2.contabostorage.com), used to delete removed files from it. Empty: removed files stay in the bucket. */
	MEDIA_S3_ENDPOINT: z.string().trim().regex(/^(https?:\/\/[^/\s]+\/?)?$/u, 'scheme and host only, without the bucket').default('').transform(url => url.replace(/\/+$/u, '')),
	MEDIA_S3_BUCKET: z.string().default(''),
	MEDIA_S3_ACCESS_KEY: z.string().default(''),
	MEDIA_S3_SECRET_KEY: z.string().default(''),
	MEDIA_S3_REGION: z.string().default('us-east-1'),
	/** Uploads are stored as AAC `.m4a`; non-AAC input is encoded at this bitrate (ffmpeg `-b:a`). */
	MEDIA_AAC_BITRATE: z.string().regex(/^\d+k$/u).default('256k'),
	/** Target AAC bitrate (or lower to fit MEDIA_MAX_BYTES on very long tracks) when compressing uploads above MEDIA_MAX_BYTES. */
	MEDIA_COMPRESSED_AAC_BITRATE: z.string().regex(/^\d+k$/u).default('128k'),
	/** Track uploads per user and hour: a first sync uploads the whole library in one go. */
	MEDIA_UPLOADS_PER_HOUR: num(1000),
	MEDIA_TRANSCODE_CONCURRENCY: num(2),
	MEDIA_TRANSCODE_TIMEOUT_MS: num(10 * 60_000),
	/** scripts/backup.sh's dumps and run results, shown on the admin dashboard (read only). */
	BACKUP_DIR: z.string().default(path.resolve('data/backups')),
	/** The backup bucket (same settings as scripts/backup.sh), listed on the admin dashboard. Empty endpoint: not listed. */
	BACKUP_S3_ENDPOINT: z.string().trim().regex(/^(https?:\/\/[^/\s]+\/?)?$/u, 'scheme and host only, without the bucket').default('').transform(url => url.replace(/\/+$/u, '')),
	BACKUP_S3_BUCKET: z.string().default(''),
	BACKUP_S3_ACCESS_KEY: z.string().default(''),
	BACKUP_S3_SECRET_KEY: z.string().default(''),
	BACKUP_S3_REGION: z.string().default('us-east-1'),
	BACKUP_S3_DB_PREFIX: z.string().default('db'),
	/**
	 * Animated album covers from Apple Music (services/animated_artwork). Every request to Apple (token, lookups, video)
	 * waits at least this long after the previous one; never below one per second. A batch of 0 turns the job off.
	 */
	ANIMATED_ARTWORK_REQUEST_INTERVAL_MS: z.coerce.number().int().min(1000).default(1500),
	ANIMATED_ARTWORK_BATCH: num(50),
	/** Pause between passes once nothing is due. */
	ANIMATED_ARTWORK_IDLE_MIN: num(60),
	/** Longest side of the rendition kept (the largest H.264 one at or under this). */
	ANIMATED_ARTWORK_MAX_PX: num(1080),
	/** Largest animated artwork upload accepted from the dashboard (encoded down to ANIMATED_ARTWORK_MAX_PX). */
	ANIMATED_ARTWORK_UPLOAD_MAX_BYTES: num(200 * 1024 * 1024),
	/** Recheck an album with a cover after this many days, one without after ANIMATED_ARTWORK_RECHECK_NONE_DAYS. */
	ANIMATED_ARTWORK_RECHECK_FOUND_DAYS: num(90),
	ANIMATED_ARTWORK_RECHECK_NONE_DAYS: num(30),
	/** Below this much free disk space an error goes to Sentry (time to upgrade storage). */
	DISK_WARN_FREE_GB: num(10),
	/** Below this much free disk space every file upload is refused with 507; database writes continue. */
	DISK_MIN_FREE_GB: num(5),

	/** Playlist artwork uploads: largest accepted file, and the longest side it is scaled down to (stored as JPEG). */
	ARTWORK_MAX_BYTES: num(10 * 1024 * 1024),
	ARTWORK_MAX_PX: num(1024),
	AVATAR_MAX_PX: num(512),

	/** Data exports are kept this long after they're ready, and a user can request one per cooldown. */
	EXPORT_TTL_DAYS: num(7),
	EXPORT_COOLDOWN_HOURS: num(24),

	/** Log files: `LOG_DIR/<LOG_SERVICE>-<day>.log`, kept LOG_RETENTION_DAYS. Empty LOG_DIR logs to the console only. Read by core/log.ts. */
	LOG_DIR: z.string().default(''),
	LOG_SERVICE: z.string().default('app'),
	LOG_RETENTION_DAYS: num(7),

	LYRICS_RECHECK_AFTER_DAYS: num(14),
	LYRICS_ERROR_RETRY_MINUTES: num(10),
	LYRICS_SERVICE_TIMEOUT_MS: num(8_000),
	LYRICS_DEADLINE_MS: num(12_000),
	/** LRCLib app credentials, sent as `Lrclib-App-Id` / `Lrclib-Api-Key`. Unset queries LRCLib anonymously. */
	LRCLIB_APP_ID: z.string().optional(),
	LRCLIB_API_KEY: z.string().optional(),
	/** Test seam: `not_found` makes every server-side lyrics service answer NOT_FOUND without a network call. */
	LYRICS_SERVERS_STUB: z.enum(['off', 'not_found']).default('off'),
	/**
	 * The server's own Genius lookup (lyrics/genius_server.ts), only on demand: a user opening a track's lyrics once every
	 * server service came up empty, or an admin from the dashboard; never in background or bulk lookups. `auto` turns it
	 * on when it has a transport (GENIUS_CURL_BIN, GENIUS_BROWSER_URL); then Genius is the server's and clients no longer
	 * get CHECK_GENIUS. `off`, or no transport, leaves Genius to the clients as before.
	 */
	GENIUS_SERVER: z.enum(['auto', 'off']).default('auto'),
	/** curl-impersonate (lexiforest), the primary transport; the Docker image sets it to /usr/local/bin/curl-impersonate. */
	GENIUS_CURL_BIN: z.string().trim().default(''),
	/** Its `--impersonate` target; must be one the installed release knows. */
	GENIUS_CURL_TARGET: z.string().trim().min(1).default('chrome154'),
	/** One curl request, connecting included. */
	GENIUS_CURL_TIMEOUT_MS: num(20_000),
	/**
	 * curl `--proxy` for Genius, e.g. socks5h://user:pass@<pi tailnet ip>:1080: Cloudflare challenges the VPS's datacenter
	 * IPs whatever the client, so production goes out through the staging Pi's home connection. Empty connects directly.
	 */
	GENIUS_PROXY: z.string().trim().default(''),
	/**
	 * The browser sidecar (browser/), optional: the transport when there's no curl, otherwise the fallback for a request
	 * curl-impersonate got challenged on or couldn't make.
	 */
	GENIUS_BROWSER_URL: z.string().trim().default(''),
	/** One sidecar request, a browser launch and a challenge included. */
	GENIUS_BROWSER_TIMEOUT_MS: num(60_000),
	/** Requests to genius.com: one at a time, at least this far apart, at most this many per hour (a lookup is two). */
	GENIUS_MIN_INTERVAL_MS: num(5_000),
	GENIUS_MAX_PER_HOUR: num(60),
	/** After a challenge nothing got past, a 429 or an error (curl's or the sidecar's): no requests for this long (doubling, up to 6 h). */
	GENIUS_FAILURE_COOLDOWN_MIN: num(15),
	/** A track whose server lookup failed or was skipped isn't tried by the server again for this long. */
	GENIUS_TRACK_RETRY_MIN: num(360),
	/** How long a lyrics request waits for the server's Genius lookup; it finishes and stores in the background after. */
	GENIUS_DEADLINE_MS: num(20_000),

	SC_TRANSCODING_STALE_AFTER_HOURS: num(24),

	NEW_RELEASES_WINDOW_DAYS: num(7),
	/** A library artist is checked again on a client service once its last check is this old. */
	NEW_RELEASES_RECHECK_HOURS: num(12),
	/** A handed-out check isn't handed out again for this long, unless it gets fulfilled. */
	NEW_RELEASES_REQUEST_COOLDOWN_MIN: num(30),
	NEW_RELEASES_MAX_ACTIONS: num(25),
	/** How often the server checks due library artists on Apple Music itself, and how many per pass (0 turns it off). */
	NEW_RELEASES_SERVER_INTERVAL_MIN: num(10),
	NEW_RELEASES_SERVER_BATCH: num(25),

	/** A handed-out RESEARCH_TRACK isn't handed out again for this long, unless it gets fulfilled. */
	BACKPACK_RESEARCH_COOLDOWN_MIN: num(60),
	/** A service answered NOT_FOUND is asked again after this long. */
	BACKPACK_RESEARCH_RETRY_DAYS: num(30),

	/** Users whose measured durations agree (within 3 s) needed to replace a stored duration they all disagree with. */
	DURATION_CONSENSUS_REPORTS: num(3),
	/** Reports from accounts younger than this are stored but don't count toward consensus (one vote per signup network either way). */
	TRUSTED_ACCOUNT_MIN_AGE_DAYS: num(7),

	/** A user's inheritance-only tracks are recomputed at most this often (sooner when their playlists change). */
	INHERITED_SCOPE_TTL_MIN: num(10),
	/** Push replays are kept this long; a push retried later is applied again (last-write-wins makes that harmless). */
	SYNC_PUSH_RETENTION_DAYS: num(30),

	RECONCILE_INCREMENTAL_INTERVAL_MIN: num(15),
	RECONCILE_DRY_RUN: z.stringbool().default(false),
	/** Local hour (0-23) the worker starts the nightly full pass. */
	RECONCILE_FULL_HOUR: num(3),
	/** Pairs at or above this confidence (without hard evidence) become admin review items; below are dismissed. */
	RECONCILE_REVIEW_MIN_CONFIDENCE: num(0.5),
	RECONCILE_MAX_GROUP_SIZE: num(50),
	/** Recordings further apart than this are different recordings (the same as the duration tolerance: past it, two files aren't the same audio). */
	RECONCILE_SPLIT_DURATION_GAP_MS: num(3_000),
	/** Cosine distances between feature vectors counted as "same audio" / "different audio". */
	RECONCILE_AUDIO_MATCH_DISTANCE: num(0.02),
	RECONCILE_AUDIO_CONTRADICTION_DISTANCE: num(0.25)
});

export type Config = z.infer<typeof schema>;

export const config: Config = schema.refine(c => c.NODE_ENV !== 'production' || c.LYRICS_SERVERS_STUB === 'off', {
	message: 'LYRICS_SERVERS_STUB is a test seam and must be off in production',
	path: ['LYRICS_SERVERS_STUB']
}).parse(process.env);

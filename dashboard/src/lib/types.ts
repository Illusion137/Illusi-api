/** Response shapes of the API's admin routes the dashboard reads. */

export interface SystemStatus {
	time: string;
	process: {
		host: string; pid: number; version: string; node: string; environment: string; uptime_s: number; draining: boolean;
		memory_mb: { rss: number; heap_used: number }; background_services: boolean;
	};
	database: {
		ok: boolean; latency_ms: number; error?: string; size_gb: number;
		pool: { total: number; idle: number; waiting: number };
		connections: { application_name: string; client_addr: string | null; connections: number; active: number; since: string }[];
	};
	leaders: { role: string; held: boolean; client_addr: string | null; since: string | null }[];
	analyzer: { ok: boolean; latency_ms: number; url: string };
	disk: {
		ok: boolean; path: string; error?: string; free_gb?: number; total_gb?: number; warn_below_gb?: number;
		uploads_refused?: boolean; uploads_refused_below_gb?: number;
	};
	backups: BackupSummary;
	queues: {
		review: Record<string, number>;
		service_id_conflicts: Partial<Record<'open' | 'deferred', number>>;
		backpacked_tracks: number;
		exports: Partial<Record<'PENDING' | 'RUNNING' | 'FAILED', number>>;
		users: { total: number; unverified: number };
		animated_artwork: Partial<Record<'found' | 'none' | 'failed', number>>;
	};
	logs: { service: string; last_write: string; size: number }[];
}

export interface BackupFile { name: string; size: number; taken_at: string; scheduled: boolean; encrypted: boolean }
export interface RunStatus { finished_at: string; ok: boolean; exit_code: number; message: string }
export interface BackupSummary { ok: boolean; newest: BackupFile | null; last_run: RunStatus | null; stale_after_hours: number; error?: string }

export interface LiveEvent { name: string; payload: Record<string, unknown>; at: string }

export interface BackupsOverview extends BackupSummary {
	dir: string;
	local: BackupFile[];
	restore_test: RunStatus | null;
	bucket: { configured: boolean; bucket: string | null; files: BackupFile[] | null; error: string | null };
}

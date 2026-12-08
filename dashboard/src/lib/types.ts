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

export interface EntityContext {
	entity_id: string;
	redirected_to: string | null;
	kind: 'track' | 'album' | 'artist' | null;
	entity: ({ id: string; title?: string; name?: string } & Record<string, unknown>) | null;
	service_ids: Record<string, unknown> | null;
	links: Record<string, unknown>;
}

export interface Proposal {
	value?: unknown;
	plan?: { kind: string; steps: PlanStep[] };
	evidence?: unknown;
	occurrences?: number;
	source_user_ids?: string[];
}

export interface PlanStep {
	type: 'merge' | 'move' | 'split';
	from?: string; to?: string; survivor?: string; loser?: string;
	values?: Record<string, unknown>;
	reasons?: string[];
	auto?: boolean;
	new_entity?: { kind: string; title?: string; duration_ms?: number };
}

export interface ServiceIdConflict {
	id: number; column: string; existing_value: string | null; incoming_value: string;
	illusi_id: string; other_illusi_id: string | null; source: string; status: string;
}

export interface ReviewItem {
	id: number;
	kind: string;
	entity_table: string;
	entity_id: string;
	field: string | null;
	current_value: unknown;
	proposed_values: Proposal[] | null;
	source_user_ids: string[];
	occurrences: number;
	details: Record<string, unknown> | null;
	status: 'OPEN' | 'APPLIED' | 'DISMISSED';
	resolved_by: string | null;
	resolved_at: string | null;
	created_at: string;
	modified_at: string;
	context: EntityContext | null;
	group?: EntityContext[];
	conflicts?: ServiceIdConflict[];
}

export interface Paged<T> { items: T[]; total: number; page: number; limit: number; has_more: boolean }

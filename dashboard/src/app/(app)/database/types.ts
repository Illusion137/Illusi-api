export interface TableStat {
	name: string; rows_estimate: number; total_bytes: string; table_bytes: string; index_bytes: string; toast_bytes: string;
	live: number | null; dead: number | null; seq_scan: number | null; idx_scan: number | null; modified_since_analyze: number | null;
	last_vacuum: string | null; last_analyze: string | null; unlogged: boolean; rls: boolean;
}

export interface Overview {
	size: number; max_connections: number; cache_hit: number | null; xid_age: number; version: string; started_at: string; stats_reset: string | null;
	connections: { state: string; n: number }[];
	tables: TableStat[];
	unused_indexes: { table: string; index: string; bytes: string; scans: number }[];
	migrations: { applied: number; latest: { name: string | null; applied_at: string | null } | null; recent: { name: string | null; applied_at: string | null }[]; shipped: number; pending: string[] };
	statements_available: boolean;
}

export interface Statement { id: string; query: string; calls: number; total_ms: number; mean_ms: number; max_ms: number; rows: number; hit_pct: number | null }

export interface Session {
	pid: number; application_name: string; client_addr: string | null; state: string | null; wait_event_type: string | null; wait_event: string | null;
	backend_type: string; query_s: number | null; xact_s: number | null; query: string; blocked_by: number[]; waiting_for: string | null;
}

export interface JobSetting { key: string; label: string; default: number; min: number; max: number; value: number | null }
export interface JobRow {
	name: string; label: string; state: 'working' | 'waiting' | 'paused' | 'stopped' | 'error' | 'gone' | 'never';
	current: string | null; queue: number | null; processed: number; failed: number; rate_per_min: number; eta_min: number | null;
	last_error: string | null; last_error_at: string | null; next_run_at: string | null; next_run_in_s: number | null; started_at: string | null;
	host: string | null; heartbeat_at: string | null; heartbeat_age_s: number | null; changed_at: string | null; paused: boolean;
	settings: JobSetting[]; runnable: boolean; failures_24h: number;
}
export interface FailureGroup {
	job: string; error_key: string; n: number; items: number; first_at: string; last_at: string;
	sample_error: string; sample_items: string[] | null; retryable: boolean;
}

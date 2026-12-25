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

export interface TrackSummary {
	id: string; title: string; duration_ms: number | null; album: string | null; artists: string[];
	backpacked: boolean; backpacked_at: string | null; imported: boolean; media_count: number;
	service_ids: Record<string, string | number>;
}

export interface AuditEntry {
	id: number; action: string; actor: string; actor_user_id: string | null; actor_username: string | null;
	entity_table: string | null; entity_id: string | null; details: Record<string, unknown> | null; created_at: string;
	undoable?: boolean; undone_by?: number | null;
}

export interface TrackDetail {
	track: TrackSummary & { album_id: string | null; created_at: string; modified_at: string };
	redirected_from: string | null;
	credits: {
		artists: { id: string; name: string }[];
		albums: { id: string; name: string; artist: string | null; album_type: string | null; track_number: number | null; primary: boolean }[];
	} | null;
	service_ids: Record<string, string | number | null> | null;
	youtube_uploads: { youtube_id: string; unavailable_at: string | null; created_at: string }[];
	media: { id: string; resource_id: string; quality: string | null; uploaded_by: string | null; uploader: string | null; created_at: string }[];
	reports: { user_id: string; username: string | null; service: string; reason: string | null; modified_at: string }[];
	research: { service: string; status: string; found_value: string | null; checked_at: string | null }[];
	audit: AuditEntry[];
}

export interface Thumbnail { url: string; width: number | null; height: number | null }
export interface AnimatedArtwork {
	square: { file_id: string; width: number | null; height: number | null } | null;
	tall: { file_id: string; width: number | null; height: number | null } | null;
	bg_color: string | null;
}
/** A track's own animated artwork, uploaded from the track page; shown instead of the album's cover. */
export interface TrackAnimatedArtwork { file_id: string; width: number | null; height: number | null; duration_ms: number }
export interface ArtistRef { id: string; name: string }

export interface CatalogTrack {
	id: string; title: string; duration_ms: number | null; explicit: boolean | null; backpacked: boolean;
	artists: ArtistRef[]; track_number: number | null; service_ids: Record<string, string | number | null>;
	thumbnails: Thumbnail[]; has_media: boolean; has_lyrics: boolean; resource_id: string | null;
	/** A user's uploaded artwork (imported tracks), a file under the API's `artwork/`. */
	artwork_id: string | null; animated_artwork: TrackAnimatedArtwork | null;
	sample_data: { mood: string; tempo: number; key: string } | null;
	plays?: number; listeners?: number; lyrics?: number;
}

export interface CatalogAlbum {
	id: string; name: string; album_type: string | null; release_date: string | null; track_count: number | null; explicit: boolean | null;
	artist: ArtistRef | null; artists: ArtistRef[]; service_ids: Record<string, string | number | null>;
	thumbnails: Thumbnail[]; animated_artwork: AnimatedArtwork | null; created_at: string; modified_at: string;
	itunes: Record<string, unknown> | null;
}

export interface AnimatedLookup {
	applemusic_id: string; status: 'found' | 'none' | 'failed';
	square_id: string | null; tall_id: string | null; square_source: string | null; tall_source: string | null;
	bg_color: string | null; attempts: number; error: string | null; checked_at: string | null; next_check_at: string | null;
}

export type StorageKind = 'audio' | 'artwork' | 'avatars' | 'animated';

export interface KindSummary {
	kind: StorageKind; label: string; fix: string;
	local: { files: number; bytes: number }; remote: { files: number; bytes: number };
	both: number; referenced: number; orphan_files: number; orphan_bytes: number; missing: number; can_tell_missing: boolean;
}

export interface StorageSummary {
	scanned_at: string; scan_age_s: number;
	disk: { total: number; free: number } | null;
	folders: { name: string; path: string; files: number; bytes: number }[];
	database_bytes: number;
	kinds: KindSummary[];
	growth: ({ day: string } & Record<StorageKind, number>)[];
	remote: { configured: boolean; error: string | null; other: { files: number; bytes: number } };
}

export interface Orphans {
	kind: StorageKind; scanned_at: string; can_tell_missing: boolean; remote_error: string | null; fix: string;
	files: { total: number; bytes: number; items: { file: string; where: ('local' | 'remote')[]; size: number; modified_at: number }[] };
	missing: { total: number; items: { file: string; created_at: number }[] };
}

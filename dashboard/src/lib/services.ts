export type EntityKind = 'track' | 'album' | 'artist';

export const ENTITY_TABLES: Record<string, EntityKind> = { tracks_table: 'track', albums_table: 'album', artists_table: 'artist' };

/** Where each service shows an id, by the kind of entity it belongs to. */
const SERVICE_URLS: Record<string, (v: string, kind: EntityKind | null) => string | null> = {
	youtube_id: (v, kind) => kind === 'artist' ? `https://www.youtube.com/channel/${v}` : kind === 'album' ? `https://music.youtube.com/playlist?list=${v}` : `https://www.youtube.com/watch?v=${v}`,
	spotify_id: (v, kind) => kind ? `https://open.spotify.com/${kind}/${v}` : null,
	applemusic_id: (v, kind) => kind ? `https://music.apple.com/us/${kind === 'track' ? 'song' : kind}/${v}` : null,
	soundcloud_permalink: v => `https://soundcloud.com/${v}`,
	deezer_id: (v, kind) => kind ? `https://www.deezer.com/${kind}/${v}` : null,
	tidal_id: (v, kind) => kind ? `https://tidal.com/browse/${kind}/${v}` : null,
	genius_id: (v, kind) => kind === 'track' ? `https://genius.com/songs/${v}` : kind === 'artist' ? `https://genius.com/artists/${v}` : null
};

export function service_url(column: string, value: string, kind: EntityKind | null): string | null {
	return SERVICE_URLS[column]?.(encodeURIComponent(value).replace(/%2F/gu, '/'), kind) ?? null;
}

export const SERVICE_ID_META = new Set(['illusi_id', 'created_at', 'modified_at']);

export function entity_href(kind: EntityKind | null | undefined, id: string): string | null {
	return kind ? `/${kind}s/${id}` : null;
}

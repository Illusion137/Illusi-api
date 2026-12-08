import { eq, inArray, or, sql } from 'drizzle-orm';
import { z } from 'zod';
import { db } from '../../db';
import { albums_table, artists_table, playlists_table, service_ids_table, tracks_table, users_table } from '../../db/schema';
import { resolve_redirects } from '../../core/redirects';
import { search_albums, search_artists } from './credits';
import { search_tracks } from './catalog';

export const resolve_query_schema = z.object({ q: z.string().trim().min(1).max(2048) });

type ServiceColumn = 'youtube_id' | 'spotify_id' | 'soundcloud_permalink' | 'applemusic_id' | 'deezer_id' | 'tidal_id' | 'genius_id' | 'isrc';
type Kind = 'track' | 'album' | 'artist';

/** What a pasted string points at, before looking anything up. */
export type Parsed
	= | { type: 'service'; column: ServiceColumn; value: string; kind: Kind | null }
		| { type: 'uuid'; id: string }
		| { type: 'request'; id: string }
		| { type: 'text'; text: string };

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;
const ISRC_RE = /^[A-Z]{2}-?[A-Z0-9]{3}-?\d{2}-?\d{5}$/iu;
const REQUEST_RE = /^[0-9a-f]{32}$/iu;
const SPOTIFY_KINDS: Record<string, Kind> = { track: 'track', album: 'album', artist: 'artist' };
const APPLE_KINDS: Record<string, Kind> = { song: 'track', album: 'album', artist: 'artist' };

/** Recognizes service URLs (Spotify, Apple Music, YouTube, SoundCloud, Genius, Deezer, Tidal), ISRCs, uuids and request ids. */
export function parse_input(raw: string): Parsed {
	const s = raw.trim();
	if (UUID_RE.test(s)) return { type: 'uuid', id: s.toLowerCase() };
	if (REQUEST_RE.test(s)) return { type: 'request', id: s.toLowerCase() };
	if (ISRC_RE.test(s) && /\d{5}$/u.test(s)) return { type: 'service', column: 'isrc', value: s.replaceAll('-', '').toUpperCase(), kind: 'track' };
	let url: URL;
	try {
		url = new URL(/^[a-z]+:\/\//iu.test(s) ? s : `https://${s}`);
	} catch {
		return { type: 'text', text: s };
	}
	if (!url.hostname.includes('.')) return { type: 'text', text: s };
	const host = url.hostname.replace(/^(www|m|open|music|on)\./u, '');
	const parts = url.pathname.split('/').filter(Boolean);
	if (host === 'spotify.com') {
		const i = parts.findIndex(p => p in SPOTIFY_KINDS);
		if (i >= 0 && parts[i + 1]) return { type: 'service', column: 'spotify_id', value: parts[i + 1], kind: SPOTIFY_KINDS[parts[i]] };
	}
	if (host === 'apple.com') {
		const song = url.searchParams.get('i');
		if (song) return { type: 'service', column: 'applemusic_id', value: song, kind: 'track' };
		const i = parts.findIndex(p => p in APPLE_KINDS);
		const id = parts.slice(i + 1).reverse().find(p => /^\d+$/u.test(p));
		if (i >= 0 && id) return { type: 'service', column: 'applemusic_id', value: id, kind: APPLE_KINDS[parts[i]] };
	}
	if (host === 'youtube.com' || host === 'youtu.be') {
		const v = host === 'youtu.be' ? parts[0] : url.searchParams.get('v') ?? (parts[0] === 'shorts' ? parts[1] : null);
		if (v) return { type: 'service', column: 'youtube_id', value: v, kind: 'track' };
		const list = url.searchParams.get('list');
		if (list) return { type: 'service', column: 'youtube_id', value: list, kind: 'album' };
		if (parts[0] === 'channel' && parts[1]) return { type: 'service', column: 'youtube_id', value: parts[1], kind: 'artist' };
	}
	if (host === 'soundcloud.com' && parts.length >= 2) return { type: 'service', column: 'soundcloud_permalink', value: `${parts[0]}/${parts[1]}`.toLowerCase(), kind: 'track' };
	if (host === 'genius.com' && parts[1] && /^\d+$/u.test(parts[1])) {
		if (parts[0] === 'songs') return { type: 'service', column: 'genius_id', value: parts[1], kind: 'track' };
		if (parts[0] === 'artists') return { type: 'service', column: 'genius_id', value: parts[1], kind: 'artist' };
	}
	if (host === 'deezer.com') {
		const i = parts.findIndex(p => p in SPOTIFY_KINDS);
		if (i >= 0 && parts[i + 1]) return { type: 'service', column: 'deezer_id', value: parts[i + 1], kind: SPOTIFY_KINDS[parts[i]] };
	}
	if (host === 'tidal.com') {
		const i = parts.findIndex(p => p in SPOTIFY_KINDS);
		if (i >= 0 && parts[i + 1]) return { type: 'service', column: 'tidal_id', value: parts[i + 1], kind: SPOTIFY_KINDS[parts[i]] };
	}
	return { type: 'text', text: s };
}

export interface Match { kind: Kind | 'user' | 'playlist' | 'request'; id: string; label: string; detail: string | null }

/** The entities of these ids, labelled; a merged-away id resolves to the entity it redirects to. */
async function entities(ids: readonly string[], reason: string | null): Promise<Match[]> {
	if (ids.length === 0) return [];
	const current = [...new Set((await resolve_redirects(db, ids)).values())];
	const [tracks, albums, artists] = await Promise.all([
		db.select({ id: tracks_table.id, label: tracks_table.title }).from(tracks_table).where(inArray(tracks_table.id, current)),
		db.select({ id: albums_table.id, label: albums_table.name }).from(albums_table).where(inArray(albums_table.id, current)),
		db.select({ id: artists_table.id, label: artists_table.name }).from(artists_table).where(inArray(artists_table.id, current))
	]);
	return [
		...tracks.map(r => ({ kind: 'track' as const, ...r, detail: reason })),
		...albums.map(r => ({ kind: 'album' as const, ...r, detail: reason })),
		...artists.map(r => ({ kind: 'artist' as const, ...r, detail: reason }))
	];
}

/** Everything `q` could mean: the entity behind a pasted link or id, or name matches across tracks, albums, artists and users. */
export async function resolve(q: string): Promise<{ parsed: Parsed; matches: Match[] }> {
	const parsed = parse_input(q);
	if (parsed.type === 'request') return { parsed, matches: [{ kind: 'request', id: parsed.id, label: `Request ${parsed.id.slice(0, 8)}`, detail: 'logs for this request' }] };
	if (parsed.type === 'service') {
		const column = service_ids_table[parsed.column];
		const rows = await db.select({ id: service_ids_table.illusi_id }).from(service_ids_table).where(eq(column, parsed.value)).limit(20);
		return { parsed, matches: await entities(rows.map(r => r.id), `${parsed.column.replace(/_id$|_permalink$/u, '')} ${parsed.value}`) };
	}
	if (parsed.type === 'uuid') {
		const [found, users, playlists] = await Promise.all([
			entities([parsed.id], null),
			db.select({ id: users_table.id, label: users_table.username, detail: users_table.email }).from(users_table).where(eq(users_table.id, parsed.id)),
			db.select({ id: playlists_table.id, label: playlists_table.title, detail: users_table.username }).from(playlists_table)
				.leftJoin(users_table, eq(users_table.id, playlists_table.user_id)).where(eq(playlists_table.id, parsed.id))
		]);
		return { parsed, matches: [...found, ...users.map(u => ({ kind: 'user' as const, ...u })), ...playlists.map(p => ({ kind: 'playlist' as const, ...p }))] };
	}
	const like = `%${parsed.text.replace(/[\\%_]/gu, m => `\\${m}`)}%`;
	const [tracks, albums, artists, users] = await Promise.all([
		search_tracks({ q: parsed.text, limit: 6 }),
		search_albums({ q: parsed.text, limit: 4 }),
		search_artists({ q: parsed.text, limit: 4 }),
		db.select({ id: users_table.id, label: users_table.username, detail: users_table.email }).from(users_table)
			.where(or(sql`${users_table.username} ilike ${like}`, sql`${users_table.email} ilike ${like}`)).limit(4)
	]);
	return {
		parsed,
		matches: [
			...tracks.items.map(t => ({ kind: 'track' as const, id: t.id, label: t.title, detail: [t.artists.join(', '), t.album].filter(Boolean).join(' · ') || null })),
			...albums.items.map(a => ({ kind: 'album' as const, id: a.id, label: a.name, detail: a.artist })),
			...artists.items.map(a => ({ kind: 'artist' as const, id: a.id, label: a.name, detail: `${a.tracks} tracks` })),
			...users.map(u => ({ kind: 'user' as const, ...u }))
		]
	};
}

import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';
import { api, contribute, create_user, make_admin, mock_album, query, unique, uuid } from './helpers';
import type { TestUser } from './helpers';
import { png } from './images';

let admin: TestUser;
const tmp = mkdtempSync(path.join(tmpdir(), 'custom-album-'));

/** A `seconds`-long tone as `ext`, tagged with `title` when given. */
function audio(seconds: number, ext: 'mp3' | 'flac' | 'wav', title?: string): Buffer {
	const out = path.join(tmp, `${seconds}-${title ?? 'untagged'}.${ext}`);
	execFileSync('ffmpeg', ['-loglevel', 'error', '-y', '-f', 'lavfi', '-i', `sine=frequency=440:duration=${seconds}`, ...(title ? ['-metadata', `title=${title}`] : []), out]);
	return readFileSync(out);
}

function upload_track(album_id: string, file: Buffer, name: string, fields: Record<string, string> = {}) {
	const form = new FormData();
	for (const [k, v] of Object.entries({ filename: name, ...fields })) form.append(k, v);
	form.append('file', new Blob([new Uint8Array(file)]), name);
	return api('POST', `/admin/albums/${album_id}/tracks`, { token: admin.access_token, raw: form });
}

function upload_cover(album_id: string, file: Buffer) {
	const form = new FormData();
	form.append('file', new Blob([new Uint8Array(file)], { type: 'image/png' }), 'cover.png');
	return api('PUT', `/admin/albums/${album_id}/artwork`, { token: admin.access_token, raw: form });
}

beforeAll(async () => {
	admin = await make_admin(await create_user('custom-album-admin'));
});

describe('custom albums', () => {
	it('makes an album for an artist that clients see on the artist page, with its tracks and uploaded cover', async () => {
		const user = await create_user('custom-album-user');
		const created = await contribute(user, mock_album({ artist: unique('Custom Artist'), album: unique('Original Album'), n: 3 }));
		const { ar, al, t0, t1, t2 } = created.body.refs as Record<string, string>;
		const guest = (await contribute(user, mock_album({ artist: unique('Guest Artist'), album: unique('Guest Album'), n: 1 }))).body.refs.ar as string;

		const choices = await api('GET', `/admin/artists/${ar}/track_choices`, { token: admin.access_token });
		expect(choices.body.items.map((t: { id: string }) => t.id).sort()).toEqual([t0, t1, t2].sort());

		expect((await api('POST', '/admin/albums', { token: user.access_token, body: { name: 'x', album_type: 'ALBUM', artists: [{ id: ar }] } })).status).toBe(403);
		expect((await api('POST', '/admin/albums', { token: admin.access_token, body: { name: 'x', album_type: 'ALBUM', artists: [{ id: uuid() }] } })).status).toBe(404);

		const name = unique('Deluxe Cut');
		const made = await api('POST', '/admin/albums', {
			token: admin.access_token,
			body: { name, album_type: 'ALBUM', artists: [{ id: ar }, { id: guest }], release_date: '2026-03-14', track_ids: [t2, t0] }
		});
		expect(made.status).toBe(201);
		const album_id: string = made.body.album_id;

		// What Illusive's get_artist asks for: albums of type ALBUM, then everything else
		const albums = await api('GET', `/artists/${ar}/albums?album_type=ALBUM&limit=50`, { token: user.access_token });
		expect(albums.body.items.map((a: { id: string }) => a.id)).toEqual(expect.arrayContaining([album_id, al]));
		const mine = albums.body.items.find((a: { id: string }) => a.id === album_id);
		expect(mine).toMatchObject({ name, album_type: 'ALBUM', artist: { id: ar }, track_count: 2 });
		expect(mine.release_date).toMatch(/^2026-03-14/u);
		expect((await api('GET', `/artists/${guest}/albums?limit=100`, { token: user.access_token })).body.items.map((a: { id: string }) => a.id)).toContain(album_id);

		// The tracks keep their album; the new one lists them in order
		const detail = await api('GET', `/albums/${album_id}`, { token: user.access_token });
		expect(detail.body.tracks.map((t: { id: string }) => t.id)).toEqual([t2, t0]);
		expect((await query<{ album_id: string }>('select album_id from tracks_table where id = $1', [t0]))[0].album_id).toBe(al);

		const page = await api('GET', `/admin/albums/${album_id}`, { token: admin.access_token });
		expect(page.body.custom).toMatchObject({ artwork_id: null, created_by: admin.id });

		const cover = await upload_cover(album_id, png(1400));
		expect(cover.status).toBe(200);
		expect(cover.body).toMatchObject({ album_id, width: 1024, height: 1024 });
		const art = await api('GET', `/albums/${album_id}`, { token: user.access_token });
		expect(art.body.album.thumbnails).toEqual([{ url: cover.body.url, width: 1024, height: 1024 }]);
		const served = await api('GET', `/album_artwork/${cover.body.artwork_id}`);
		expect(served.status).toBe(200);
		expect(served.headers.get('content-type')).toBe('image/jpeg');

		const again = await upload_cover(album_id, png(64, [10, 200, 10]));
		expect((await api('GET', `/albums/${album_id}`, { token: user.access_token })).body.album.thumbnails).toEqual([{ url: again.body.url, width: 64, height: 64 }]);
		expect((await api('GET', `/album_artwork/${cover.body.artwork_id}`)).status).toBe(404);

		expect((await upload_cover(al, png(64))).status).toBe(409);
	});

	it('makes the album every listed track\'s main one when asked, and an empty album is fine', async () => {
		const user = await create_user('custom-album-primary');
		const { ar, t0 } = (await contribute(user, mock_album({ artist: unique('Primary Artist'), album: unique('First Album'), n: 1 }))).body.refs as Record<string, string>;
		const made = await api('POST', '/admin/albums', { token: admin.access_token, body: { name: unique('Single'), album_type: 'SINGLE', artists: [{ id: ar }], track_ids: [t0], set_primary: true } });
		expect((await query<{ album_id: string }>('select album_id from tracks_table where id = $1', [t0]))[0].album_id).toBe(made.body.album_id);
		const singles = await api('GET', `/artists/${ar}/albums?limit=100`, { token: user.access_token });
		expect(singles.body.items.find((a: { id: string }) => a.id === made.body.album_id)).toMatchObject({ album_type: 'SINGLE' });

		const empty = await api('POST', '/admin/albums', { token: admin.access_token, body: { name: unique('Empty'), album_type: 'EP', artists: [{ id: ar }] } });
		expect(empty.status).toBe(201);
		expect((await api('GET', `/albums/${empty.body.album_id}`, { token: user.access_token })).body).toMatchObject({ album: { track_count: null }, tracks: [] });
	});

	it('uploads audio as tracks, edits the tracklist, lists and deletes albums made here', async () => {
		const user = await create_user('custom-album-upload');
		const made = await api('POST', '/admin/albums', { token: admin.access_token, body: { name: unique('Uploaded'), album_type: 'EP', artists: [{ name: unique('Brand New Artist') }] } });
		expect(made.status).toBe(201);
		const album_id: string = made.body.album_id;

		const first = await upload_track(album_id, audio(3, 'flac', 'Tagged Title'), 'whatever.flac');
		expect(first.status).toBe(201);
		expect(first.body).toMatchObject({ title: 'Tagged Title', track_number: 1, resource_id: expect.stringMatching(/\.m4a$/u) });
		expect(first.body.duration_ms).toBeGreaterThan(2_500);
		const second = await upload_track(album_id, audio(2, 'wav'), '02 - From The Name.wav', { explicit: 'true' });
		expect(second.body).toMatchObject({ title: 'From The Name', track_number: 2 });
		const third = await upload_track(album_id, audio(2, 'mp3'), 'x.mp3', { title: 'Given Title' });
		expect(third.body.title).toBe('Given Title');
		expect((await upload_track(album_id, Buffer.from('not audio'), 'x.txt')).status).toBe(415);

		const detail = await api('GET', `/albums/${album_id}`, { token: user.access_token });
		expect(detail.body.album.track_count).toBe(3);
		expect(detail.body.tracks.map((t: { title: string }) => t.title)).toEqual(['Tagged Title', 'From The Name', 'Given Title']);
		const artist_id = detail.body.album.artist.id as string;
		expect(detail.body.tracks.every((t: { has_media: boolean; artists: { id: string }[] }) => t.has_media && t.artists[0]?.id === artist_id)).toBe(true);
		expect(detail.body.tracks[1].explicit).toBe(true);

		// Uploaded tracks have no artwork of their own: they show the album's cover once it has one
		expect(detail.body.tracks[0].thumbnails).toEqual([]);
		const before = (await api('GET', `/tracks/${first.body.track_id}`, { token: user.access_token })).body.modified_at as string;
		const cover = await upload_cover(album_id, png(64));
		const track = (await api('GET', `/tracks/${first.body.track_id}`, { token: user.access_token })).body;
		expect(track.thumbnails).toEqual([{ url: cover.body.url, width: 64, height: 64 }]);
		expect(new Date(track.modified_at).getTime()).toBeGreaterThan(new Date(before).getTime());
		expect((await api('GET', `/albums/${album_id}`, { token: user.access_token })).body.tracks.every((t: { thumbnails: unknown[] }) => t.thumbnails.length === 1)).toBe(true);
		expect((await api('GET', `/artists/${artist_id}/albums?limit=100`, { token: user.access_token })).body.items.map((a: { id: string }) => a.id)).toContain(album_id);
		// Unplayed tracks tie on plays: newest first, so new uploads lead the back catalog
		const popular = await api('GET', `/artists/${artist_id}/tracks?sort=popular&limit=50`, { token: user.access_token });
		expect(popular.body.items.map((t: { id: string }) => t.id)).toEqual([third.body.track_id, second.body.track_id, first.body.track_id]);

		// Reorder and drop the middle one
		const reordered = await api('PUT', `/admin/albums/${album_id}/tracklist`, { token: admin.access_token, body: { track_ids: [third.body.track_id, first.body.track_id] } });
		expect(reordered.body.removed).toEqual([second.body.track_id]);
		const after = await api('GET', `/albums/${album_id}`, { token: user.access_token });
		expect(after.body.tracks.map((t: { id: string }) => t.id)).toEqual([third.body.track_id, first.body.track_id]);
		expect(after.body.album.track_count).toBe(2);
		expect((await query<{ album_id: string | null }>('select album_id from tracks_table where id = $1', [second.body.track_id]))[0].album_id).toBeNull();

		const list = await api('GET', '/admin/custom_albums', { token: admin.access_token });
		expect(list.body.items.find((a: { id: string }) => a.id === album_id)).toMatchObject({ made_by: admin.id, track_count: 2 });

		const catalog_album = (await contribute(user, mock_album({ artist: unique('Other'), album: unique('Catalog'), n: 1 }))).body.refs.al as string;
		expect((await api('PUT', `/admin/albums/${catalog_album}/tracklist`, { token: admin.access_token, body: { track_ids: [] } })).status).toBe(409);
		expect((await api('DELETE', `/admin/albums/${catalog_album}`, { token: admin.access_token })).status).toBe(409);

		const gone = await api('DELETE', `/admin/albums/${album_id}?with_tracks=true`, { token: admin.access_token });
		expect(gone.body.deleted_tracks.sort()).toEqual([first.body.track_id, third.body.track_id].sort());
		expect((await api('GET', `/albums/${album_id}`, { token: user.access_token })).status).toBe(404);
		expect((await api('GET', `/tracks/${first.body.track_id}`, { token: user.access_token })).status).toBe(404);
		// Off the album before the delete, so it stays
		expect((await api('GET', `/tracks/${second.body.track_id}`, { token: user.access_token })).status).toBe(200);
	});
});

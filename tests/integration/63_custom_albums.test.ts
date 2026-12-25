import { beforeAll, describe, expect, it } from 'vitest';
import { api, contribute, create_user, make_admin, mock_album, query, unique, uuid } from './helpers';
import type { TestUser } from './helpers';
import { png } from './images';

let admin: TestUser;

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

		expect((await api('POST', '/admin/albums', { token: user.access_token, body: { name: 'x', album_type: 'ALBUM', artist_ids: [ar] } })).status).toBe(403);
		expect((await api('POST', '/admin/albums', { token: admin.access_token, body: { name: 'x', album_type: 'ALBUM', artist_ids: [uuid()] } })).status).toBe(404);

		const name = unique('Deluxe Cut');
		const made = await api('POST', '/admin/albums', {
			token: admin.access_token,
			body: { name, album_type: 'ALBUM', artist_ids: [ar, guest], release_date: '2026-03-14', track_ids: [t2, t0] }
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
		const made = await api('POST', '/admin/albums', { token: admin.access_token, body: { name: unique('Single'), album_type: 'SINGLE', artist_ids: [ar], track_ids: [t0], set_primary: true } });
		expect((await query<{ album_id: string }>('select album_id from tracks_table where id = $1', [t0]))[0].album_id).toBe(made.body.album_id);
		const singles = await api('GET', `/artists/${ar}/albums?limit=100`, { token: user.access_token });
		expect(singles.body.items.find((a: { id: string }) => a.id === made.body.album_id)).toMatchObject({ album_type: 'SINGLE' });

		const empty = await api('POST', '/admin/albums', { token: admin.access_token, body: { name: unique('Empty'), album_type: 'EP', artist_ids: [ar] } });
		expect(empty.status).toBe(201);
		expect((await api('GET', `/albums/${empty.body.album_id}`, { token: user.access_token })).body).toMatchObject({ album: { track_count: null }, tracks: [] });
	});
});

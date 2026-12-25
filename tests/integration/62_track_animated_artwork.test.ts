import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { api, contribute, create_user, make_admin, mock_album, query, unique } from './helpers';
import type { TestUser } from './helpers';

const dir = mkdtempSync(path.join(tmpdir(), 'anim-art-'));
let admin: TestUser;

/** A `seconds`-long test pattern as `ext` (VP9 for webm), with an audio track for the encoder to drop. */
function video(seconds: number, size: string, ext: 'mp4' | 'webm'): Buffer {
	const out = path.join(dir, `${seconds}-${size}.${ext}`);
	execFileSync('ffmpeg', [
		'-loglevel', 'error', '-y', '-f', 'lavfi', '-i', `testsrc=size=${size}:rate=5`, '-f', 'lavfi', '-i', 'sine', '-t', String(seconds),
		...(ext === 'webm' ? ['-c:v', 'libvpx-vp9', '-deadline', 'realtime'] : ['-c:v', 'libx264', '-preset', 'ultrafast']), out
	]);
	return readFileSync(out);
}

function upload(track_id: string, file: Buffer, name: string, token = admin.access_token) {
	const form = new FormData();
	form.append('file', new Blob([new Uint8Array(file)]), name);
	return api('PUT', `/admin/tracks/${track_id}/animated_artwork`, { token, raw: form });
}

beforeAll(async () => {
	admin = await make_admin(await create_user('anim-admin'));
});

afterAll(() => rmSync(dir, { recursive: true, force: true }));

describe('track animated artwork', () => {
	it('uploads from the dashboard, shows in track views, serves publicly, replaces and removes', async () => {
		const owner = await create_user('anim-owner');
		const created = await contribute(owner, mock_album({ artist: unique('Anim Artist'), album: unique('Anim Album'), n: 1 }));
		const track_id: string = created.body.refs.t0;

		expect((await upload(track_id, video(1, '64x64', 'mp4'), 'a.mp4', owner.access_token)).status).toBe(403);
		expect((await upload(track_id, Buffer.from('not a video at all'), 'a.txt')).status).toBe(415);

		const first = await upload(track_id, video(3, '1920x1080', 'mp4'), 'a.mp4');
		expect(first.status).toBe(200);
		const art = first.body.animated_artwork;
		expect(art).toMatchObject({ file_id: expect.stringMatching(/\.mp4$/u), width: 1080, height: 608 });
		expect(art.duration_ms).toBeGreaterThan(2_500);
		expect(art.duration_ms).toBeLessThan(3_500);

		const view = await api('GET', `/tracks/${track_id}`, { token: owner.access_token });
		expect(view.body.animated_artwork).toEqual(art);
		const insight = await api('GET', `/admin/tracks/${track_id}/insight`, { token: admin.access_token });
		expect(insight.body.view.animated_artwork).toEqual(art);

		const file = await api('GET', `/animated_artwork/${art.file_id}`);
		expect(file.status).toBe(200);
		expect(file.headers.get('content-type')).toBe('video/mp4');

		const second = await upload(track_id, video(2, '320x480', 'webm'), 'b.webm');
		expect(second.status).toBe(200);
		expect(second.body.animated_artwork).toMatchObject({ width: 320, height: 480 });
		expect((await api('GET', `/animated_artwork/${art.file_id}`)).status).toBe(404);
		expect(await query('select action from audit_log_table where entity_id = $1 and action like $2 order by id', [track_id, 'admin_animated_artwork_%']))
			.toEqual([{ action: 'admin_animated_artwork_upload' }, { action: 'admin_animated_artwork_upload' }]);

		const removed = await api('DELETE', `/admin/tracks/${track_id}/animated_artwork`, { token: admin.access_token });
		expect(removed.body).toEqual({ track_id, removed: true });
		expect((await api('GET', `/tracks/${track_id}`, { token: owner.access_token })).body.animated_artwork).toBeNull();
		expect((await api('GET', `/animated_artwork/${second.body.animated_artwork.file_id}`)).status).toBe(404);
		expect((await api('DELETE', `/admin/tracks/${track_id}/animated_artwork`, { token: admin.access_token })).body.removed).toBe(false);
	});

	it('serves any uploaded artwork to admins only', async () => {
		const bad = await api('GET', '/admin/artwork/../secret', { token: admin.access_token });
		expect([400, 404]).toContain(bad.status);
		const user = await create_user('anim-plain');
		expect((await api('GET', '/admin/artwork/0b7c9a3e-5f1d-4c2a-9e8b-123456789abc.jpg', { token: user.access_token })).status).toBe(403);
	});
});

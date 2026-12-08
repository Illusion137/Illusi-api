/** The dashboard page for something the resolver found. */
export function match_href(m: { kind: string; id: string }): string {
	switch (m.kind) {
		case 'track': return `/tracks/${m.id}`;
		case 'album': return `/albums/${m.id}`;
		case 'artist': return `/artists/${m.id}`;
		case 'user': return `/users/${m.id}`;
		case 'playlist': return `/playlists/${m.id}`;
		case 'request': return `/logs?request_id=${m.id}&access=1&level=debug`;
		default: return '/';
	}
}

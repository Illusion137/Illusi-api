/** The sidebar, in groups. `live` pages are built; the rest join as they land. */
export interface NavItem { href: string; label: string; key: string }
export interface NavGroup { label: string; items: NavItem[] }

export const NAV: NavGroup[] = [
	{ label: 'Overview', items: [{ href: '/', label: 'Status', key: 'status' }, { href: '/analytics', label: 'Analytics', key: 'analytics' }] },
	{
		label: 'Catalog',
		items: [
			{ href: '/tracks', label: 'Tracks', key: 'tracks' },
			{ href: '/albums', label: 'Albums', key: 'albums' },
			{ href: '/review', label: 'Review', key: 'review' },
			{ href: '/duplicates', label: 'Duplicates', key: 'duplicates' },
			{ href: '/coverage', label: 'Coverage', key: 'coverage' },
			{ href: '/backpack', label: 'Backpack', key: 'backpack' }
		]
	},
	{ label: 'People', items: [{ href: '/users', label: 'Users', key: 'users' }, { href: '/playlists', label: 'Playlists', key: 'playlists' }] },
	{
		label: 'Operations',
		items: [
			{ href: '/jobs', label: 'Jobs', key: 'jobs' },
			{ href: '/logs', label: 'Logs', key: 'logs' },
			{ href: '/metrics', label: 'Metrics', key: 'metrics' },
			{ href: '/backups', label: 'Backups', key: 'backups' },
			{ href: '/storage', label: 'Storage', key: 'storage' },
			{ href: '/host', label: 'Host', key: 'host' }
		]
	},
	{
		label: 'Data',
		items: [
			{ href: '/tables', label: 'Tables', key: 'tables' },
			{ href: '/database', label: 'Database', key: 'database' },
			{ href: '/sql', label: 'SQL', key: 'sql' },
			{ href: '/audit', label: 'Audit log', key: 'audit' }
		]
	}
];

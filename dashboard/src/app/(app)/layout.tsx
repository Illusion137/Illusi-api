import { Shell } from '@/components/shell/shell';
import { LiveProvider } from '@/components/live/live_provider';
import { api, require_session } from '@/lib/server/api';
import type { SystemStatus } from '@/lib/types';

export default async function AppLayout({ children }: LayoutProps<'/'>) {
	const session = await require_session();
	// The first snapshot renders on the server; the event stream takes over in the browser.
	const status = await api<SystemStatus>('/admin/status').catch(() => null);
	return (
		<LiveProvider initial={status}>
			<Shell user={session.user}>{children}</Shell>
		</LiveProvider>
	);
}

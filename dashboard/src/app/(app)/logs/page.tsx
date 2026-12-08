import type { Metadata } from 'next';
import { PageHeader } from '@/components/kit/kit';
import { api } from '@/lib/server/api';
import { LogsView } from './logs_view';
import type { LogFile } from './logs_view';

export const metadata: Metadata = { title: 'Logs' };

export default async function LogsPage() {
	const { files } = await api<{ files: LogFile[] }>('/admin/logs/files').catch(() => ({ files: [] as LogFile[] }));
	return (
		<>
			<PageHeader title="Logs" />
			<LogsView files={files} />
		</>
	);
}

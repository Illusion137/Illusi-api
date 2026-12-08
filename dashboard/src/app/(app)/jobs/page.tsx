import type { Metadata } from 'next';
import { PageHeader } from '@/components/kit/kit';
import { api } from '@/lib/server/api';
import { JobsBoard } from './board';
import type { FailureGroup, JobRow } from './types';

export const metadata: Metadata = { title: 'Jobs' };

export default async function JobsPage({ searchParams }: PageProps<'/jobs'>) {
	const sp = await searchParams;
	const job = typeof sp.job === 'string' ? sp.job : undefined;
	const [{ jobs }, { groups }] = await Promise.all([
		api<{ jobs: JobRow[] }>('/admin/jobs'),
		api<{ groups: FailureGroup[] }>('/admin/job_failures', { query: { job } })
	]);
	const working = jobs.filter(j => j.state === 'working').length;
	return (
		<>
			<PageHeader title="Jobs" meta={`${working} working · ${jobs.filter(j => j.paused).length} paused`} />
			<JobsBoard initial_jobs={jobs} initial_failures={groups} />
		</>
	);
}

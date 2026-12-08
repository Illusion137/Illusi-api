import type { Metadata } from 'next';
import { Empty } from '@/components/kit/kit';

export const metadata: Metadata = { title: 'Tables' };

export default function TablesIndex() {
	return <div className="rounded-lg border bg-card"><Empty>Pick a table. Every edit is previewed and written to the audit log.</Empty></div>;
}

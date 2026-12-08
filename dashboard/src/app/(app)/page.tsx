import type { Metadata } from 'next';
import { StatusView } from './status_view';

export const metadata: Metadata = { title: 'Status' };

export default function StatusPage() {
	return <StatusView />;
}

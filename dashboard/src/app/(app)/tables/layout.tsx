import { api } from '@/lib/server/api';
import { TableList } from '@/components/tables/table_list';
import type { TableMeta } from '@/components/tables/types';

export default async function TablesLayout({ children }: LayoutProps<'/tables'>) {
	const { tables } = await api<{ tables: TableMeta[] }>('/admin/tables');
	return (
		<div className="flex flex-col gap-4 lg:flex-row lg:gap-6">
			<TableList tables={tables.map(t => ({ name: t.name, rows: t.row_estimate }))} />
			<div className="min-w-0 flex-1">{children}</div>
		</div>
	);
}

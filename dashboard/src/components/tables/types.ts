export interface Column {
	name: string; sql_type: string;
	kind: 'text' | 'uuid' | 'enum' | 'boolean' | 'integer' | 'number' | 'timestamp' | 'date' | 'json' | 'array' | 'vector' | string;
	nullable: boolean; primary_key: boolean; has_default: boolean; enum_values: string[] | null;
	editable: boolean; insertable: boolean; generated: boolean; redacted: boolean;
	references: { table: string; column: string } | null;
}

export interface TableMeta {
	name: string; primary_key: string[]; editable: boolean;
	insert_blocked: string | null; delete_blocked: string | null; row_estimate: number | null;
	columns: Column[];
}

export interface Filter { column: string; op: string; value?: string }

export const FILTER_OPS: [string, string][] = [['eq', '='], ['neq', '≠'], ['gt', '>'], ['gte', '≥'], ['lt', '<'], ['lte', '≤'], ['contains', 'contains'], ['is_null', 'is null'], ['not_null', 'is not null']];
export const SCALAR_KINDS = new Set(['text', 'uuid', 'enum', 'boolean', 'integer', 'number', 'timestamp', 'date']);
/** Query parameters the grid uses itself; any other `?column=value` is an equality filter. */
export const RESERVED_PARAMS = new Set(['page', 'limit', 'sort', 'dir', 'f', 'open']);

export function compact(n: number): string {
	if (n < 1000) return String(n);
	if (n < 1e6) return `${(n / 1000).toFixed(n < 1e4 ? 1 : 0)}k`;
	return `${(n / 1e6).toFixed(1)}M`;
}

export function cell_text(value: unknown): string | null {
	if (value === null || value === undefined) return null;
	if (typeof value === 'object') return JSON.stringify(value);
	return String(value);
}

export function row_href(table: string, column: string, value: unknown, open = true): string {
	return `/tables/${table}?${new URLSearchParams({ [column]: String(value), ...(open ? { open: '1' } : {}) })}`;
}

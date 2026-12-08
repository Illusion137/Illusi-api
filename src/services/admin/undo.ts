import { and, desc, eq, gt, inArray, or, sql } from 'drizzle-orm';
import { db } from '../../db';
import type { Tx } from '../../db';
import { audit_log_table, review_items_table, service_id_conflicts_table, users_table } from '../../db/schema';
import { write_audit } from '../../core/audit';
import { forget_user } from '../../core/auth/middleware';
import { HttpError } from '../../core/http';
import { insert_row, undo_merge, update_row } from '../../worker/reconcile/undo';
import type { MergeDetails, MergeUndo } from '../../worker/reconcile/undo';
import { admin_update_entity, parse_entity_patch, resolve_table } from './entities';
import { REDACTED_COLUMNS } from './tables';
import type { UNDOABLE_ACTIONS } from './undo_actions';

/** How long a change can be undone. */
export const UNDO_WINDOW_MS = 7 * 24 * 3600_000;

const UNDOABLE: Record<(typeof UNDOABLE_ACTIONS)[number], string> = {
	merge: 'Split the merged entity back out: its row, service ids and references return, redirects are rewound',
	admin_edit: 'Put the edited fields back',
	admin_apply: 'Put the edited fields back (the review item stays resolved)',
	admin_table_edit: 'Put the edited columns back',
	admin_table_insert: 'Delete the inserted row',
	admin_table_delete: 'Insert the deleted row again (rows that cascaded with it are not restored)',
	admin_user_edit: 'Restore the role and email verification',
	admin_dismiss: 'Reopen the review item and its conflicts'
};

type Entry = typeof audit_log_table.$inferSelect;

async function load(ex: Tx | typeof db, audit_id: number): Promise<Entry> {
	const [entry] = await ex.select().from(audit_log_table).where(eq(audit_log_table.id, audit_id));
	if (!entry) throw new HttpError(404, 'audit entry not found');
	return entry;
}

/** The ids an entry touched: a later change to any of them makes undoing it unsafe. */
function touched(entry: Entry): string[] {
	const ids = entry.entity_id ? [entry.entity_id] : [];
	const loser = (entry.details as Partial<MergeDetails> | null)?.loser;
	if (entry.action === 'merge' && loser) ids.push(loser);
	return ids;
}

/** Why the entry can't be undone now, or null when it can. */
async function blocker(ex: Tx | typeof db, entry: Entry, now = Date.now()): Promise<{ reason: string; later?: { id: number; action: string; created_at: Date }[] } | null> {
	if (!(entry.action in UNDOABLE) || entry.undo == null) return { reason: 'this kind of change has no undo' };
	if (now - entry.created_at.getTime() > UNDO_WINDOW_MS) return { reason: 'older than 7 days' };
	const [undone] = await ex.select({ id: audit_log_table.id }).from(audit_log_table)
		.where(and(eq(audit_log_table.action, 'undo'), sql`${audit_log_table.details}->>'audit_id' = ${String(entry.id)}`)).limit(1);
	if (undone) return { reason: `already undone (audit #${undone.id})` };
	const ids = touched(entry);
	if (ids.length === 0) return null;
	// Later changes to the same things, other than undos of those changes and the undos' own records.
	const later = await ex.select({ id: audit_log_table.id, action: audit_log_table.action, created_at: audit_log_table.created_at })
		.from(audit_log_table)
		.where(and(
			gt(audit_log_table.id, entry.id),
			or(inArray(audit_log_table.entity_id, ids), sql`${audit_log_table.details}->>'loser' in (${sql.join(ids.map(i => sql`${i}`), sql`, `)})`),
			sql`${audit_log_table.action} <> 'undo'`,
			sql`not exists (select 1 from ${audit_log_table} u where u.action = 'undo' and u.details->>'audit_id' = ${audit_log_table.id}::text)`
		)).orderBy(desc(audit_log_table.id)).limit(10);
	if (later.length > 0) return { reason: 'changed again since: undo the later changes first', later };
	return null;
}

export async function undo_preview(audit_id: number) {
	const entry = await load(db, audit_id);
	const blocked = await blocker(db, entry);
	return {
		id: entry.id,
		action: entry.action,
		entity_table: entry.entity_table,
		entity_id: entry.entity_id,
		created_at: entry.created_at,
		effect: UNDOABLE[entry.action as keyof typeof UNDOABLE] ?? null,
		details: entry.details,
		undo: entry.undo,
		undoable: !blocked,
		blocked
	};
}

/** Reverts one audited change, in one transaction, and records that it did. */
export async function undo_entry(audit_id: number, admin_id: string) {
	let forget: string | null = null;
	const result = await db.transaction(async (tx) => {
		// One undo at a time per entry: a second request waits here, then finds it already undone.
		await tx.execute(sql`select pg_advisory_xact_lock(hashtext('audit_undo'), ${audit_id})`, 'objects');
		const entry = await load(tx, audit_id);
		const blocked = await blocker(tx, entry);
		if (blocked) throw new HttpError(409, `cannot undo: ${blocked.reason}`, blocked.later ? { later: blocked.later } : undefined);
		const undo = entry.undo as Record<string, unknown>;

		switch (entry.action) {
			case 'merge':
				await undo_merge(tx, entry.details as MergeDetails, undo as unknown as MergeUndo);
				break;
			case 'admin_edit':
			case 'admin_apply': {
				const table = resolve_table(String(undo.table));
				if (!table) throw new HttpError(409, 'undo data names an unknown table');
				await admin_update_entity(tx, table, String(undo.id), parse_entity_patch(table, undo.values), { admin_id, undo: true });
				break;
			}
			case 'admin_table_edit': {
				const table = String(undo.table);
				const values = { ...(undo.values as Record<string, unknown>) };
				// Devices pull rows by modified_at: the restored values must look new to them.
				const [has_modified] = await tx.execute(sql`select 1 from information_schema.columns
					where table_schema = current_schema() and table_name = ${table} and column_name = 'modified_at'`, 'objects');
				if (has_modified && !('modified_at' in values)) values.modified_at = new Date().toISOString();
				await update_row(tx, table, undo.key as Record<string, unknown>, values);
				break;
			}
			case 'admin_table_insert': {
				const key = undo.key as Record<string, unknown>;
				const where = sql.join(Object.entries(key).map(([k, v]) => sql`${sql.identifier(k)} = ${v}`), sql` and `);
				await tx.execute(sql`delete from ${sql.identifier(String(undo.table))} where ${where}`, 'objects');
				break;
			}
			case 'admin_table_delete': {
				const table = String(undo.table);
				const row = undo.row as Record<string, unknown>;
				if ([...REDACTED_COLUMNS].some(c => c.startsWith(`${table}.`))) throw new HttpError(409, 'the deleted row had secret columns that were not kept');
				if (Object.values(row).some(v => v && typeof v === 'object' && 'bytes' in v)) throw new HttpError(409, 'the deleted row had binary columns that were not kept');
				await insert_row(tx, table, row);
				break;
			}
			case 'admin_user_edit':
				await tx.update(users_table).set({
					role: undo.role as 'USER' | 'ADMIN',
					email_verified_at: undo.email_verified_at ? new Date(undo.email_verified_at as string) : null,
					modified_at: new Date()
				}).where(eq(users_table.id, String(entry.entity_id)));
				forget = String(entry.entity_id);
				break;
			case 'admin_dismiss': {
				await tx.update(review_items_table).set({ status: 'OPEN', resolved_by: null, resolved_at: null, modified_at: new Date() })
					.where(eq(review_items_table.id, Number(undo.review_item_id)));
				const conflicts = (undo.conflict_ids as number[] | undefined) ?? [];
				if (conflicts.length > 0) {
					await tx.update(service_id_conflicts_table).set({ status: 'open' })
						.where(and(inArray(service_id_conflicts_table.id, conflicts), eq(service_id_conflicts_table.status, 'dismissed')));
				}
				break;
			}
		}

		await write_audit(tx, {
			action: 'undo',
			actor: 'admin',
			actor_user_id: admin_id,
			entity_table: entry.entity_table,
			entity_id: entry.entity_id,
			details: { audit_id: entry.id, action: entry.action }
		});
		return { undone: entry.id, action: entry.action };
	});
	if (forget) forget_user(forget);
	return result;
}

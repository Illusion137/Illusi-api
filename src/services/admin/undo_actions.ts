/** Audit actions `undo_entry` can replay. */
export const UNDOABLE_ACTIONS = ['merge', 'admin_edit', 'admin_apply', 'admin_table_edit', 'admin_table_insert', 'admin_table_delete', 'admin_user_edit', 'admin_dismiss'] as const;

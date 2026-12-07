/**
 * @fileoverview What sync reads from each Supabase table. Pull and push read through these specs,
 * and scripts/check-supabase-local.mjs runs the same specs against a real local Supabase, so a
 * column that the schema lacks fails CI instead of a user's sync.
 * @module cloud/sync/cloudTables
 */

/** Tables with many rows per user: the columns pull reads, and the primary key after `user_id`. */
export const MULTI_ROW_TABLES = {
    mood_entries: { columns: 'date,mood,note,note_at_ms,created_at_ms,updated_at_ms,deleted_at', key: ['date'] },
    habit_selections: { columns: 'date,habit_id,updated_at_ms,deleted_at', key: ['date', 'habit_id'] },
    goals: { columns: 'id,payload_json,updated_at_ms,deleted_at', key: ['id'] },
    goal_progress: { columns: 'goal_id,date,value,note,created_at_ms,updated_at_ms,deleted_at', key: ['goal_id', 'date'] },
    reminder_items: { columns: 'id,date,item_json,updated_at_ms,deleted_at', key: ['id'] },
    setting_items: { columns: 'key,value_json,updated_at_ms', key: ['key'] },
};

/** Tables with one row per user, and the column pull reads. */
export const SINGLE_ROW_TABLES = {
    tracked_habits: 'habit_ids',
    tasks_records: 'payload_json',
    insights_reflection_timing: 'payload_json',
};

/** The read for every row of a multi-row table, keys only. Push uses it to decide what to delete. */
export function keysOnly(table) {
    const { key } = MULTI_ROW_TABLES[table];
    return { columns: key.join(','), key };
}

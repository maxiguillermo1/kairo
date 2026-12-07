/**
 * @fileoverview Push local outbox operations to Supabase Postgres.
 * @module cloud/sync/cloudPush
 */
import { logger } from '../../lib/security/logger';
import { getSupabaseClient } from '../supabase/client';
import { noteTimeOf } from '../../data/model/entry';
import { moodDeleteTime, peekOutbox, removeFromOutbox } from './syncOutbox';
import { journalNotesSyncEnabled } from './notePolicy';
function check({ error }) {
    if (error)
        throw error;
}
/** Rows per upsert request: a first sign-in can queue every check-off and reminder a device holds. */
const ROWS_PER_REQUEST = 500;
/**
 * Row 44: each queued check-off change is a row with its own time. A cleared one is a tombstone, so a
 * phone with an older copy can't add it back, and the database keeps the newer of two phones' rows.
 */
async function pushHabitChanges(userId, ops) {
    const client = getSupabaseClient();
    if (!client)
        throw new Error('Supabase client unavailable');
    const rows = ops.map((op) => ({
        user_id: userId,
        date: op.date,
        habit_id: op.habitId,
        updated_at_ms: op.at,
        deleted_at: op.checked ? null : new Date(op.at).toISOString(),
    }));
    for (let i = 0; i < rows.length; i += ROWS_PER_REQUEST)
        check(await client.from('habit_selections').upsert(rows.slice(i, i + ROWS_PER_REQUEST), { onConflict: 'user_id,date,habit_id' }));
}
/** Row 46: each queued reminder change is a row with its own time; a deleted reminder is a tombstone. */
async function pushReminderChanges(userId, ops) {
    const client = getSupabaseClient();
    if (!client)
        throw new Error('Supabase client unavailable');
    const rows = ops.map((op) => ({
        user_id: userId,
        id: op.itemId,
        date: op.date,
        item_json: op.deleted ? { id: op.itemId } : op.item,
        updated_at_ms: op.at,
        deleted_at: op.deleted ? new Date(op.at).toISOString() : null,
    }));
    for (let i = 0; i < rows.length; i += ROWS_PER_REQUEST)
        check(await client.from('reminder_items').upsert(rows.slice(i, i + ROWS_PER_REQUEST), { onConflict: 'user_id,id' }));
}
/** Record kinds that push in batches, each with its own uploader. */
/** Row 50: each queued setting change is a row with the time the setting changed. */
async function pushSettingChanges(userId, ops) {
    const client = getSupabaseClient();
    if (!client)
        throw new Error('Supabase client unavailable');
    const rows = ops.map((op) => ({ user_id: userId, key: op.key, value_json: op.value, updated_at_ms: op.at }));
    for (let i = 0; i < rows.length; i += ROWS_PER_REQUEST)
        check(await client.from('setting_items').upsert(rows.slice(i, i + ROWS_PER_REQUEST), { onConflict: 'user_id,key' }));
}
const BATCHED = { habit_change: pushHabitChanges, reminder_change: pushReminderChanges, setting_change: pushSettingChanges };
/**
 * Rows 11 and 40, as for habits: upsert goals and progress, then delete only the goals and progress
 * days the user deleted on this device. A goal another device changed after the deletion stays.
 */
async function pushGoals(client, userId, goals, { removedGoals = [], removedProgress = [] } = {}) {
    if (goals.length > 0) {
        check(await client.from('goals').upsert(goals.map((g) => ({
            user_id: userId,
            id: g.id,
            payload_json: { ...g, history: undefined },
            updated_at_ms: g.updatedAt,
            deleted_at: null,
        })), { onConflict: 'user_id,id' }));
    }
    const progressRows = goals.flatMap((g) => (g.history ?? []).map((h) => ({
        user_id: userId,
        goal_id: g.id,
        date: h.date,
        value: h.value,
        note: h.note ?? '',
        created_at_ms: h.createdAt,
        updated_at_ms: h.createdAt,
        deleted_at: null,
    })));
    if (progressRows.length > 0)
        check(await client.from('goal_progress').upsert(progressRows, { onConflict: 'user_id,goal_id,date' }));
    // Row 45: a deleted goal or progress day is a tombstone, so a phone with an older copy can't
    // upload it back. A goal's progress stays: if a later change brings the goal back, so does it.
    const keptIds = new Set(goals.map((g) => g.id));
    const goalTombstones = removedGoals.filter(({ id }) => !keptIds.has(id)).map(({ id, at }) => ({
        user_id: userId,
        id,
        payload_json: { id },
        updated_at_ms: at,
        deleted_at: new Date(at).toISOString(),
    }));
    if (goalTombstones.length > 0)
        check(await client.from('goals').upsert(goalTombstones, { onConflict: 'user_id,id' }));
    const keptDays = new Set(progressRows.map((p) => `${p.goal_id}|${p.date}`));
    const dayTombstones = removedProgress.filter(({ goalId, date }) => keptIds.has(goalId) && !keptDays.has(`${goalId}|${date}`)).map(({ goalId, date, at }) => ({
        user_id: userId,
        goal_id: goalId,
        date,
        value: 0,
        note: '',
        created_at_ms: at,
        updated_at_ms: at,
        deleted_at: new Date(at).toISOString(),
    }));
    if (dayTombstones.length > 0)
        check(await client.from('goal_progress').upsert(dayTombstones, { onConflict: 'user_id,goal_id,date' }));
}
async function pushOperation(userId, op) {
    const client = getSupabaseClient();
    if (!client)
        throw new Error('Supabase client unavailable');
    switch (op.kind) {
        case 'mood_upsert': {
            // The grade and the note each carry their own time, and the database keeps the newer of
            // each (decision 20). Note text leaves the phone only while Sync journal notes is on
            // (D1): otherwise the row has no note columns, so the cloud's note stays as it is. An
            // empty note has no text, so it goes either way: a note cleared while sync was off, or by
            // a delete this save replaced, must still win over an older note on the other phone.
            const row = {
                user_id: userId,
                date: op.entry.date,
                mood: op.entry.mood,
                created_at_ms: op.entry.createdAt,
                updated_at_ms: op.entry.updatedAt,
                deleted_at: null,
            };
            if (op.entry.note === '' || (await journalNotesSyncEnabled())) {
                row.note = op.entry.note;
                row.note_at_ms = noteTimeOf(op.entry);
            }
            const { error } = await client.from('mood_entries').upsert(row, { onConflict: 'user_id,date' });
            if (error)
                throw error;
            return;
        }
        case 'mood_delete': {
            // The tombstone carries the time of the delete, so other devices order it against edits.
            // It clears the note as of the delete too, which uploads no text.
            const deletedAt = moodDeleteTime(op) || Date.now();
            const { error } = await client.from('mood_entries').upsert({
                user_id: userId,
                date: op.date,
                mood: 'F',
                note: '',
                note_at_ms: deletedAt,
                created_at_ms: deletedAt,
                updated_at_ms: deletedAt,
                deleted_at: new Date(deletedAt).toISOString(),
            }, { onConflict: 'user_id,date' });
            if (error)
                throw error;
            return;
        }
        case 'notes_removal': {
            // Decision 20: runs only if the switch is still off. If it was turned on again, every
            // note is already queued to upload, and removing them first would gain nothing.
            if (await journalNotesSyncEnabled())
                return;
            const { error } = await client.rpc('remove_journal_notes');
            if (error)
                throw error;
            return;
        }
        case 'tracked_habits_snapshot': {
            const { error } = await client.from('tracked_habits').upsert({ user_id: userId, habit_ids: op.habitIds, updated_at_ms: Date.now() }, { onConflict: 'user_id' });
            if (error)
                throw error;
            return;
        }
        case 'goals_snapshot':
            await pushGoals(client, userId, Object.values(op.record.goalsById ?? {}), op);
            return;
        case 'tasks_snapshot': {
            const { error } = await client.from('tasks_records').upsert({ user_id: userId, payload_json: op.record, updated_at_ms: Date.now() }, { onConflict: 'user_id' });
            if (error)
                throw error;
            return;
        }
        case 'insights_timing_snapshot': {
            const { error } = await client.from('insights_reflection_timing').upsert({
                user_id: userId,
                payload_json: op.payload,
                updated_at_ms: Date.now(),
            }, { onConflict: 'user_id' });
            if (error)
                throw error;
            return;
        }
        default:
            return;
    }
}
export async function pushOutboxToCloud(user) {
    const ops = await peekOutbox();
    if (ops.length === 0)
        return { pushed: 0, remaining: 0 };
    const pushedIds = new Set();
    for (const [kind, upload] of Object.entries(BATCHED)) {
        const batch = ops.filter((op) => op.kind === kind);
        if (batch.length === 0)
            continue;
        try {
            await upload(user.id, batch);
            for (const op of batch)
                pushedIds.add(op.id);
        }
        catch (e) {
            logger.warn('cloud.sync.push.op_failed', { kind, error: e });
        }
    }
    for (const op of ops) {
        if (BATCHED[op.kind])
            continue;
        try {
            await pushOperation(user.id, op);
            pushedIds.add(op.id);
        }
        catch (e) {
            logger.warn('cloud.sync.push.op_failed', { kind: op.kind, error: e });
        }
    }
    // Remove only what was pushed: ops enqueued during the push must survive.
    await removeFromOutbox(pushedIds);
    return { pushed: pushedIds.size, remaining: ops.length - pushedIds.size };
}

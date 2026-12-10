/**
 * @fileoverview Push local outbox operations to Supabase Postgres.
 * @module cloud/sync/cloudPush
 */
import { logger } from '../../lib/security/logger';
import { getSupabaseClient } from '../supabase/client';
import { moodTimeOf, noteTimeOf } from '../../data/model/entry';
import { goalFieldsTimeOf } from '../../data/model/goal';
import { reminderLiveAt } from '../../lib/todos/reminderParts';
import { moodDeleteTime, peekOutbox, removeFromOutbox } from './syncOutbox';
import { journalNotesSyncEnabled } from './notePolicy';
import { wallClockMs } from '../../lib/utils/wallClock';
function check({ error }) {
    if (error)
        throw error;
}
/** Rows per upsert request: a first sign-in can queue every day, check-off and reminder a device holds. */
const ROWS_PER_REQUEST = 500;
/**
 * Gate 8: upserts the rows of `ops`, ROWS_PER_REQUEST to a request, and returns the ids of the ops
 * that landed. `rowsOf(ops)` builds a request's rows just before it goes. postgrest-js sends a batch
 * with the union of its rows' columns, and PostgREST gives a column a row lacks null, so rows that
 * name different columns go in separate requests. A request that fails keeps its ops queued for the
 * next sync, and the rest still go.
 */
async function upsertOps(table, onConflict, ops, rowsOf) {
    const client = getSupabaseClient();
    if (!client)
        throw new Error('Supabase client unavailable');
    const landed = new Set();
    for (let i = 0; i < ops.length; i += ROWS_PER_REQUEST) {
        const part = ops.slice(i, i + ROWS_PER_REQUEST);
        const rows = await rowsOf(part);
        const byColumns = new Map();
        part.forEach((op, j) => {
            const columns = Object.keys(rows[j]).sort().join(',');
            if (!byColumns.has(columns))
                byColumns.set(columns, []);
            byColumns.get(columns).push([op, rows[j]]);
        });
        for (const group of byColumns.values()) {
            const { error } = await client.from(table).upsert(group.map(([, row]) => row), { onConflict });
            if (error) {
                logger.warn('cloud.sync.push.op_failed', { table, error });
                continue;
            }
            for (const [op] of group)
                landed.add(op.id);
        }
    }
    return landed;
}
/**
 * A day's grade and note each carry their own time, and the database keeps the newer of each
 * (decision 20, row 71). Note text leaves the phone only while Sync journal notes is on (D1): otherwise the
 * row has no note columns, so the cloud's note stays as it is. An empty note has no text, so it goes
 * either way: a note cleared while sync was off, or by a delete this save replaced, must still win
 * over an older note on the other phone.
 */
function moodRow(userId, op, notesOn) {
    if (op.kind === 'mood_delete') {
        // The tombstone carries the time of the delete, so other devices order it against edits.
        // It clears the note as of the delete too, which uploads no text. It keeps the grade it
        // removed, with that grade's own time (row 71); a delete queued without one writes no grade.
        const deletedAt = moodDeleteTime(op) || wallClockMs();
        return {
            user_id: userId,
            date: op.date,
            mood: op.grade?.mood ?? 'F',
            mood_at_ms: op.grade?.moodAt ?? 0,
            note: '',
            note_at_ms: deletedAt,
            created_at_ms: op.grade?.createdAt ?? deletedAt,
            updated_at_ms: deletedAt,
            deleted_at: new Date(deletedAt).toISOString(),
        };
    }
    const row = {
        user_id: userId,
        date: op.entry.date,
        mood: op.entry.mood,
        mood_at_ms: moodTimeOf(op.entry),
        created_at_ms: op.entry.createdAt,
        updated_at_ms: op.entry.updatedAt,
        deleted_at: null,
    };
    if (op.entry.note === '' || notesOn) {
        row.note = op.entry.note;
        row.note_at_ms = noteTimeOf(op.entry);
    }
    return row;
}
/** Mood saves and deletes, 500 days to a request. The note switch is read just before each request. */
async function pushMoodChanges(userId, ops) {
    return upsertOps('mood_entries', 'user_id,date', ops, async (part) => {
        const notesOn = await journalNotesSyncEnabled();
        return part.map((op) => moodRow(userId, op, notesOn));
    });
}
/**
 * Row 44: each queued check-off change is a row with its own time. A cleared one is a tombstone, so a
 * phone with an older copy can't add it back, and the database keeps the newer of two phones' rows.
 */
async function pushHabitChanges(userId, ops) {
    return upsertOps('habit_selections', 'user_id,date,habit_id', ops, (part) => part.map((op) => ({
        user_id: userId,
        date: op.date,
        habit_id: op.habitId,
        updated_at_ms: op.at,
        deleted_at: op.checked ? null : new Date(op.at).toISOString(),
    })));
}
/**
 * Each queued reminder change is a row, and a deleted reminder is a tombstone (row 46). A reminder's parts
 * carry their own times inside the item, and the database keeps the newer of each (row 74). The row's time
 * is when the reminder last changed in a way that keeps it, not a reorder, so a reorder can't bring back a
 * reminder another phone deleted. A tombstone carries the reminder it removed.
 */
async function pushReminderChanges(userId, ops) {
    return upsertOps('reminder_items', 'user_id,id', ops, (part) => part.map((op) => ({
        user_id: userId,
        id: op.itemId,
        date: op.date,
        item_json: op.deleted ? { ...(op.item ?? {}), id: op.itemId } : op.item,
        updated_at_ms: op.deleted ? op.at : reminderLiveAt(op.item),
        deleted_at: op.deleted ? new Date(op.at).toISOString() : null,
    })));
}
/** Row 50: each queued setting change is a row with the time the setting changed. */
async function pushSettingChanges(userId, ops) {
    return upsertOps('setting_items', 'user_id,key', ops, (part) => part.map((op) => ({ user_id: userId, key: op.key, value_json: op.value, updated_at_ms: op.at })));
}
/** Op kinds that push in batches, by uploader. Each uploader returns the ids of the ops that landed. */
const BATCHED = {
    mood_upsert: pushMoodChanges,
    mood_delete: pushMoodChanges,
    habit_change: pushHabitChanges,
    reminder_change: pushReminderChanges,
    setting_change: pushSettingChanges,
};
/**
 * Rows 11 and 40, as for habits: upsert goals and progress, then delete only the goals the user
 * deleted on this device. A goal another device changed after the deletion stays. A progress day
 * leaves the cloud only with its goal (row 65): the day removals an older version queued came from
 * edits saved over another phone's logs, so push deletes none of them.
 */
async function pushGoals(client, userId, goals, { removedGoals = [] } = {}) {
    if (goals.length > 0) {
        check(await client.from('goals').upsert(goals.map((g) => ({
            user_id: userId,
            id: g.id,
            payload_json: { ...g, history: undefined },
            // Row 72: the goal's fields carry their own time, which a log doesn't move.
            fields_at_ms: goalFieldsTimeOf(g),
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
    // Row 45: a deleted goal is a tombstone, so a phone with an older copy can't upload it back. Its
    // progress stays: if a later change brings the goal back, so does it.
    const keptIds = new Set(goals.map((g) => g.id));
    // Row 72: a tombstone keeps the fields the delete removed, with their time; one without them keeps none.
    const goalTombstones = removedGoals.filter(({ id }) => !keptIds.has(id)).map(({ id, at, goal }) => ({
        user_id: userId,
        id,
        payload_json: goal ? { ...goal, history: undefined } : { id },
        fields_at_ms: goal ? goalFieldsTimeOf(goal) : 0,
        updated_at_ms: at,
        deleted_at: new Date(at).toISOString(),
    }));
    if (goalTombstones.length > 0)
        check(await client.from('goals').upsert(goalTombstones, { onConflict: 'user_id,id' }));
}
async function pushOperation(userId, op) {
    const client = getSupabaseClient();
    if (!client)
        throw new Error('Supabase client unavailable');
    switch (op.kind) {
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
            // Row 76: each habit's switch time, so the database keeps the newer switch per habit. A
            // snapshot queued by a build from before has none and leaves the stored times.
            const { error } = await client.from('tracked_habits').upsert({ user_id: userId, habit_ids: op.habitIds, ...(op.syncTimes ? { habit_times: op.syncTimes } : {}), updated_at_ms: wallClockMs() }, { onConflict: 'user_id' });
            if (error)
                throw error;
            return;
        }
        case 'goals_snapshot':
            await pushGoals(client, userId, Object.values(op.record.goalsById ?? {}), op);
            return;
        case 'tasks_snapshot': {
            const { error } = await client.from('tasks_records').upsert({ user_id: userId, payload_json: op.record, updated_at_ms: wallClockMs() }, { onConflict: 'user_id' });
            if (error)
                throw error;
            return;
        }
        case 'insights_timing_snapshot': {
            const { error } = await client.from('insights_reflection_timing').upsert({
                user_id: userId,
                payload_json: op.payload,
                updated_at_ms: wallClockMs(),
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
    for (const upload of new Set(Object.values(BATCHED))) {
        const batch = ops.filter((op) => BATCHED[op.kind] === upload);
        if (batch.length === 0)
            continue;
        try {
            for (const id of await upload(user.id, batch))
                pushedIds.add(id);
        }
        catch (e) {
            logger.warn('cloud.sync.push.op_failed', { kind: batch[0].kind, error: e });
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

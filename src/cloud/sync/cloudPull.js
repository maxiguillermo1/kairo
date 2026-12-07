/**
 * @fileoverview Pull Supabase Postgres data into local SQLite/AsyncStorage cache.
 * @module cloud/sync/cloudPull
 */
import { isHabitId } from '../../lib/constants/habitsCatalog';
import { isValidISODateKey } from '../../data/model/entry';
import { getSupabaseClient } from '../supabase/client';
import { mergeMoodEntries, supersededPendingDates } from './moodMerge';
import { mergeHabitSelections, parseHabitRows, queuedHabitChanges, supersededHabitChanges } from './habitMerge';
import { mergeReminderDay, parseReminderRows, queuedReminderChanges, supersededReminderChanges } from './reminderMerge';
import { mergeSettings, parseSettingRows } from './settingMerge';
import { moodDeleteTime, peekOutbox, removeFromOutbox } from './syncOutbox';
import { journalNotesSyncEnabled } from './notePolicy';
import { readSyncWatermark, selectAllRows, selectUserRow } from './cloudRead';
import { loadSyncCursors, saveSyncCursors } from './syncCursors';
import { MULTI_ROW_TABLES, SINGLE_ROW_TABLES } from './cloudTables';
/** Live rows by date, plus cloud tombstones (date → updated_at_ms). */
function parseCloudMoods(rows) {
    const cloudMoods = {};
    const cloudDeletes = {};
    for (const row of rows ?? []) {
        if (!isValidISODateKey(row.date))
            continue;
        if (row.deleted_at) {
            cloudDeletes[row.date] = Number(row.updated_at_ms) || 0;
            continue;
        }
        cloudMoods[row.date] = {
            date: row.date,
            mood: row.mood,
            note: row.note ?? '',
            createdAt: row.created_at_ms,
            updatedAt: row.updated_at_ms,
        };
    }
    return { cloudMoods, cloudDeletes };
}
/**
 * Mood dates with a queued op, and when it happened: the dirty set (docs/engineering/SYNC_DESIGN.md
 * §3). A queued delete is the tombstone for audit row 35.
 */
function pendingMoodOps(ops) {
    const pending = {};
    const opIds = {};
    for (const op of ops) {
        if (op.kind === 'mood_upsert') {
            pending[op.entry.date] = op.entry.updatedAt;
            opIds[op.entry.date] = op.id;
        }
        else if (op.kind === 'mood_delete') {
            pending[op.date] = moodDeleteTime(op);
            opIds[op.date] = op.id;
        }
    }
    return { pending, opIds };
}
/** True when this device has a queued change for the domain: pull leaves it alone (audit row 8). */
async function hasQueuedOp(kind, date) {
    return (await peekOutbox()).some((op) => op.kind === kind && (date === undefined || op.date === date));
}
function buildGoalsRecord(goalRows, progressRows) {
    const progressByGoal = new Map();
    for (const row of progressRows ?? []) {
        if (row.deleted_at)
            continue;
        const list = progressByGoal.get(row.goal_id) ?? [];
        list.push(row);
        progressByGoal.set(row.goal_id, list);
    }
    const goalsById = {};
    for (const row of goalRows ?? []) {
        const base = row.payload_json;
        if (!base?.id || row.deleted_at)
            continue;
        const history = (progressByGoal.get(row.id) ?? []).map((p) => ({
            id: `${p.goal_id}:${p.date}`,
            date: p.date,
            value: p.value,
            note: p.note ?? '',
            createdAt: p.created_at_ms,
        }));
        goalsById[row.id] = { ...base, history };
    }
    return goalsById;
}
/** Tables whose pull merges row by row, so it can read only the rows that changed (gate 8). */
const INCREMENTAL_TABLES = ['mood_entries', 'habit_selections', 'reminder_items', 'setting_items'];
export async function pullCloudDataToLocal(user, applier) {
    const client = getSupabaseClient();
    if (!client)
        throw new Error('Supabase client unavailable');
    const userId = user.id;
    const pulledAtMs = Date.now();
    // Gate 8: the watermark comes first, then only rows changed since the last pull's. Goals still
    // read in full, because their pull replaces the whole goals record.
    const watermark = await readSyncWatermark(client);
    const { cursors, generation } = watermark ? await loadSyncCursors(userId) : { cursors: {}, generation: null };
    const all = (table) => selectAllRows(client, table, { userId, ...MULTI_ROW_TABLES[table], since: cursors[table] });
    const one = (table) => selectUserRow(client, table, { userId, columns: SINGLE_ROW_TABLES[table] });
    const [moodRows, habitRows, goalRows, progressRows, reminderRows, settingRows, trackedRow, tasksRow, insightsRow] = await Promise.all([
        all('mood_entries'),
        all('habit_selections'),
        all('goals'),
        all('goal_progress'),
        all('reminder_items'),
        all('setting_items'),
        one('tracked_habits'),
        one('tasks_records'),
        one('insights_reflection_timing'),
    ]);
    // Dirty set: everything queued on this device, read after the network round trip so writes made
    // during it count. Pull never overwrites a record with a queued change; for moods only a strictly
    // newer cloud copy does, and the stale op is dropped.
    const { cloudMoods, cloudDeletes } = parseCloudMoods(moodRows);
    const { pending, opIds } = pendingMoodOps(await peekOutbox());
    const notesSync = await journalNotesSyncEnabled();
    // Row 39: the local read, the merge and the write happen in one step under the entries write
    // lock, so a save made during the merge applies after it instead of being overwritten.
    await applier.mergeMoodEntries((localMoods) => {
        const merged = mergeMoodEntries(localMoods, cloudMoods, { pending, cloudDeletes });
        if (!notesSync) {
            // D1: while notes don't sync, the cloud copy has no note; the device's note is the only one.
            for (const [date, entry] of Object.entries(merged)) {
                const localEntry = localMoods[date];
                if (localEntry && entry !== localEntry)
                    merged[date] = { ...entry, note: localEntry.note };
            }
        }
        return merged;
    });
    const superseded = supersededPendingDates(pending, cloudMoods, cloudDeletes);
    if (superseded.length > 0)
        await removeFromOutbox(new Set(superseded.map((date) => opIds[date])));
    // Row 44: check-offs merge as records. The queued changes are read inside the habits write lock,
    // after any toggle that took the lock first, and that toggle's own time covers its outbox write.
    const cloudHabits = parseHabitRows(habitRows);
    let queuedHabits = new Map();
    await applier.mergeHabitSelections(async (local, changedAt) => {
        queuedHabits = queuedHabitChanges(await peekOutbox());
        return mergeHabitSelections(local, cloudHabits, queuedHabits, changedAt);
    });
    const supersededHabits = supersededHabitChanges(cloudHabits, queuedHabits);
    if (supersededHabits.length > 0)
        await removeFromOutbox(new Set(supersededHabits));
    if (trackedRow?.habit_ids && Array.isArray(trackedRow.habit_ids) && !(await hasQueuedOp('tracked_habits_snapshot'))) {
        const ids = trackedRow.habit_ids.filter((id) => typeof id === 'string' && isHabitId(id));
        await applier.applyTrackedHabitIds(ids);
    }
    // Row 45: decided under the goals write lock. A change made since this pull began keeps the
    // phone's goals, even before its outbox write lands, and the next sync brings the rest.
    const goalsById = buildGoalsRecord(goalRows, progressRows);
    await applier.applyGoalsRecord({ version: 2, goalsById }, async (lastLocalChangeAt) => lastLocalChangeAt >= pulledAtMs || (await hasQueuedOp('goals_snapshot')));
    // Row 50: each shared setting merges as a record, under the settings write lock, against the time
    // it last changed on this phone.
    const cloudSettings = parseSettingRows(settingRows);
    await applier.mergeSettings((local) => mergeSettings(local, cloudSettings));
    if (tasksRow?.payload_json && typeof tasksRow.payload_json === 'object' && !(await hasQueuedOp('tasks_snapshot'))) {
        await applier.applyTasksRecord(tasksRow.payload_json);
    }
    // Row 46: reminders merge as items, one day at a time under the reminders write lock, with the
    // queued changes read inside it, after any edit that took the lock first.
    const cloudReminders = parseReminderRows(reminderRows);
    const remindersByDate = new Map();
    for (const row of cloudReminders.values())
        remindersByDate.set(row.date, [...(remindersByDate.get(row.date) ?? []), row]);
    for (const [date, rows] of remindersByDate) {
        await applier.mergeReminderDay(date, async (local, changedAt) => mergeReminderDay(local, rows, queuedReminderChanges(await peekOutbox()), changedAt));
    }
    const supersededReminders = supersededReminderChanges(cloudReminders, queuedReminderChanges(await peekOutbox()));
    if (supersededReminders.length > 0)
        await removeFromOutbox(new Set(supersededReminders));
    if (insightsRow?.payload_json && typeof insightsRow.payload_json === 'object' && !(await hasQueuedOp('insights_timing_snapshot'))) {
        await applier.applyInsightsTiming(insightsRow.payload_json);
    }
    // Every merge above has landed, so the next pull may start from this pull's watermark.
    if (watermark)
        await saveSyncCursors(userId, Object.fromEntries(INCREMENTAL_TABLES.map((table) => [table, watermark])), generation);
    return {
        pulledAtMs,
        moodCount: Object.keys(cloudMoods).length,
        habitRowCount: habitRows.length,
        goalCount: Object.keys(goalsById).length,
    };
}

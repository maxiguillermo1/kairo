/**
 * @fileoverview Pull Supabase Postgres data into local SQLite/AsyncStorage cache.
 * @module cloud/sync/cloudPull
 */
import { isValidISODateKey, moodTimeOf, noteTimeOf, VALID_MOOD_SET } from '../../data/model/entry';
import { getSupabaseClient } from '../supabase/client';
import { mergeMoodEntries, notesNewerThanCloud, supersededPendingDates } from './moodMerge';
import { mergeHabitSelections, parseHabitRows, queuedHabitChanges, supersededHabitChanges } from './habitMerge';
import { mergeReminderDay, parseReminderRows, queuedReminderChanges, supersededReminderChanges } from './reminderMerge';
import { mergeSettings, parseSettingRows } from './settingMerge';
import { mergeTrackedHabits, parseCloudTrackedHabits } from './trackedHabitsMerge';
import { applyGoalRows } from './goalMerge';
import { moodDeleteTime, peekOutbox, removeFromOutbox } from './syncOutbox';
import { journalNotesSyncEnabled } from './notePolicy';
import { readSyncWatermark, selectAllRows, selectUserRow } from './cloudRead';
import { loadSyncCursors, saveSyncCursors } from './syncCursors';
import { MULTI_ROW_TABLES, SINGLE_ROW_TABLES } from './cloudTables';
import { pulledChangeTimes } from './pulledChangeTimes';
import { nextChangeTime, noteChangeTimesSeen } from '../../data/sync/changeClock';
/**
 * Live rows by date, cloud tombstones (date → updated_at_ms), and the grade each tombstone keeps
 * (row 71): the newest grade the day had, with its own time, or none (`mood_at_ms` 0).
 */
function parseCloudMoods(rows) {
    const cloudMoods = {};
    const cloudDeletes = {};
    const cloudDeletedGrades = {};
    for (const row of rows ?? []) {
        if (!isValidISODateKey(row.date))
            continue;
        if (row.deleted_at) {
            cloudDeletes[row.date] = Number(row.updated_at_ms) || 0;
            const at = Number(row.mood_at_ms);
            if (at > 0 && VALID_MOOD_SET.has(row.mood))
                cloudDeletedGrades[row.date] = { mood: row.mood, createdAt: Number(row.created_at_ms), at };
            continue;
        }
        cloudMoods[row.date] = {
            date: row.date,
            mood: row.mood,
            note: row.note ?? '',
            createdAt: row.created_at_ms,
            updatedAt: row.updated_at_ms,
            noteAt: Number(row.note_at_ms),
            moodAt: moodTimeOf({ updatedAt: row.updated_at_ms, moodAt: Number(row.mood_at_ms) }),
        };
    }
    return { cloudMoods, cloudDeletes, cloudDeletedGrades };
}
/** The grade a queued op uploads, with its own time: a save's, or the one a delete removed (row 71). */
function queuedGrade(op) {
    if (op.kind === 'mood_upsert')
        return { mood: op.entry.mood, createdAt: op.entry.createdAt, at: moodTimeOf(op.entry) };
    return op.grade ? { mood: op.grade.mood, createdAt: op.grade.createdAt, at: op.grade.moodAt } : null;
}
/**
 * Mood dates with a queued op, when it happened, when its note changed, and the grade it uploads:
 * the dirty set (docs/engineering/SYNC_DESIGN.md §3). A queued delete is the tombstone for audit row
 * 35, and it clears the note as of the delete.
 */
function pendingMoodOps(ops) {
    const pending = {};
    const pendingNotes = {};
    const pendingGrades = {};
    const opIds = {};
    for (const op of ops) {
        if (op.kind !== 'mood_upsert' && op.kind !== 'mood_delete')
            continue;
        const date = op.kind === 'mood_upsert' ? op.entry.date : op.date;
        pending[date] = op.kind === 'mood_upsert' ? op.entry.updatedAt : moodDeleteTime(op);
        pendingNotes[date] = op.kind === 'mood_upsert' ? noteTimeOf(op.entry) : moodDeleteTime(op);
        pendingGrades[date] = queuedGrade(op);
        opIds[date] = op.id;
    }
    return { pending, pendingNotes, pendingGrades, opIds };
}
/** True when this device has a queued change for the domain: pull leaves it alone (audit row 8). */
async function hasQueuedOp(kind, date) {
    return (await peekOutbox()).some((op) => op.kind === kind && (date === undefined || op.date === date));
}
/** Tables a pull reads from its cursor: only the rows changed since its last pull's watermark (gate 8). */
const INCREMENTAL_TABLES = ['mood_entries', 'habit_selections', 'goals', 'goal_progress', 'reminder_items', 'setting_items'];
const GOAL_TABLES = ['goals', 'goal_progress'];
export async function pullCloudDataToLocal(user, applier) {
    const client = getSupabaseClient();
    if (!client)
        throw new Error('Supabase client unavailable');
    const userId = user.id;
    // On the change clock, as every change is: the goals merge compares the phone's last change with it.
    const pulledAtMs = nextChangeTime();
    // Gate 8: the watermark comes first, then only rows changed since the last pull's.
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
    // Row 86: whatever the phone's clock reads, a change it makes after this pull orders after every
    // change the pull brought.
    noteChangeTimesSeen(pulledChangeTimes({
        mood_entries: moodRows,
        habit_selections: habitRows,
        goals: goalRows,
        goal_progress: progressRows,
        reminder_items: reminderRows,
        setting_items: settingRows,
    }, trackedRow));
    // Row 50: each shared setting merges as a record, under the settings write lock, against the time
    // it last changed on this phone. First, so a change of Sync journal notes from the other phone
    // applies before this pull decides which notes to upload (decision 20).
    const cloudSettings = parseSettingRows(settingRows);
    await applier.mergeSettings((local) => mergeSettings(local, cloudSettings));
    // Dirty set: everything queued on this device, read after the network round trip so writes made
    // during it count. Pull never overwrites a record with a queued change; for moods only a strictly
    // newer cloud part does, and an op that lost both parts is dropped.
    const { cloudMoods, cloudDeletes, cloudDeletedGrades } = parseCloudMoods(moodRows);
    const { pending, pendingNotes, pendingGrades, opIds } = pendingMoodOps(await peekOutbox());
    const notesSync = await journalNotesSyncEnabled();
    // Row 39: the local read, the merge and the write happen in one step under the entries write
    // lock, so a save made during the merge applies after it instead of being overwritten.
    let notesToUpload = [];
    await applier.mergeMoodEntries((localMoods) => {
        const merged = mergeMoodEntries(localMoods, cloudMoods, { pending, pendingNotes, pendingGrades, cloudDeletes, cloudDeletedGrades });
        // Decision 20: with note sync on, a note newer than the cloud's uploads again, for example
        // after a removal raced with the switch being turned back on.
        if (notesSync)
            notesToUpload = notesNewerThanCloud(merged, cloudMoods, cloudDeletes, pending).map((date) => merged[date]);
        return merged;
    });
    const superseded = supersededPendingDates(pending, pendingNotes, cloudMoods, cloudDeletes, { pendingGrades, cloudDeletedGrades });
    if (superseded.length > 0)
        await removeFromOutbox(new Set(superseded.map((date) => opIds[date])));
    applier.queueMoodUploads(notesToUpload);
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
    // Row 76: habit by habit, the newer switch wins, under the tracked-habits write lock.
    if (trackedRow && Array.isArray(trackedRow.habit_ids)) {
        const cloudTracked = parseCloudTrackedHabits(trackedRow);
        await applier.mergeTrackedHabits((local) => mergeTrackedHabits(local, cloudTracked));
    }
    // Row 45: decided under the goals write lock. A change made since this pull began, or one still
    // queued, keeps the phone's goals for this pull; the goals cursors then stay put, so the next
    // pull reads these rows again (gate 8).
    const goalsPatched = await applier.patchGoals((goalsById) => applyGoalRows(goalsById, goalRows, progressRows), async (lastLocalChangeAt) => lastLocalChangeAt >= pulledAtMs || (await hasQueuedOp('goals_snapshot')));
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
    if (watermark) {
        const next = { ...cursors };
        for (const table of INCREMENTAL_TABLES) {
            if (goalsPatched || !GOAL_TABLES.includes(table))
                next[table] = watermark;
        }
        await saveSyncCursors(userId, next, generation);
    }
    return {
        pulledAtMs,
        moodCount: Object.keys(cloudMoods).length,
        habitRowCount: habitRows.length,
        goalRowCount: goalRows.length,
    };
}

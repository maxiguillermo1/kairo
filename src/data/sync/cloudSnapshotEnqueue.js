/**
 * @fileoverview Enqueue full local snapshots for first cloud upload after sign-in.
 * @module data/sync/cloudSnapshotEnqueue
 */
import { getAllEntries } from '../storage/moodStorage';
import { getHabitSelectionsRecordSnapshot } from '../storage/habitSelectionsStorage';
import { getTrackedHabitIds } from '../storage/habitTrackingStorage';
import { getGoals } from '../storage/goalsStorage';
import { getSettings, settingsForCloud } from '../storage/settingsStorage';
import { getTasksRecordSnapshot, getTaskDayIndexSnapshot, getTasksForDate } from '../storage/tasksStorage';
import { insightsReflectionStateStorage } from '../storage/insightsReflectionStateStorage';
import { enqueueSyncOperationsBatch } from '../../cloud/sync/syncOutbox';
import { isSupabaseConfigured } from '../../cloud/supabase/client';
/** Push all local domains to outbox so first sync uploads device history to cloud. */
export async function enqueueFullLocalSnapshotForCloud() {
    if (!isSupabaseConfigured())
        return;
    const [entries, habitSelections, trackedIds, goals, settings, tasksRecord, insights, dayIndex] = await Promise.all([
        getAllEntries(),
        getHabitSelectionsRecordSnapshot(),
        getTrackedHabitIds(),
        getGoals(),
        getSettings(),
        getTasksRecordSnapshot(),
        insightsReflectionStateStorage.getTimingState(),
        getTaskDayIndexSnapshot(),
    ]);
    const goalsById = Object.fromEntries(goals.map((g) => [g.id, g]));
    const ops = [
        { kind: 'settings_snapshot', settings: settingsForCloud(settings) },
        { kind: 'tracked_habits_snapshot', habitIds: trackedIds },
        { kind: 'goals_snapshot', record: { version: 2, goalsById } },
        { kind: 'tasks_snapshot', record: tasksRecord },
        { kind: 'insights_timing_snapshot', payload: insights },
    ];
    // Rows 44 and 46: check-offs and reminders upload as changes, each made now, so the device's union wins at sign-in (§8).
    const now = Date.now();
    for (const date of dayIndex) {
        for (const item of await getTasksForDate(date))
            ops.push({ kind: 'reminder_change', itemId: item.id, date, item, deleted: false, at: now });
    }
    for (const [date, habitIds] of Object.entries(habitSelections)) {
        for (const habitId of habitIds)
            ops.push({ kind: 'habit_change', date, habitId, checked: true, at: now });
    }
    for (const entry of Object.values(entries)) {
        if (entry)
            ops.push({ kind: 'mood_upsert', entry });
    }
    await enqueueSyncOperationsBatch(ops);
}

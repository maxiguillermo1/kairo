/**
 * @fileoverview Enqueue full local snapshots for first cloud upload after sign-in.
 * @module data/sync/cloudSnapshotEnqueue
 */
import { getAllEntries } from '../storage/moodStorage';
import { getHabitSelectionsRecordSnapshot } from '../storage/habitSelectionsStorage';
import { getTrackedHabitsForSync } from '../storage/habitTrackingStorage';
import { getGoals } from '../storage/goalsStorage';
import { getSharedSettingsWithTimes } from '../storage/settingsStorage';
import { getTasksRecordSnapshot, getTasksForDate } from '../storage/tasksStorage';
import { insightsReflectionStateStorage } from '../storage/insightsReflectionStateStorage';
import { enqueueSyncOperationsBatch } from '../../cloud/sync/syncOutbox';
import { isSupabaseConfigured } from '../../cloud/supabase/client';
import { nextChangeTime } from './changeClock';
/**
 * Queues the device's data for upload at its first sign-in. Check-offs and reminders upload as changes
 * made now, so only the ones this phone made go, as it holds them now. `deviceMade` is what it held
 * before it pulled the account. The account's own, just pulled, would undo a change another phone
 * made earlier and hasn't uploaded yet (audit row 48).
 */
export async function enqueueFullLocalSnapshotForCloud(deviceMade) {
    if (!isSupabaseConfigured())
        return;
    const [entries, habitSelections, tracked, goals, settings, tasksRecord, insights] = await Promise.all([
        getAllEntries(),
        getHabitSelectionsRecordSnapshot(),
        getTrackedHabitsForSync(),
        getGoals(),
        getSharedSettingsWithTimes(),
        getTasksRecordSnapshot(),
        insightsReflectionStateStorage.getTimingState(),
    ]);
    const goalsById = Object.fromEntries(goals.map((g) => [g.id, g]));
    const ops = [
        // Row 50: each shared setting someone changed uploads at the time it changed, so the newer of
        // this phone's and the account's wins. One never changed keeps the account's.
        ...Object.entries(settings.times).map(([key, at]) => ({ kind: 'setting_change', key, value: settings.values[key], at })),
        { kind: 'tracked_habits_snapshot', habitIds: tracked.ids, syncTimes: tracked.syncTimes },
        { kind: 'goals_snapshot', record: { version: 2, goalsById } },
        { kind: 'tasks_snapshot', record: tasksRecord },
        { kind: 'insights_timing_snapshot', payload: insights },
    ];
    // Rows 44 and 46: the device's own check-offs and reminders upload as changes made now, so they win at sign-in (§8).
    const now = nextChangeTime();
    for (const [date, made] of Object.entries(deviceMade.days)) {
        const ids = new Set(made.map((item) => item.id));
        for (const item of await getTasksForDate(date)) {
            if (ids.has(item.id))
                ops.push({ kind: 'reminder_change', itemId: item.id, date, item, deleted: false, at: now });
        }
    }
    for (const [date, made] of Object.entries(deviceMade.selections)) {
        for (const habitId of made) {
            if (habitSelections[date]?.includes(habitId))
                ops.push({ kind: 'habit_change', date, habitId, checked: true, at: now });
        }
    }
    for (const entry of Object.values(entries)) {
        if (entry)
            ops.push({ kind: 'mood_upsert', entry });
    }
    await enqueueSyncOperationsBatch(ops);
}

/**
 * @fileoverview Registers cloud pull appliers that delegate to local storage modules. Every apply
 * uses a `…ForSync` writer that does not notify the sync bridge, so pulled data is never queued for
 * upload again, and the bridge can queue every user write, even during a pull (audit row 8).
 * @module data/sync/cloudPullApplier
 */
import { getAllEntries, mergeAllEntriesForSync } from '../storage/moodStorage';
import { mergeHabitSelectionsForSync } from '../storage/habitSelectionsStorage';
import { setTrackedHabitIdsForSync } from '../storage/habitTrackingStorage';
import { replaceGoalsForSync } from '../storage/goalsStorage';
import { mergeSettingsForSync } from '../storage/settingsStorage';
import { mergeTaskDayForSync, replaceTasksRecordForSync } from '../storage/tasksStorage';
import { replaceInsightsReflectionTimingForSync } from '../storage/insightsReflectionStateStorage';
import { journalNotesSyncEnabled } from './journalNoteSync';
export const kairoCloudPullApplier = {
    journalNotesEnabled: journalNotesSyncEnabled,
    getLocalMoodEntries: getAllEntries,
    mergeMoodEntries: mergeAllEntriesForSync,
    mergeHabitSelections: mergeHabitSelectionsForSync,
    applyTrackedHabitIds: setTrackedHabitIdsForSync,
    applyGoalsRecord: (record, keepLocal) => replaceGoalsForSync(Object.values(record.goalsById ?? {}), keepLocal),
    mergeSettings: mergeSettingsForSync,
    applyTasksRecord: async (record) => {
        await replaceTasksRecordForSync(record);
    },
    mergeReminderDay: mergeTaskDayForSync,
    applyInsightsTiming: replaceInsightsReflectionTimingForSync,
};
export async function registerKairoCloudPullApplier() {
    const { registerCloudPullApplier } = await import('../../cloud/sync/syncEngine');
    registerCloudPullApplier(kairoCloudPullApplier);
}

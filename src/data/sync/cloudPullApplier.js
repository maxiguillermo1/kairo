/**
 * @fileoverview Registers cloud pull appliers that delegate to local storage modules. Every apply
 * uses a `…ForSync` writer that does not notify the sync bridge, so pulled data is never queued for
 * upload again, and the bridge can queue every user write, even during a pull (audit row 8).
 * @module data/sync/cloudPullApplier
 */
import { getAllEntries, mergeAllEntriesForSync } from '../storage/moodStorage';
import { mergeHabitSelectionsForSync } from '../storage/habitSelectionsStorage';
import { setTrackedHabitIdsForSync } from '../storage/habitTrackingStorage';
import { patchGoalsForSync } from '../storage/goalsStorage';
import { mergeSettingsForSync } from '../storage/settingsStorage';
import { mergeTaskDayForSync, replaceTasksRecordForSync } from '../storage/tasksStorage';
import { replaceInsightsReflectionTimingForSync } from '../storage/insightsReflectionStateStorage';
import { applyJournalNotesSwitch, journalNotesSyncEnabled } from './journalNoteSync';
import { notifyMoodEntriesUpserted } from './syncBridge';
export const kairoCloudPullApplier = {
    journalNotesEnabled: journalNotesSyncEnabled,
    getLocalMoodEntries: getAllEntries,
    mergeMoodEntries: mergeAllEntriesForSync,
    /** Entries whose note is newer than the cloud's, re-queued for upload like a user write. */
    queueMoodUploads: (entries) => notifyMoodEntriesUpserted(entries),
    mergeHabitSelections: mergeHabitSelectionsForSync,
    applyTrackedHabitIds: setTrackedHabitIdsForSync,
    patchGoals: patchGoalsForSync,
    /** A change of Sync journal notes from the other phone makes the cloud follow it, as here (decision 20). */
    mergeSettings: async (merge) => {
        const { before, after } = await mergeSettingsForSync(merge);
        await applyJournalNotesSwitch(before.syncJournalNotes === true, after.syncJournalNotes === true);
    },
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

/**
 * @fileoverview Full local user-data wipe + session cache invalidation (fresh device state).
 * @module data/sync/localUserDataReset
 */
import { clearOutbox } from '../../cloud/sync/syncOutbox';
import { clearSyncCursors } from '../../cloud/sync/syncCursors';
import { clearAllUserData, purgeLocalBackupCopies } from '../storage/userDataReset';
import { invalidateMoodEntriesSessionCache } from '../storage/moodStorage';
import { invalidateHabitSelectionsSessionCache } from '../storage/habitSelectionsStorage';
import { invalidateGoalsSessionCache } from '../storage/goalsStorage';
import { invalidateTasksSessionCache } from '../storage/tasksStorage';
import { insightsReflectionStateStorage } from '../storage/insightsReflectionStateStorage';
import { forgetJournalNotesChoice } from '../storage/settingsStorage';
/**
 * Clears all user domains, insight timing, sync outbox, backup copies, and in-memory storage caches.
 * Preferences stay, but Sync journal notes goes back to off: it was the account's choice (decision 20).
 */
export async function resetLocalUserDataCompletely() {
    await clearAllUserData();
    await insightsReflectionStateStorage.clearAll();
    await clearOutbox();
    await forgetJournalNotesChoice();
    // Gate 8: the next pull reads everything again, since the data the cursors described is gone.
    await clearSyncCursors();
    await purgeLocalBackupCopies();
    invalidateMoodEntriesSessionCache();
    invalidateHabitSelectionsSessionCache();
    invalidateGoalsSessionCache();
    invalidateTasksSessionCache();
}

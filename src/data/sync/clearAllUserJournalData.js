/**
 * @fileoverview Clear local + cloud journal data while keeping the signed-in account.
 * @module data/sync/clearAllUserJournalData
 */
import { wipeCloudUserJournalData } from '../../cloud/sync/wipeCloudUserJournalData';
import { resetLocalUserDataCompletely } from './localUserDataReset';
import { clearAllDayPhotos } from '../storage/dayPhotosStorage';
/**
 * Wipes mood/habit/goal/reminder data locally and (optionally) in the cloud, and the day photos,
 * which only this phone holds (decision 24). Does not sign out or delete the auth account.
 */
export async function clearAllUserJournalData(options) {
    await resetLocalUserDataCompletely();
    await clearAllDayPhotos();
    if (options?.cloudUser) {
        await wipeCloudUserJournalData(options.cloudUser);
    }
}

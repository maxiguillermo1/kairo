/**
 * @fileoverview Clear local journal data on sign-out (cloud remains in Supabase).
 * @module data/sync/cloudLogout
 */
import { resetLocalUserDataCompletely } from './localUserDataReset';
import { clearAllDayPhotos } from '../storage/dayPhotosStorage';
/**
 * Removes local mood/habit/goal/reminder data after sign-out. Cloud copy is preserved. Day photos
 * stay: they never sync, so this phone holds the only copy (decision 24).
 */
export async function clearLocalUserDataOnLogout() {
    await resetLocalUserDataCompletely();
}
/** After the account itself was deleted: the day photos go too, since nothing of Kairo's should stay. */
export async function clearDayPhotosAfterAccountDeletion() {
    await clearAllDayPhotos();
}

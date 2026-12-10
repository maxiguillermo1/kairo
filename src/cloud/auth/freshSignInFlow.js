/**
 * @fileoverview First sign-in on a device: restore the account, keep what the device made before
 * signing in (audit row 41), then upload it.
 * @module cloud/auth/freshSignInFlow
 */
import { runInitialCloudRestore } from '../sync/syncEngine';
import { pushOutboxToCloud } from '../sync/cloudPush';
import { registerKairoCloudPullApplier } from '../../data/sync/cloudPullApplier';
import { enqueueFullLocalSnapshotForCloud } from '../../data/sync/cloudSnapshotEnqueue';
import { captureLocalBeforeFirstSignIn, hasLocalData, mergeCapturedIntoLocal } from '../../data/sync/firstSignInMerge';
import { forgetTrackedHabitTimes } from '../../data/storage/habitTrackingStorage';
/**
 * After SIGNED_IN on a device that was never linked. The restore pulls first, and pull replaces
 * habits, goals and reminders with the account's copy, so the device's own are read before it and
 * merged back after. Then the union uploads. Snapshots carry no removals, so the upload adds and
 * deletes nothing (audit row 40). A device that made nothing before signing in uploads nothing.
 */
export async function runFreshSignInFlow(session) {
    await registerKairoCloudPullApplier();
    const captured = await captureLocalBeforeFirstSignIn();
    // Row 76: the account's tracked list wins at sign-in (SYNC_DESIGN §8), so this phone's own switch
    // times can't outweigh it in the pull.
    await forgetTrackedHabitTimes();
    await runInitialCloudRestore(session.user);
    if (!hasLocalData(captured))
        return;
    await mergeCapturedIntoLocal(captured);
    await enqueueFullLocalSnapshotForCloud(captured);
    await pushOutboxToCloud(session.user);
}

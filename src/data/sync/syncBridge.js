/**
 * @fileoverview Bridge from local storage writes to cloud sync outbox.
 * @module data/sync/syncBridge
 *
 * Storage modules call these helpers after successful local persistence.
 * Cloud pull writes through `…ForSync` storage writers that don't call these, so a user write is
 * queued even while a pull runs (audit row 8).
 */
import { runSyncCycle } from '../../cloud/sync/syncEngine';
import { enqueueSyncOperation, enqueueSyncOperationsBatch } from '../../cloud/sync/syncOutbox';
import { restoreAuthSession } from '../../cloud/auth/authService';
import { getCachedAuthSession, onAuthSessionAvailable, setCachedAuthSession } from '../../cloud/auth/authSessionCache';
import { linkQueuesWrites, loadSyncLink, peekSyncLink } from '../../cloud/sync/syncLink';
import { isSupabaseConfigured } from '../../cloud/supabase/client';
let debounceTimer = null;
function skipSync() {
    return !isSupabaseConfigured();
}
/** A session for the linked account, from the cache or SecureStore; null while waiting for sign-in. */
async function resolveLinkedSession(link) {
    if (link.state !== 'linked')
        return null;
    const session = getCachedAuthSession() ?? (await restoreAuthSession());
    if (session?.user?.id !== link.userId)
        return null;
    setCachedAuthSession(session);
    return session;
}
function scheduleSync(session) {
    if (debounceTimer)
        clearTimeout(debounceTimer);
    debounceTimer = setTimeout(() => {
        debounceTimer = null;
        void runSyncCycle(session);
    }, 400);
}
/** Set when a write was queued with no usable session (offline, or waiting for sign-in again). */
let queuedWithoutSession = false;
onAuthSessionAvailable((session) => {
    if (!queuedWithoutSession)
        return;
    queuedWithoutSession = false;
    scheduleSync(session);
});
async function scheduleAfterEnqueue(link, enqueued) {
    await enqueued;
    const session = await resolveLinkedSession(link);
    if (session)
        scheduleSync(session);
    else
        queuedWithoutSession = true;
}
/**
 * The only path from a local write to the outbox. A write is queued while this device's data
 * belongs to an account (`linked`, or `needs_sign_in` after a revoked login), decided from the
 * in-memory sync link with no await, so ops enter the outbox in write order. Nothing is queued for
 * a device that was never linked or has signed out: on sign-in, `enqueueFullLocalSnapshotForCloud`
 * uploads everything written before.
 */
function enqueueWhenLinked(op) {
    queueWhenLinked(() => enqueueSyncOperation(op));
}
function queueWhenLinked(enqueue) {
    if (skipSync())
        return;
    const link = peekSyncLink();
    if (link) {
        if (linkQueuesWrites(link))
            void scheduleAfterEnqueue(link, enqueue());
        return;
    }
    // Before the link has loaded (first writes after launch): same decision once it has.
    void loadSyncLink().then((loaded) => {
        if (linkQueuesWrites(loaded) && !skipSync())
            return scheduleAfterEnqueue(loaded, enqueue());
        return undefined;
    });
}
export function notifyMoodEntryUpserted(entry) {
    enqueueWhenLinked({ kind: 'mood_upsert', entry });
}
/** Queue many entries in one outbox write (e.g. after "Sync journal notes" changes). */
export function notifyMoodEntriesUpserted(entries) {
    if (entries.length > 0)
        queueWhenLinked(() => enqueueSyncOperationsBatch(entries.map((entry) => ({ kind: 'mood_upsert', entry }))));
}
export function notifyMoodEntryDeleted(date) {
    enqueueWhenLinked({ kind: 'mood_delete', date, deletedAt: Date.now() });
}
/**
 * `removed`: the check-offs the user cleared in this change, each `{ date, habitId, at }`. Push
 * deletes only these from the cloud, never a row this device simply lacks (audit row 40).
 */
export function notifyHabitSelectionsChanged(selections, removed = []) {
    enqueueWhenLinked({ kind: 'habits_snapshot', selections, removed });
}
export function notifyTrackedHabitsChanged(habitIds) {
    enqueueWhenLinked({ kind: 'tracked_habits_snapshot', habitIds });
}
/**
 * `removedGoals` (`{ id, at }`) and `removedProgress` (`{ goalId, date, at }`): what the user
 * deleted in this change. Push deletes only these (audit row 40).
 */
export function notifyGoalsChanged(record, { removedGoals = [], removedProgress = [] } = {}) {
    enqueueWhenLinked({ kind: 'goals_snapshot', record, removedGoals, removedProgress });
}
export function notifySettingsChanged(settings) {
    enqueueWhenLinked({ kind: 'settings_snapshot', settings });
}
export function notifyTasksRecordChanged(record) {
    enqueueWhenLinked({ kind: 'tasks_snapshot', record });
}
export function notifyTaskDayChanged(date, items) {
    enqueueWhenLinked({ kind: 'task_day_snapshot', date, items });
}
export function notifyInsightsTimingChanged(payload) {
    enqueueWhenLinked({ kind: 'insights_timing_snapshot', payload });
}
/** @internal Jest */
export function resetSyncBridgeForTests() {
    queuedWithoutSession = false;
    if (debounceTimer) {
        clearTimeout(debounceTimer);
        debounceTimer = null;
    }
}

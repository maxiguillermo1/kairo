/**
 * @fileoverview Bridge from local storage writes to cloud sync outbox.
 * @module data/sync/syncBridge
 *
 * Storage modules call these helpers after successful local persistence.
 * Skipped during cloud pull to avoid feedback loops.
 */
import { isCloudPullActive, runSyncCycle } from '../../cloud/sync/syncEngine';
import { enqueueSyncOperation } from '../../cloud/sync/syncOutbox';
import { restoreAuthSession } from '../../cloud/auth/authService';
import { getCachedAuthSession, setCachedAuthSession } from '../../cloud/auth/authSessionCache';
import { isSupabaseConfigured } from '../../cloud/supabase/client';
let debounceTimer = null;
function skipSync() {
    return !isSupabaseConfigured() || isCloudPullActive();
}
async function resolveAuthSession() {
    const cached = getCachedAuthSession();
    if (cached)
        return cached;
    const session = await restoreAuthSession();
    if (session)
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
/**
 * The only path from a local write to the outbox. Nothing is queued without a signed-in session:
 * on sign-in, `enqueueFullLocalSnapshotForCloud` uploads everything written while signed out.
 */
function enqueueWhenSignedIn(op) {
    if (skipSync())
        return;
    void (async () => {
        const session = await resolveAuthSession();
        if (!session || skipSync())
            return;
        await enqueueSyncOperation(op);
        scheduleSync(session);
    })();
}
export function notifyMoodEntryUpserted(entry) {
    enqueueWhenSignedIn({ kind: 'mood_upsert', entry });
}
export function notifyMoodEntryDeleted(date) {
    enqueueWhenSignedIn({ kind: 'mood_delete', date });
}
export function notifyHabitSelectionsChanged(selections) {
    enqueueWhenSignedIn({ kind: 'habits_snapshot', selections });
}
export function notifyTrackedHabitsChanged(habitIds) {
    enqueueWhenSignedIn({ kind: 'tracked_habits_snapshot', habitIds });
}
export function notifyGoalsChanged(record) {
    enqueueWhenSignedIn({ kind: 'goals_snapshot', record });
}
export function notifySettingsChanged(settings) {
    enqueueWhenSignedIn({ kind: 'settings_snapshot', settings });
}
export function notifyTasksRecordChanged(record) {
    enqueueWhenSignedIn({ kind: 'tasks_snapshot', record });
}
export function notifyTaskDayChanged(date, items) {
    enqueueWhenSignedIn({ kind: 'task_day_snapshot', date, items });
}
export function notifyInsightsTimingChanged(payload) {
    enqueueWhenSignedIn({ kind: 'insights_timing_snapshot', payload });
}
/** @internal Jest */
export function resetSyncBridgeForTests() {
    if (debounceTimer) {
        clearTimeout(debounceTimer);
        debounceTimer = null;
    }
}

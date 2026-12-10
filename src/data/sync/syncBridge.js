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
import { habitKey } from '../../cloud/sync/habitMerge';
import { nextChangeTime } from './changeClock';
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
 * When this phone last changed each check-off (`date|habitId`) and reminder (item id), and deleted
 * each goal (goal id), in changes it queued for upload to the account `userId`. Pull treats these
 * like queued changes, which covers a change whose outbox write hasn't landed yet (audit rows 44 and
 * 46), and a first sign-in leaves them out of what it adds back (row 84). Only queued changes are
 * noted: one made while signed out never uploads, so it must not hold back the account's rows (audit
 * row 49). Sync starts only after the link has loaded, so a write from before then is noted in time.
 */
let noted = null;
function notesFor(link) {
    if (!noted || noted.userId !== link.userId)
        noted = { userId: link.userId, habit: new Map(), reminder: new Map(), goal: new Map() };
    return noted;
}
/**
 * The only path from a local write to the outbox. A write is queued while this device's data
 * belongs to an account (`linked`, or `needs_sign_in` after a revoked login), decided from the
 * in-memory sync link with no await, so ops enter the outbox in write order. Nothing is queued for
 * a device that was never linked or has signed out: on sign-in, `enqueueFullLocalSnapshotForCloud`
 * uploads everything written before.
 */
function enqueueWhenLinked(op, note) {
    queueWhenLinked(() => enqueueSyncOperation(op), note);
}
/** `note(notes)`, when given, records the change in the notes of the account it queues for. */
function queueWhenLinked(enqueue, note) {
    if (skipSync())
        return;
    const link = peekSyncLink();
    if (link) {
        if (linkQueuesWrites(link)) {
            note?.(notesFor(link));
            void scheduleAfterEnqueue(link, enqueue());
        }
        return;
    }
    // Before the link has loaded (first writes after launch): same decision once it has.
    void loadSyncLink().then((loaded) => {
        if (!linkQueuesWrites(loaded) || skipSync())
            return undefined;
        note?.(notesFor(loaded));
        return scheduleAfterEnqueue(loaded, enqueue());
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
/** `grade`: the grade the delete removed, `{ mood, createdAt, moodAt }` (row 71). */
export function notifyMoodEntryDeleted(date, grade) {
    enqueueWhenLinked({ kind: 'mood_delete', date, deletedAt: nextChangeTime(), ...(grade ? { grade } : {}) });
}
/** Each change sets or clears one check-off: `{ date, habitId, checked, at }` (SYNC_DESIGN.md §10). */
export function notifyHabitChanges(changes) {
    for (const change of changes)
        enqueueWhenLinked({ kind: 'habit_change', ...change }, (notes) => notes.habit.set(habitKey(change.date, change.habitId), change.at));
}
/** The list and when each habit was last switched, so the cloud keeps the newer switch per habit (row 76). */
export function notifyTrackedHabitsChanged({ ids, syncTimes }) {
    enqueueWhenLinked({ kind: 'tracked_habits_snapshot', habitIds: ids, syncTimes });
}
/**
 * `removedGoals` (`{ id, at }`): the goals the user deleted in this change. Push deletes only these
 * (audit row 40). A progress day leaves the cloud only with its goal (row 65).
 */
export function notifyGoalsChanged(record, { removedGoals = [] } = {}) {
    enqueueWhenLinked({ kind: 'goals_snapshot', record, removedGoals }, (notes) => {
        for (const { id, at } of removedGoals)
            notes.goal.set(id, at);
    });
}
/** Sync journal notes turned off here or in a pull: remove every note from the cloud (decision 20). */
export function notifyJournalNotesRemoved() {
    enqueueWhenLinked({ kind: 'notes_removal', at: nextChangeTime() });
}
/** Each change sets one shared setting: `{ key, value, at }` (SYNC_DESIGN.md §13, audit row 50). */
export function notifySettingChanges(changes) {
    for (const change of changes)
        enqueueWhenLinked({ kind: 'setting_change', ...change });
}
export function notifyTasksRecordChanged(record) {
    enqueueWhenLinked({ kind: 'tasks_snapshot', record });
}
/** Each change adds, edits or deletes one reminder: `{ itemId, date, item, deleted, at }` (SYNC_DESIGN.md §12). */
export function notifyReminderChanges(changes) {
    for (const change of changes)
        enqueueWhenLinked({ kind: 'reminder_change', ...change }, (notes) => notes.reminder.set(change.itemId, change.at));
}
/** Merges read these under the storage write lock: `kind` is `'habit'`, `'reminder'` or `'goal'`. */
export function queuedChangeTimes(kind) {
    return noted && peekSyncLink()?.userId === noted.userId ? new Map(noted[kind]) : new Map();
}
/** A wiped device (sign-out, deleted entries) starts over: its notes were about data it no longer holds. */
export function forgetQueuedChangeTimes(kind) {
    noted?.[kind].clear();
}
export function notifyInsightsTimingChanged(payload) {
    enqueueWhenLinked({ kind: 'insights_timing_snapshot', payload });
}
/** @internal Jest */
export function resetSyncBridgeForTests() {
    queuedWithoutSession = false;
    noted = null;
    if (debounceTimer) {
        clearTimeout(debounceTimer);
        debounceTimer = null;
    }
}

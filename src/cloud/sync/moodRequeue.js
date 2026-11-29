/**
 * @fileoverview One-time re-queue of every local mood entry (audit row 34).
 * @module cloud/sync/moodRequeue
 *
 * From 9d576d7 (2026-07-31) until the reconcile fix, every mood op queued after sign-in was dropped
 * before push, so the cloud can lack edits the device has. Queueing each local entry once lets the
 * normal pull, reconcile and push decide: an entry the cloud has a newer copy of is still dropped.
 * Moods only: habits and goals still push through a delete-all snapshot (audit row 11).
 */
import { storage } from '../../data/storage/asyncStorage';
import { enqueueSyncOperationsBatch } from './syncOutbox';

export const MOOD_REQUEUE_FLAG_KEY = 'kairo.sync.moodRequeue.v1';

/**
 * Idempotent: the outbox keeps one op per date, so a crash before the flag is written only
 * queues the same entries again on the next sync.
 * @param {{ getLocalMoodEntries: () => Promise<Record<string, object | undefined>> }} applier
 */
export async function requeueLocalMoodsOnce(applier) {
    if ((await storage.getItem(MOOD_REQUEUE_FLAG_KEY)) === '1')
        return;
    const entries = await applier.getLocalMoodEntries();
    const ops = Object.values(entries)
        .filter(Boolean)
        .map((entry) => ({ kind: 'mood_upsert', entry }));
    await enqueueSyncOperationsBatch(ops);
    await storage.setItem(MOOD_REQUEUE_FLAG_KEY, '1');
}

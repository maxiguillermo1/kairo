/**
 * @fileoverview One-time re-queue of local mood entries (audit row 34). Before the reconcile fix,
 * every mood op queued after sign-in was dropped, so the cloud may lack edits the device has.
 */
import { requeueLocalMoodsOnce, MOOD_REQUEUE_FLAG_KEY } from './moodRequeue';
import { clearOutbox, peekOutbox, resetSyncOutboxForTests } from './syncOutbox';

function getAsyncStorage() {
    const mod = require('@react-native-async-storage/async-storage');
    return mod?.default ?? mod;
}

const entries = {
    '2026-07-31': { date: '2026-07-31', mood: 'B', note: 'a', createdAt: 1, updatedAt: 2 },
    '2026-11-27': { date: '2026-11-27', mood: 'A', note: 'b', createdAt: 3, updatedAt: 4 },
};
const applier = { getLocalMoodEntries: jest.fn(async () => entries) };

describe('requeueLocalMoodsOnce', () => {
    beforeEach(async () => {
        resetSyncOutboxForTests();
        await getAsyncStorage().clear();
        await clearOutbox();
        applier.getLocalMoodEntries.mockClear();
    });

    it('queues every local mood entry and sets the flag', async () => {
        await requeueLocalMoodsOnce(applier);
        const ops = await peekOutbox();
        expect(ops.map((op) => [op.kind, op.entry.date]).sort()).toEqual([
            ['mood_upsert', '2026-07-31'],
            ['mood_upsert', '2026-11-27'],
        ]);
        expect(await getAsyncStorage().getItem(MOOD_REQUEUE_FLAG_KEY)).toBe('1');
    });

    it('does nothing once the flag is set', async () => {
        await requeueLocalMoodsOnce(applier);
        await clearOutbox();
        await requeueLocalMoodsOnce(applier);
        expect(await peekOutbox()).toHaveLength(0);
        expect(applier.getLocalMoodEntries).toHaveBeenCalledTimes(1);
    });

    it('leaves the flag unset when queueing fails, so the next sync retries', async () => {
        const failing = { getLocalMoodEntries: async () => { throw new Error('disk'); } };
        await expect(requeueLocalMoodsOnce(failing)).rejects.toThrow('disk');
        expect(await getAsyncStorage().getItem(MOOD_REQUEUE_FLAG_KEY)).toBeNull();
    });
});

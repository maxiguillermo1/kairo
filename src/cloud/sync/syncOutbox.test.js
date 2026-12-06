/**
 * @fileoverview Sync outbox coalescing tests.
 */
import { enqueueSyncOperation, enqueueSyncOperationsBatch, peekOutbox, resetSyncOutboxForTests, clearOutbox } from './syncOutbox';
function getAsyncStorage() {
    const mod = require('@react-native-async-storage/async-storage');
    return mod?.default ?? mod;
}
describe('syncOutbox', () => {
    beforeEach(async () => {
        resetSyncOutboxForTests();
        await getAsyncStorage().clear();
        await clearOutbox();
    });
    it('coalesces mood upserts for the same date', async () => {
        await enqueueSyncOperation({
            kind: 'mood_upsert',
            entry: { date: '2026-05-01', mood: 'A', note: 'a', createdAt: 1, updatedAt: 1 },
        });
        await enqueueSyncOperation({
            kind: 'mood_upsert',
            entry: { date: '2026-05-01', mood: 'B', note: 'b', createdAt: 1, updatedAt: 2 },
        });
        const ops = await peekOutbox();
        const moodOps = ops.filter((o) => o.kind === 'mood_upsert');
        expect(moodOps).toHaveLength(1);
        expect(moodOps[0].kind === 'mood_upsert' && moodOps[0].entry.note).toBe('b');
    });
    // Row 40: push deletes only explicit removals, so a newer snapshot keeps the older one's.
    it("keeps an older habits snapshot's removals when a newer one replaces it", async () => {
        await enqueueSyncOperation({ kind: 'habits_snapshot', selections: { '2026-05-02': ['workout'] }, removed: [{ date: '2026-05-01', habitId: 'workout', at: 1 }] });
        await enqueueSyncOperation({ kind: 'habits_snapshot', selections: {}, removed: [{ date: '2026-05-02', habitId: 'workout', at: 2 }] });
        const ops = await peekOutbox();
        expect(ops).toHaveLength(1);
        expect(ops[0].removed.map((r) => r.date).sort()).toEqual(['2026-05-01', '2026-05-02']);
    });
    it('drops a removal once the check-off is back', async () => {
        await enqueueSyncOperation({ kind: 'habits_snapshot', selections: {}, removed: [{ date: '2026-05-01', habitId: 'workout', at: 1 }] });
        await enqueueSyncOperation({ kind: 'habits_snapshot', selections: { '2026-05-01': ['workout'] }, removed: [] });
        const [op] = await peekOutbox();
        expect(op.removed).toEqual([]);
    });
    it('keeps removed goals and progress days across goals snapshots, unless they are back', async () => {
        await enqueueSyncOperation({
            kind: 'goals_snapshot',
            record: { goalsById: { g1: { id: 'g1', history: [] } } },
            removedGoals: [{ id: 'g2', at: 1 }],
            removedProgress: [{ goalId: 'g1', date: '2026-05-01', at: 1 }],
        });
        await enqueueSyncOperation({
            kind: 'goals_snapshot',
            record: { goalsById: { g1: { id: 'g1', history: [{ date: '2026-05-01' }] } } },
            removedGoals: [],
            removedProgress: [],
        });
        const [op] = await peekOutbox();
        expect(op.removedGoals).toEqual([{ id: 'g2', at: 1 }]);
        expect(op.removedProgress).toEqual([]);
    });
    it('persists a batch with one disk write', async () => {
        const storage = getAsyncStorage();
        const setItemMock = storage.setItem;
        const callsBefore = setItemMock.mock.calls.length;
        await enqueueSyncOperationsBatch([
            { kind: 'mood_upsert', entry: { date: '2026-05-01', mood: 'A', note: 'a', createdAt: 1, updatedAt: 1 } },
            { kind: 'mood_upsert', entry: { date: '2026-05-02', mood: 'B', note: 'b', createdAt: 1, updatedAt: 1 } },
            { kind: 'settings_snapshot', settings: { version: 1 } },
        ]);
        const ops = await peekOutbox();
        expect(ops).toHaveLength(3);
        expect(setItemMock.mock.calls.length - callsBefore).toBe(1);
    });
});

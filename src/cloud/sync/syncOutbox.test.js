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
    // Decision 20: a delete clears the day's note as of its time. A save queued after it that didn't
    // change the note replaces the delete but keeps that clearing, and so does a copy of it queued again.
    it('a save queued after a delete of the same day keeps the clearing of the note', async () => {
        const date = '2026-05-03';
        await enqueueSyncOperation({ kind: 'mood_delete', date, deletedAt: 20 });
        await enqueueSyncOperation({ kind: 'mood_upsert', entry: { date, mood: 'A', note: '', createdAt: 30, updatedAt: 30, noteAt: 0 } });
        await enqueueSyncOperation({ kind: 'mood_upsert', entry: { date, mood: 'B', note: '', createdAt: 30, updatedAt: 40, noteAt: 0 } });
        expect((await peekOutbox()).map((op) => op.entry)).toEqual([{ date, mood: 'B', note: '', createdAt: 30, updatedAt: 40, noteAt: 20 }]);
        await enqueueSyncOperation({ kind: 'mood_upsert', entry: { date, mood: 'B', note: 'new words', createdAt: 30, updatedAt: 50, noteAt: 50 } });
        expect((await peekOutbox()).map((op) => op.entry.note)).toEqual(['new words']);
    });
    // Row 85: a delete carries the grade it removed (row 71). A save queued after it with an older grade
    // time, such as a note saved from an editor opened before the delete, keeps that grade, as the cloud
    // would had both gone up. A grade at least as new in the later save stays.
    it('a save queued after a delete keeps the grade the delete removed when that is newer', async () => {
        const date = '2026-05-04';
        const grade = { mood: 'F', createdAt: 5, moodAt: 10 };
        const later = (mood, moodAt) => ({ kind: 'mood_upsert', entry: { date, mood, note: 'long day', createdAt: 30, updatedAt: 30, noteAt: 30, moodAt } });
        await enqueueSyncOperation({ kind: 'mood_delete', date, deletedAt: 20, grade });
        await enqueueSyncOperation(later('B', 1));
        expect((await peekOutbox()).map((op) => op.entry)).toEqual([{ ...later('F', 10).entry }]);
        await clearOutbox();
        await enqueueSyncOperation({ kind: 'mood_delete', date, deletedAt: 20, grade });
        await enqueueSyncOperation(later('B', 10));
        expect((await peekOutbox()).map((op) => op.entry.mood)).toEqual(['B']);
        await clearOutbox();
        await enqueueSyncOperation({ kind: 'mood_upsert', entry: { date, mood: 'A', note: '', createdAt: 5, updatedAt: 12, noteAt: 0, moodAt: 12 } });
        await enqueueSyncOperation(later('B', 1));
        expect((await peekOutbox()).map((op) => [op.entry.mood, op.entry.moodAt])).toEqual([['A', 12]]);
    });

    // Row 44: habits queue one change per check-off, and the latest change to each one stays.
    it('keeps only the latest change to each check-off, and changes to different ones apart', async () => {
        await enqueueSyncOperation({ kind: 'habit_change', date: '2026-05-01', habitId: 'workout', checked: true, at: 1 });
        await enqueueSyncOperation({ kind: 'habit_change', date: '2026-05-02', habitId: 'workout', checked: true, at: 2 });
        await enqueueSyncOperation({ kind: 'habit_change', date: '2026-05-01', habitId: 'workout', checked: false, at: 3 });
        const ops = await peekOutbox();
        expect(ops.map(({ date, checked, at }) => ({ date, checked, at }))).toEqual([
            { date: '2026-05-01', checked: false, at: 3 },
            { date: '2026-05-02', checked: true, at: 2 },
        ]);
    });
    it('keeps a queued change that is newer than one enqueued after it', async () => {
        await enqueueSyncOperation({ kind: 'habit_change', date: '2026-05-01', habitId: 'workout', checked: false, at: 5 });
        await enqueueSyncOperation({ kind: 'habit_change', date: '2026-05-01', habitId: 'workout', checked: true, at: 4 });
        const [op] = await peekOutbox();
        expect(op).toMatchObject({ checked: false, at: 5 });
    });
    it('keeps removed goals across goals snapshots, unless they are back', async () => {
        await enqueueSyncOperation({
            kind: 'goals_snapshot',
            record: { goalsById: { g1: { id: 'g1', history: [] } } },
            removedGoals: [{ id: 'g2', at: 1 }, { id: 'g3', at: 1 }],
        });
        await enqueueSyncOperation({
            kind: 'goals_snapshot',
            record: { goalsById: { g1: { id: 'g1', history: [] }, g3: { id: 'g3', history: [] } } },
            removedGoals: [],
        });
        const [op] = await peekOutbox();
        expect(op.removedGoals).toEqual([{ id: 'g2', at: 1 }]);
    });
    it('persists a batch with one disk write', async () => {
        const storage = getAsyncStorage();
        const setItemMock = storage.setItem;
        const callsBefore = setItemMock.mock.calls.length;
        await enqueueSyncOperationsBatch([
            { kind: 'mood_upsert', entry: { date: '2026-05-01', mood: 'A', note: 'a', createdAt: 1, updatedAt: 1 } },
            { kind: 'mood_upsert', entry: { date: '2026-05-02', mood: 'B', note: 'b', createdAt: 1, updatedAt: 1 } },
            { kind: 'setting_change', key: 'appearance', value: 'dark', at: 1 },
        ]);
        const ops = await peekOutbox();
        expect(ops).toHaveLength(3);
        expect(setItemMock.mock.calls.length - callsBefore).toBe(1);
    });
    // Row 50: one queued change per setting, the newest.
    it('keeps the newest queued change of each setting', async () => {
        await enqueueSyncOperationsBatch([
            { kind: 'setting_change', key: 'appearance', value: 'dark', at: 20 },
            { kind: 'setting_change', key: 'appearance', value: 'light', at: 10 },
            { kind: 'setting_change', key: 'habitsEnabled', value: true, at: 5 },
        ]);
        expect((await peekOutbox()).map((op) => `${op.key} ${op.value}`)).toEqual(['appearance dark', 'habitsEnabled true']);
    });
});

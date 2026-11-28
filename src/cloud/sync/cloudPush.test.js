/**
 * @fileoverview cloudPush integration tests (destructive snapshots + outbox drain).
 */
import { pushOutboxToCloud } from './cloudPush';
import { enqueueSyncOperationsBatch, peekOutbox, resetSyncOutboxForTests, clearOutbox } from './syncOutbox';
const mockDelete = jest.fn();
const mockEq = jest.fn();
const mockInsert = jest.fn();
const mockUpsert = jest.fn();
mockDelete.mockReturnValue({ eq: mockEq });
mockEq.mockResolvedValue({ error: null });
mockInsert.mockResolvedValue({ error: null });
mockUpsert.mockResolvedValue({ error: null });
const mockFrom = jest.fn((table) => {
    if (table === 'habit_selections') {
        return { delete: mockDelete, insert: mockInsert };
    }
    if (table === 'goals' || table === 'goal_progress') {
        return { delete: mockDelete, insert: mockInsert };
    }
    return { upsert: mockUpsert };
});
jest.mock('../supabase/client', () => ({
    getSupabaseClient: () => ({ from: mockFrom }),
}));
function getAsyncStorage() {
    const mod = require('@react-native-async-storage/async-storage');
    return mod?.default ?? mod;
}
describe('pushOutboxToCloud', () => {
    beforeEach(async () => {
        resetSyncOutboxForTests();
        await getAsyncStorage().clear();
        await clearOutbox();
        jest.clearAllMocks();
        mockEq.mockResolvedValue({ error: null });
        mockInsert.mockResolvedValue({ error: null });
        mockUpsert.mockResolvedValue({ error: null });
    });
    it('habits_snapshot delete-all then insert (destructive domain sync)', async () => {
        await enqueueSyncOperationsBatch([
            {
                kind: 'habits_snapshot',
                selections: { '2026-05-01': ['workout'] },
            },
        ]);
        const result = await pushOutboxToCloud({ id: 'user-1' });
        expect(result.pushed).toBe(1);
        expect(result.remaining).toBe(0);
        expect(mockFrom).toHaveBeenCalledWith('habit_selections');
        expect(mockDelete).toHaveBeenCalled();
        expect(mockEq).toHaveBeenCalledWith('user_id', 'user-1');
        expect(mockInsert).toHaveBeenCalled();
        expect(await peekOutbox()).toHaveLength(0);
    });
    it('goals_snapshot delete-all goals and progress before insert', async () => {
        await enqueueSyncOperationsBatch([
            {
                kind: 'goals_snapshot',
                record: {
                    version: 2,
                    goalsById: {
                        g1: {
                            id: 'g1',
                            title: 'Run',
                            createdAt: 1,
                            updatedAt: 2,
                            history: [],
                        },
                    },
                },
            },
        ]);
        await pushOutboxToCloud({ id: 'user-1' });
        expect(mockFrom).toHaveBeenCalledWith('goal_progress');
        expect(mockFrom).toHaveBeenCalledWith('goals');
        expect(mockDelete).toHaveBeenCalledTimes(2);
        expect(mockInsert).toHaveBeenCalled();
    });
    it('empty goals_snapshot deletes remote goals without insert', async () => {
        await enqueueSyncOperationsBatch([
            {
                kind: 'goals_snapshot',
                record: { version: 2, goalsById: {} },
            },
        ]);
        await pushOutboxToCloud({ id: 'user-1' });
        expect(mockDelete).toHaveBeenCalledTimes(2);
        expect(mockInsert).not.toHaveBeenCalled();
    });
    it('mood_upsert uses upsert only (non-destructive)', async () => {
        await enqueueSyncOperationsBatch([
            {
                kind: 'mood_upsert',
                entry: { date: '2026-05-01', mood: 'A', note: '', createdAt: 1, updatedAt: 1 },
            },
        ]);
        await pushOutboxToCloud({ id: 'user-1' });
        expect(mockUpsert).toHaveBeenCalled();
        expect(mockDelete).not.toHaveBeenCalled();
    });
    it('retains failed ops in outbox', async () => {
        mockUpsert.mockResolvedValueOnce({ error: { message: 'network down' } });
        await enqueueSyncOperationsBatch([
            {
                kind: 'mood_upsert',
                entry: { date: '2026-05-01', mood: 'A', note: '', createdAt: 1, updatedAt: 1 },
            },
        ]);
        const result = await pushOutboxToCloud({ id: 'user-1' });
        expect(result.pushed).toBe(0);
        expect(result.remaining).toBe(1);
        expect(await peekOutbox()).toHaveLength(1);
    });
    describe('ops enqueued while a push is in flight', () => {
        function holdFirstUpsert() {
            let release;
            const gate = new Promise((resolve) => {
                release = resolve;
            });
            let started;
            const startedP = new Promise((resolve) => {
                started = resolve;
            });
            mockUpsert.mockImplementationOnce(async () => {
                started();
                await gate;
                return { error: null };
            });
            return { release: () => release(), started: startedP };
        }
        const mood = (date, note, updatedAt) => ({
            kind: 'mood_upsert',
            entry: { date, mood: 'B', note, createdAt: 1, updatedAt },
        });
        it('keeps an edit to another day that was queued mid-push', async () => {
            await enqueueSyncOperationsBatch([mood('2026-11-01', 'first', 1)]);
            const hold = holdFirstUpsert();
            const push = pushOutboxToCloud({ id: 'user-1' });
            await hold.started;
            await enqueueSyncOperationsBatch([mood('2026-11-02', 'queued mid-push', 2)]);
            hold.release();
            await push;
            const left = await peekOutbox();
            expect(left.map((op) => op.entry.date)).toEqual(['2026-11-02']);
        });
        it('keeps a newer edit to the same day that was queued mid-push', async () => {
            await enqueueSyncOperationsBatch([mood('2026-11-01', 'old', 1)]);
            const hold = holdFirstUpsert();
            const push = pushOutboxToCloud({ id: 'user-1' });
            await hold.started;
            await enqueueSyncOperationsBatch([mood('2026-11-01', 'newer', 2)]);
            hold.release();
            await push;
            const left = await peekOutbox();
            expect(left.map((op) => op.entry.note)).toEqual(['newer']);
        });
    });
});

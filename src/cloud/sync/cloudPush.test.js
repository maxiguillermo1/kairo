/**
 * @fileoverview cloudPush integration tests (per-row snapshots + outbox drain).
 */
import { pushOutboxToCloud } from './cloudPush';
import { enqueueSyncOperationsBatch, peekOutbox, resetSyncOutboxForTests, clearOutbox } from './syncOutbox';
const mockInsert = jest.fn();
const mockUpsert = jest.fn();
/** Each delete() records its filters; `mockDeleteResult` decides its outcome. */
const mockDeletes = [];
const mockDeleteResult = jest.fn();
/** Rows a select() returns, by table. */
const mockCloudRows = {};
const mockDelete = jest.fn((table) => {
    const filters = {};
    mockDeletes.push({ table, filters });
    const chain = {
        eq: (k, v) => ((filters[k] = v), chain),
        in: (k, v) => ((filters[k] = [...v]), chain),
        lt: (k, v) => ((filters[`${k}<`] = v), chain),
        select: () => chain,
        then: (ok, bad) => Promise.resolve(mockDeleteResult(table, filters)).then(ok, bad),
    };
    return chain;
});
/** Reads go through the shared PostgREST fake, over this file's fixtures, all owned by user-1. */
const mockReads = require('./testing/fakePostgrest').createFakePostgrest();
const mockFrom = jest.fn((table) => ({
    upsert: mockUpsert,
    insert: mockInsert,
    delete: () => mockDelete(table),
    select: (columns, options) => {
        mockReads.tables[table] = (mockCloudRows[table] ?? []).map((row) => ({ user_id: 'user-1', ...row }));
        return mockReads.client.from(table).select(columns, options);
    },
}));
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
        mockDeletes.length = 0;
        for (const k of Object.keys(mockCloudRows))
            delete mockCloudRows[k];
        // A returning delete (`.select()`) reports one deleted row unless a test says otherwise.
        mockDeleteResult.mockReturnValue({ error: null, data: [{ id: 'deleted' }] });
        mockInsert.mockResolvedValue({ error: null });
        mockUpsert.mockResolvedValue({ error: null });
    });
    // Row 11: no delete-all. Upsert what the device has, delete only what it no longer has.
    it('habits_snapshot upserts new selections and deletes only removed ones', async () => {
        mockCloudRows.habit_selections = [
            { date: '2026-05-01', habit_id: 'workout' },
            { date: '2026-05-02', habit_id: 'workout' },
        ];
        await enqueueSyncOperationsBatch([{
                kind: 'habits_snapshot',
                selections: { '2026-05-01': ['workout'], '2026-05-03': ['workout'] },
                removed: [{ date: '2026-05-02', habitId: 'workout', at: 5 }],
            }]);
        const result = await pushOutboxToCloud({ id: 'user-1' });
        expect(result).toMatchObject({ pushed: 1, remaining: 0 });
        expect(mockUpsert).toHaveBeenCalledWith([expect.objectContaining({ user_id: 'user-1', date: '2026-05-03', habit_id: 'workout' })], { onConflict: 'user_id,date,habit_id' });
        expect(mockDeletes).toEqual([{ table: 'habit_selections', filters: { user_id: 'user-1', date: '2026-05-02', habit_id: 'workout', 'updated_at_ms<': 5 } }]);
        expect(mockInsert).not.toHaveBeenCalled();
    });
    it('a failed delete keeps the habits op queued for retry', async () => {
        mockCloudRows.habit_selections = [{ date: '2026-05-02', habit_id: 'workout' }];
        mockDeleteResult.mockReturnValueOnce({ error: { message: 'network down' } });
        await enqueueSyncOperationsBatch([{ kind: 'habits_snapshot', selections: {}, removed: [{ date: '2026-05-02', habitId: 'workout', at: 5 }] }]);
        const result = await pushOutboxToCloud({ id: 'user-1' });
        expect(result.remaining).toBe(1);
        expect(await peekOutbox()).toHaveLength(1);
    });
    it('goals_snapshot upserts goals and deletes only goals removed on the device', async () => {
        mockCloudRows.goals = [{ id: 'g1' }, { id: 'g2' }];
        await enqueueSyncOperationsBatch([
            {
                kind: 'goals_snapshot',
                record: { version: 2, goalsById: { g1: { id: 'g1', title: 'Run', createdAt: 1, updatedAt: 2, history: [] } } },
                removedGoals: [{ id: 'g2', at: 5 }],
            },
        ]);
        await pushOutboxToCloud({ id: 'user-1' });
        expect(mockUpsert).toHaveBeenCalledWith([expect.objectContaining({ id: 'g1', deleted_at: null })], { onConflict: 'user_id,id' });
        expect(mockDeletes).toEqual([
            { table: 'goals', filters: { user_id: 'user-1', id: 'g2', 'updated_at_ms<': 5 } },
            { table: 'goal_progress', filters: { user_id: 'user-1', goal_id: 'g2' } },
        ]);
    });
    it('an empty goals_snapshot deletes only the goals it removed, with no upsert', async () => {
        mockCloudRows.goals = [{ id: 'g1' }];
        await enqueueSyncOperationsBatch([{ kind: 'goals_snapshot', record: { version: 2, goalsById: {} }, removedGoals: [{ id: 'g1', at: 5 }] }]);
        await pushOutboxToCloud({ id: 'user-1' });
        expect(mockUpsert).not.toHaveBeenCalled();
        expect(mockDeletes.map((d) => d.table)).toEqual(['goals', 'goal_progress']);
    });
    // Row 40: a row this device doesn't have came from another device. Push never deletes it.
    it('habits_snapshot leaves a cloud check-off it never removed', async () => {
        mockCloudRows.habit_selections = [{ date: '2026-05-02', habit_id: 'read_book' }];
        await enqueueSyncOperationsBatch([{ kind: 'habits_snapshot', selections: { '2026-05-01': ['workout'] } }]);
        await pushOutboxToCloud({ id: 'user-1' });
        expect(mockDeletes).toEqual([]);
    });
    it('goals_snapshot leaves a goal another device added', async () => {
        mockCloudRows.goals = [{ id: 'g1' }, { id: 'g2' }];
        await enqueueSyncOperationsBatch([{ kind: 'goals_snapshot', record: { version: 2, goalsById: { g1: { id: 'g1', title: 'Run', createdAt: 1, updatedAt: 2, history: [] } } } }]);
        await pushOutboxToCloud({ id: 'user-1' });
        expect(mockDeletes).toEqual([]);
    });
    it('a deleted goal that another device changed later keeps its progress', async () => {
        mockCloudRows.goals = [{ id: 'g2' }];
        mockDeleteResult.mockReturnValueOnce({ error: null, data: [] });
        await enqueueSyncOperationsBatch([{ kind: 'goals_snapshot', record: { version: 2, goalsById: {} }, removedGoals: [{ id: 'g2', at: 5 }] }]);
        await pushOutboxToCloud({ id: 'user-1' });
        expect(mockDeletes.map((d) => d.table)).toEqual(['goals']);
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

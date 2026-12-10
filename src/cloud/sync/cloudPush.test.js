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
const mockRpc = jest.fn(async () => ({ data: null, error: null }));
jest.mock('../supabase/client', () => ({
    getSupabaseClient: () => ({ from: mockFrom, rpc: mockRpc }),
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
    // Row 44: each check-off change is a row with its own time; a cleared one is a tombstone.
    it('habit changes upload as rows with their times, a cleared one as a tombstone, in one request', async () => {
        await enqueueSyncOperationsBatch([
            { kind: 'habit_change', date: '2026-05-01', habitId: 'workout', checked: true, at: 10 },
            { kind: 'habit_change', date: '2026-05-02', habitId: 'workout', checked: false, at: 20 },
        ]);
        const result = await pushOutboxToCloud({ id: 'user-1' });
        expect(result.remaining).toBe(0);
        expect(mockUpsert).toHaveBeenCalledTimes(1);
        expect(mockUpsert).toHaveBeenCalledWith([
            { user_id: 'user-1', date: '2026-05-01', habit_id: 'workout', updated_at_ms: 10, deleted_at: null },
            { user_id: 'user-1', date: '2026-05-02', habit_id: 'workout', updated_at_ms: 20, deleted_at: new Date(20).toISOString() },
        ], { onConflict: 'user_id,date,habit_id' });
        expect(mockDeletes).toEqual([]);
    });
    // Row 50: each setting change is a row stamped with the time the setting changed, not the upload.
    it('setting changes upload as rows with the time each setting changed', async () => {
        await enqueueSyncOperationsBatch([
            { kind: 'setting_change', key: 'appearance', value: 'dark', at: 10 },
            { kind: 'setting_change', key: 'todayExtensionsOrder', value: ['todo', 'habits', 'goals'], at: 20 },
        ]);
        const result = await pushOutboxToCloud({ id: 'user-1' });
        expect(result.remaining).toBe(0);
        expect(mockUpsert).toHaveBeenCalledWith([
            { user_id: 'user-1', key: 'appearance', value_json: 'dark', updated_at_ms: 10 },
            { user_id: 'user-1', key: 'todayExtensionsOrder', value_json: ['todo', 'habits', 'goals'], updated_at_ms: 20 },
        ], { onConflict: 'user_id,key' });
    });
    // Row 76: the tracked list uploads with when each habit was last switched. One queued by a build
    // from before has no times, and leaves the column out, so the stored times stay.
    it('a tracked list uploads with its switch times, and one queued without them leaves them out', async () => {
        await enqueueSyncOperationsBatch([{ kind: 'tracked_habits_snapshot', habitIds: ['workout'], syncTimes: { meditate: 30 } }]);
        await pushOutboxToCloud({ id: 'user-1' });
        expect(mockUpsert).toHaveBeenLastCalledWith({ user_id: 'user-1', habit_ids: ['workout'], habit_times: { meditate: 30 }, updated_at_ms: expect.any(Number) }, { onConflict: 'user_id' });
        await enqueueSyncOperationsBatch([{ kind: 'tracked_habits_snapshot', habitIds: ['meditate'] }]);
        await pushOutboxToCloud({ id: 'user-1' });
        expect(mockUpsert).toHaveBeenLastCalledWith({ user_id: 'user-1', habit_ids: ['meditate'], updated_at_ms: expect.any(Number) }, { onConflict: 'user_id' });
    });
    it('a failed habit upload keeps every habit change queued for retry', async () => {
        mockUpsert.mockResolvedValueOnce({ error: { message: 'network down' } });
        await enqueueSyncOperationsBatch([
            { kind: 'habit_change', date: '2026-05-01', habitId: 'workout', checked: true, at: 10 },
            { kind: 'habit_change', date: '2026-05-02', habitId: 'workout', checked: false, at: 20 },
        ]);
        const result = await pushOutboxToCloud({ id: 'user-1' });
        expect(result.remaining).toBe(2);
        expect(await peekOutbox()).toHaveLength(2);
    });
    it('a first sign-in with many check-offs uploads them 500 rows a request', async () => {
        const { toLocalDayKey } = require('../../lib/utils/date');
        await enqueueSyncOperationsBatch(Array.from({ length: 501 }, (_, i) => ({
            kind: 'habit_change', date: toLocalDayKey(new Date(2020, 0, 1 + i)), habitId: 'workout', checked: true, at: i + 1,
        })));
        await pushOutboxToCloud({ id: 'user-1' });
        expect(mockUpsert.mock.calls.map(([rows]) => rows.length)).toEqual([500, 1]);
    });
    // Row 45: a goal deleted on the device uploads as a tombstone; nothing is deleted from the cloud.
    it('goals_snapshot upserts goals and a tombstone for each goal removed on the device', async () => {
        await enqueueSyncOperationsBatch([{
            kind: 'goals_snapshot',
            record: { version: 2, goalsById: { g1: { id: 'g1', title: 'Run', createdAt: 1, updatedAt: 2, history: [] } } },
            removedGoals: [{ id: 'g2', at: 5 }],
        }]);
        await pushOutboxToCloud({ id: 'user-1' });
        expect(mockUpsert).toHaveBeenCalledWith([expect.objectContaining({ id: 'g1', updated_at_ms: 2, deleted_at: null })], { onConflict: 'user_id,id' });
        expect(mockUpsert).toHaveBeenCalledWith([{ user_id: 'user-1', id: 'g2', payload_json: { id: 'g2' }, fields_at_ms: 0, updated_at_ms: 5, deleted_at: new Date(5).toISOString() }], { onConflict: 'user_id,id' });
        expect(mockDeletes).toEqual([]);
    });
    // Row 72: a goal uploads its fields' own time, which a log doesn't move, and a delete uploads the
    // fields it removed with their time, so the database keeps them for a later change that brings it back.
    it("a goal uploads its fields' own time, and a delete the fields it removed", async () => {
        await enqueueSyncOperationsBatch([{
            kind: 'goals_snapshot',
            record: { version: 2, goalsById: { g1: { id: 'g1', title: 'Run', createdAt: 1, updatedAt: 9, fieldsAt: 4, history: [] } } },
            removedGoals: [{ id: 'g2', at: 8, goal: { id: 'g2', title: 'Read', createdAt: 1, updatedAt: 7, fieldsAt: 6 } }],
        }]);
        await pushOutboxToCloud({ id: 'user-1' });
        const rows = Object.fromEntries(mockUpsert.mock.calls.flatMap(([rows]) => rows).filter((row) => row.payload_json).map((row) => [row.id, row]));
        expect(rows.g1).toMatchObject({ fields_at_ms: 4, updated_at_ms: 9, deleted_at: null });
        expect(rows.g2).toMatchObject({ payload_json: expect.objectContaining({ title: 'Read' }), fields_at_ms: 6, updated_at_ms: 8, deleted_at: new Date(8).toISOString() });
    });
    it('an empty goals_snapshot uploads only the tombstones of the goals it removed, and leaves their progress', async () => {
        await enqueueSyncOperationsBatch([{ kind: 'goals_snapshot', record: { version: 2, goalsById: {} }, removedGoals: [{ id: 'g1', at: 5 }] }]);
        await pushOutboxToCloud({ id: 'user-1' });
        expect(mockUpsert.mock.calls.map(([rows]) => rows.map((r) => [r.id, r.deleted_at]))).toEqual([[['g1', new Date(5).toISOString()]]]);
        expect(mockDeletes).toEqual([]);
    });
    // Row 40: a row this device doesn't have came from another device. Push never deletes it.
    // Gate 8: a push with no goal removed sends no tombstone request. A mutation scan on 2026-12-10
    // flipped the check with every test passing.
    it('a goals push with nothing removed sends no empty request', async () => {
        await enqueueSyncOperationsBatch([{
            kind: 'goals_snapshot',
            record: { version: 2, goalsById: { g1: { id: 'g1', title: 'Run', createdAt: 1, updatedAt: 2, history: [] } } },
            removedGoals: [],
        }]);
        await pushOutboxToCloud({ id: 'user-1' });
        expect(mockUpsert.mock.calls.map(([rows]) => rows.length)).toEqual([1]);
    });
    it('goals_snapshot leaves a goal another device added', async () => {
        mockCloudRows.goals = [{ id: 'g1' }, { id: 'g2' }];
        await enqueueSyncOperationsBatch([{ kind: 'goals_snapshot', record: { version: 2, goalsById: { g1: { id: 'g1', title: 'Run', createdAt: 1, updatedAt: 2, history: [] } } } }]);
        await pushOutboxToCloud({ id: 'user-1' });
        expect(mockDeletes).toEqual([]);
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
    // Row 71: a day uploads its grade's own time, and a delete uploads the grade it removed with that
    // grade's time, so the database keeps it for a later change that brings the day back.
    it("a saved day uploads its grade's own time, and a delete the grade it removed", async () => {
        await enqueueSyncOperationsBatch([
            { kind: 'mood_upsert', entry: { date: '2026-05-01', mood: 'A', note: '', createdAt: 1, updatedAt: 9, noteAt: 0, moodAt: 4 } },
            { kind: 'mood_delete', date: '2026-05-02', deletedAt: 8, grade: { mood: 'C', createdAt: 2, moodAt: 6 } },
            { kind: 'mood_delete', date: '2026-05-03', deletedAt: 7 },
        ]);
        await pushOutboxToCloud({ id: 'user-1' });
        const sent = Object.fromEntries(mockUpsert.mock.calls.flatMap(([rows]) => rows).map((row) => [row.date, row]));
        expect(sent['2026-05-01']).toMatchObject({ mood: 'A', mood_at_ms: 4, updated_at_ms: 9, deleted_at: null });
        expect(sent['2026-05-02']).toMatchObject({ mood: 'C', mood_at_ms: 6, created_at_ms: 2, updated_at_ms: 8, deleted_at: new Date(8).toISOString() });
        expect(sent['2026-05-03']).toMatchObject({ mood_at_ms: 0, updated_at_ms: 7, deleted_at: new Date(7).toISOString() });
    });
    // Row 74: a reminder's row carries when it last changed in a way that keeps it, not a reorder, and
    // its parts' times inside the item. A delete carries the reminder it removed.
    it("a reminder uploads its parts' times, a reorder doesn't move the row's time, and a delete carries the reminder", async () => {
        const reordered = { id: 'r1', title: 'Call', done: true, doneAt: 20, createdAt: 10, sortIndex: 1, orderAt: 50, reminderMinutes: null };
        const removed = { id: 'r2', title: 'Pay', done: false, createdAt: 10, sortIndex: 0, reminderMinutes: 540, remindAt: 30 };
        await enqueueSyncOperationsBatch([
            { kind: 'reminder_change', itemId: 'r1', date: '2026-05-01', item: reordered, deleted: false, at: 50 },
            { kind: 'reminder_change', itemId: 'r2', date: '2026-05-01', item: removed, deleted: true, at: 60 },
        ]);
        await pushOutboxToCloud({ id: 'user-1' });
        const rows = Object.fromEntries(mockUpsert.mock.calls.flatMap(([rows]) => rows).filter((row) => row.item_json).map((row) => [row.id, row]));
        expect(rows.r1).toMatchObject({ item_json: reordered, updated_at_ms: 20, deleted_at: null });
        expect(rows.r2).toMatchObject({ item_json: removed, updated_at_ms: 60, deleted_at: new Date(60).toISOString() });
    });
    // Decision 20: a note uploads with its own time while note sync is on. While it is off, note text
    // stays on the phone, but an empty note, which has none, still goes.
    describe('journal notes', () => {
        const notePolicy = require('./notePolicy');
        const setOn = (on) => notePolicy.registerJournalNotePolicy(async () => on);
        afterEach(() => notePolicy.registerJournalNotePolicy(null));
        const queue = (note, noteAt) => enqueueSyncOperationsBatch([{ kind: 'mood_upsert', entry: { date: '2026-05-01', mood: 'A', note, createdAt: 1, updatedAt: 5, noteAt } }]);
        const sent = () => mockUpsert.mock.calls.flatMap(([rows]) => rows);
        it('with note sync on, a note uploads with the time it last changed', async () => {
            setOn(true);
            await queue('mine', 3);
            await pushOutboxToCloud({ id: 'user-1' });
            expect(sent()).toEqual([expect.objectContaining({ note: 'mine', note_at_ms: 3, updated_at_ms: 5 })]);
        });
        it('with note sync off, note text stays on the phone and an empty note still goes', async () => {
            setOn(false);
            await queue('mine', 3);
            await pushOutboxToCloud({ id: 'user-1' });
            await queue('', 4);
            await pushOutboxToCloud({ id: 'user-1' });
            const [withText, empty] = sent();
            expect(withText).not.toHaveProperty('note');
            expect(withText).not.toHaveProperty('note_at_ms');
            expect(empty).toMatchObject({ note: '', note_at_ms: 4 });
        });
        it('a removal of every note runs only while note sync is still off, and leaves the outbox either way', async () => {
            setOn(true);
            await enqueueSyncOperationsBatch([{ kind: 'notes_removal', at: 1 }]);
            await pushOutboxToCloud({ id: 'user-1' });
            expect(mockRpc).not.toHaveBeenCalled();
            expect(await peekOutbox()).toEqual([]);
            setOn(false);
            await enqueueSyncOperationsBatch([{ kind: 'notes_removal', at: 2 }]);
            await pushOutboxToCloud({ id: 'user-1' });
            expect(mockRpc.mock.calls).toEqual([['remove_journal_notes']]);
            expect(await peekOutbox()).toEqual([]);
        });
    });
    // Gate 8: a first sign-in queues every day a phone holds, and one request each was 3,650 for ten years.
    describe('mood days in batches', () => {
        const { toLocalDayKey } = require('../../lib/utils/date');
        const day = (i) => toLocalDayKey(new Date(2020, 0, 1 + i));
        /** 600 days: every other one with note text, the rest with an empty note, and one delete. */
        const queueDays = () => enqueueSyncOperationsBatch([
            ...Array.from({ length: 599 }, (_, i) => ({ kind: 'mood_upsert', entry: { date: day(i), mood: 'B', note: i % 2 ? 'words' : '', createdAt: 1, updatedAt: i + 1 } })),
            { kind: 'mood_delete', date: day(599), deletedAt: 700 },
        ]);
        const requests = () => mockUpsert.mock.calls.map(([rows]) => rows);
        const columns = (row) => Object.keys(row).sort().join(',');
        it('go 500 days to a request, rows with and without the note columns apart, and no note text while note sync is off', async () => {
            await queueDays();
            await pushOutboxToCloud({ id: 'user-1' });
            const sent = requests();
            expect(sent.every((rows) => Array.isArray(rows) && rows.every((row) => columns(row) === columns(rows[0])))).toBe(true);
            expect(sent.map((rows) => rows.length).sort((a, b) => a - b)).toEqual([49, 51, 250, 250]);
            expect(sent.flat().map((row) => row.date).sort()).toEqual(Array.from({ length: 600 }, (_, i) => day(i)).sort());
            expect(sent.flat().some((row) => row.note)).toBe(false);
            expect(sent.flat().find((row) => row.date === day(599))).toMatchObject({ deleted_at: new Date(700).toISOString(), note_at_ms: 700 });
            expect(await peekOutbox()).toEqual([]);
        });
        it('a request that fails keeps its days queued, and the others still go', async () => {
            await queueDays();
            mockUpsert.mockResolvedValueOnce({ error: { message: 'network down' } });
            const result = await pushOutboxToCloud({ id: 'user-1' });
            const [failed] = requests();
            expect(result.remaining).toBe(failed.length);
            expect((await peekOutbox()).map((op) => op.entry?.date ?? op.date).sort()).toEqual(failed.map((row) => row.date).sort());
        });
    });
    // Row 11, one op at a time: the snapshots upload alone, and one that fails stays queued (plant F1).
    it('retains a failed snapshot op in the outbox', async () => {
        mockUpsert.mockResolvedValueOnce({ error: { message: 'network down' } });
        await enqueueSyncOperationsBatch([{ kind: 'tracked_habits_snapshot', habitIds: ['water'] }]);
        const result = await pushOutboxToCloud({ id: 'user-1' });
        expect(result.pushed).toBe(0);
        expect(result.remaining).toBe(1);
        expect(await peekOutbox()).toEqual([expect.objectContaining({ kind: 'tracked_habits_snapshot' })]);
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

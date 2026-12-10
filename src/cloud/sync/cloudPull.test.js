/**
 * @fileoverview cloudPull integration tests (Supabase mock + applier).
 */
import { pullCloudDataToLocal } from './cloudPull';
/** Reads go through the shared PostgREST fake, which caps a select at 1,000 rows like Supabase. */
const mockCloud = require('./testing/fakePostgrest').createFakePostgrest();
jest.mock('../supabase/client', () => ({
    getSupabaseClient: () => mockCloud.client,
}));
const USER_ID = 'user-1';
const owned = (rows) => rows.map((row) => ({ user_id: USER_ID, ...row }));
function noopApplier(overrides = {}) {
    return {
        mergeMoodEntries: async (merge) => merge({}),
        queueMoodUploads: () => undefined,
        mergeHabitSelections: async (merge) => merge({}, new Map()),
        applyTrackedHabitIds: async () => undefined,
        patchGoals: async (apply) => (apply({}), true),
        mergeSettings: async (merge) => merge({ values: {}, times: {} }),
        applyTasksRecord: async () => undefined,
        mergeReminderDay: async (date, merge) => merge([], new Map()),
        applyInsightsTiming: async () => undefined,
        ...overrides,
    };
}
describe('pullCloudDataToLocal', () => {
    beforeEach(async () => {
        jest.clearAllMocks();
        mockCloud.reset();
        const storage = require('@react-native-async-storage/async-storage');
        await (storage.default ?? storage).clear();
    });
    // Gate 8: every sync downloaded every row again, changed or not, about 18,000 rows for a ten-year
    // history. A pull now reads only rows changed since the last pull's watermark.
    it('gate 8: a sync after nothing changed downloads no rows', async () => {
        mockCloud.tables.mood_entries = owned([{ date: '2026-05-01', mood: 'B', note: '', created_at_ms: 1, updated_at_ms: 1, deleted_at: null }]);
        mockCloud.tables.habit_selections = owned([{ date: '2026-05-01', habit_id: 'workout', updated_at_ms: 1, deleted_at: null }]);
        mockCloud.tables.reminder_items = owned([{ id: 'r1', date: '2026-05-01', item_json: { id: 'r1', title: 'Call', done: false, sortIndex: 0 }, updated_at_ms: 1, deleted_at: null }]);
        mockCloud.tables.setting_items = owned([{ key: 'appearance', value_json: 'dark', updated_at_ms: 1 }]);
        const tables = ['mood_entries', 'habit_selections', 'reminder_items', 'setting_items'];
        await pullCloudDataToLocal({ id: USER_ID }, noopApplier());
        const before = Object.fromEntries(tables.map((t) => [t, mockCloud.rowsServed[t] ?? 0]));
        expect(before).toEqual({ mood_entries: 1, habit_selections: 1, reminder_items: 1, setting_items: 1 });
        await pullCloudDataToLocal({ id: USER_ID }, noopApplier());
        expect(Object.fromEntries(tables.map((t) => [t, (mockCloud.rowsServed[t] ?? 0) - before[t]])))
            .toEqual({ mood_entries: 0, habit_selections: 0, reminder_items: 0, setting_items: 0 });
    });
    // Gate 8: goals read every row while their pull replaced the whole record. They now patch row by row.
    it('gate 8: a sync after nothing changed downloads no goal rows', async () => {
        mockCloud.tables.goals = owned([{ id: 'g1', payload_json: { id: 'g1', type: 'habit', title: 'Run', updatedAt: 1 }, updated_at_ms: 1, deleted_at: null }]);
        mockCloud.tables.goal_progress = owned([{ goal_id: 'g1', date: '2026-05-01', value: 1, note: '', created_at_ms: 1, updated_at_ms: 1, deleted_at: null }]);
        const tables = ['goals', 'goal_progress'];
        await pullCloudDataToLocal({ id: USER_ID }, noopApplier());
        const before = Object.fromEntries(tables.map((t) => [t, mockCloud.rowsServed[t] ?? 0]));
        expect(before).toEqual({ goals: 1, goal_progress: 1 });
        await pullCloudDataToLocal({ id: USER_ID }, noopApplier());
        expect(Object.fromEntries(tables.map((t) => [t, (mockCloud.rowsServed[t] ?? 0) - before[t]]))).toEqual({ goals: 0, goal_progress: 0 });
    });
    // Gate 8 and row 45: a pull that keeps the phone's goals (a goal change landed during it) leaves the
    // goals cursors where they were, so the next pull reads those rows again.
    it("gate 8: goal rows a pull didn't apply are read again next time", async () => {
        mockCloud.tables.goals = owned([{ id: 'g1', payload_json: { id: 'g1', type: 'habit', title: 'Run', updatedAt: 1 }, updated_at_ms: 1, deleted_at: null }]);
        mockCloud.tables.mood_entries = owned([{ date: '2026-05-01', mood: 'B', note: '', created_at_ms: 1, updated_at_ms: 1, deleted_at: null }]);
        await pullCloudDataToLocal({ id: USER_ID }, noopApplier({ patchGoals: async () => false }));
        const goalsBefore = mockCloud.rowsServed.goals;
        const moodsBefore = mockCloud.rowsServed.mood_entries;
        await pullCloudDataToLocal({ id: USER_ID }, noopApplier());
        expect({ goals: mockCloud.rowsServed.goals - goalsBefore, moods: mockCloud.rowsServed.mood_entries - moodsBefore }).toEqual({ goals: 1, moods: 0 });
    });
    // Row 50: each shared setting is a cloud row with the time it changed.
    it('merges settings as records: a setting the cloud changed later wins, one this phone changed later stays', async () => {
        mockCloud.tables.setting_items = owned([
            { key: 'appearance', value_json: 'dark', updated_at_ms: 200 },
            { key: 'habitsEnabled', value_json: true, updated_at_ms: 100 },
        ]);
        let merged;
        await pullCloudDataToLocal({ id: USER_ID }, noopApplier({
            mergeSettings: async (merge) => {
                merged = await merge({ values: { appearance: 'light', habitsEnabled: false }, times: { appearance: 150, habitsEnabled: 300 } });
            },
        }));
        expect(merged).toEqual({ values: { appearance: 'dark', habitsEnabled: false }, times: { appearance: 200, habitsEnabled: 300 } });
    });
    it('merges cloud moods into local ones, newer wins, in one locked step', async () => {
        mockCloud.tables.mood_entries = owned([
            {
                date: '2026-05-01',
                mood: 'B',
                note: 'cloud',
                created_at_ms: 1,
                updated_at_ms: 200,
                deleted_at: null,
            },
            {
                date: '2026-05-02',
                mood: 'A',
                note: 'deleted',
                created_at_ms: 1,
                updated_at_ms: 50,
                deleted_at: '2026-05-01T00:00:00.000Z',
            },
        ]);
        let merged;
        const local = {
            '2026-05-01': {
                date: '2026-05-01',
                mood: 'A',
                note: 'local',
                createdAt: 1,
                updatedAt: 100,
            },
            '2026-05-03': {
                date: '2026-05-03',
                mood: 'C',
                note: 'local only',
                createdAt: 1,
                updatedAt: 300,
            },
        };
        const applier = noopApplier({
            mergeMoodEntries: async (merge) => {
                merged = merge(local);
            },
        });
        await pullCloudDataToLocal({ id: USER_ID }, applier);
        expect(merged['2026-05-01']?.mood).toBe('B');
        expect(merged['2026-05-02']).toBeUndefined();
        expect(merged['2026-05-03']?.mood).toBe('C');
    });
    // Row 71: a row's grade carries its own time, and a tombstone keeps the grade it removed. A phone's
    // note written after the delete brings the day back with the newer of its grade and the tombstone's.
    it("reads each grade's own time, and the grade a tombstone keeps", async () => {
        mockCloud.tables.mood_entries = owned([
            { date: '2026-05-01', mood: 'D', mood_at_ms: 150, note: '', note_at_ms: 0, created_at_ms: 1, updated_at_ms: 150, deleted_at: null },
            { date: '2026-05-02', mood: 'D', mood_at_ms: 400, note: '', note_at_ms: 600, created_at_ms: 1, updated_at_ms: 600, deleted_at: new Date(600).toISOString() },
        ]);
        const local = {
            '2026-05-01': { date: '2026-05-01', mood: 'B', note: 'from B', noteAt: 700, moodAt: 100, createdAt: 1, updatedAt: 700 },
            '2026-05-02': { date: '2026-05-02', mood: 'B', note: 'from B', noteAt: 700, moodAt: 100, createdAt: 1, updatedAt: 700 },
        };
        let merged;
        await pullCloudDataToLocal({ id: USER_ID }, noopApplier({ mergeMoodEntries: async (merge) => { merged = merge(local); } }));
        expect(merged['2026-05-01']).toMatchObject({ mood: 'D', moodAt: 150, note: 'from B', noteAt: 700, updatedAt: 700 });
        expect(merged['2026-05-02']).toMatchObject({ mood: 'D', moodAt: 400, note: 'from B', noteAt: 700, updatedAt: 700 });
    });
    // Row 44: check-offs merge as records, with cleared ones as tombstones.
    it('merges habit check-offs: a newer cloud row wins, and a newer queued change stays queued', async () => {
        const { clearOutbox, enqueueSyncOperation, peekOutbox } = require('./syncOutbox');
        await clearOutbox();
        mockCloud.tables.habit_selections = owned([
            { date: '2026-05-01', habit_id: 'workout', updated_at_ms: 200, deleted_at: null },
            { date: '2026-05-02', habit_id: 'workout', updated_at_ms: 200, deleted_at: '2026-05-02T00:00:00Z' },
            { date: '2026-05-03', habit_id: 'workout', updated_at_ms: 200, deleted_at: null },
            { date: '2026-05-04', habit_id: 'workout', updated_at_ms: 300, deleted_at: null },
        ]);
        await enqueueSyncOperation({ kind: 'habit_change', date: '2026-05-03', habitId: 'workout', checked: false, at: 250 });
        await enqueueSyncOperation({ kind: 'habit_change', date: '2026-05-04', habitId: 'workout', checked: false, at: 250 });
        let merged;
        await pullCloudDataToLocal({ id: USER_ID }, noopApplier({
            mergeHabitSelections: async (merge) => {
                merged = await merge({ '2026-05-02': ['workout'] }, new Map());
            },
        }));
        expect(merged).toEqual({ '2026-05-01': ['workout'], '2026-05-04': ['workout'] });
        expect((await peekOutbox()).map((op) => op.date)).toEqual(['2026-05-03']);
    });
});

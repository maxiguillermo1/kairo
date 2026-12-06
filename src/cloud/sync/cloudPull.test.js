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
        getLocalMoodEntries: async () => ({}),
        applyMoodEntries: async () => undefined,
        applyHabitSelections: async () => undefined,
        applyTrackedHabitIds: async () => undefined,
        applyGoalsRecord: async () => undefined,
        applySettings: async () => undefined,
        applyTasksRecord: async () => undefined,
        applyTaskDayItems: async () => undefined,
        applyInsightsTiming: async () => undefined,
        ...overrides,
    };
}
describe('pullCloudDataToLocal', () => {
    beforeEach(() => {
        jest.clearAllMocks();
        mockCloud.reset();
    });
    it('merges cloud moods with local LWW before applyMoodEntries', async () => {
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
        const applyMoodEntries = jest.fn(async () => undefined);
        const applier = noopApplier({
            getLocalMoodEntries: async () => ({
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
            }),
            applyMoodEntries,
        });
        await pullCloudDataToLocal({ id: USER_ID }, applier);
        expect(applyMoodEntries).toHaveBeenCalledTimes(1);
        const callArgs = applyMoodEntries.mock.calls[0];
        expect(callArgs[0]['2026-05-01']?.mood).toBe('B');
        expect(callArgs[0]['2026-05-02']).toBeUndefined();
        expect(callArgs[0]['2026-05-03']?.mood).toBe('C');
    });
    it('applies habit selections from cloud rows', async () => {
        mockCloud.tables.habit_selections = owned([{ date: '2026-05-01', habit_id: 'workout' }]);
        const applyHabitSelections = jest.fn(async () => undefined);
        await pullCloudDataToLocal({ id: USER_ID }, noopApplier({ applyHabitSelections }));
        expect(applyHabitSelections).toHaveBeenCalledWith({ '2026-05-01': ['workout'] });
    });
});

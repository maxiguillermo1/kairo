/**
 * @fileoverview cloudSnapshotEnqueue batching tests.
 */
import { enqueueFullLocalSnapshotForCloud } from './cloudSnapshotEnqueue';
import { peekOutbox, resetSyncOutboxForTests, clearOutbox } from '../../cloud/sync/syncOutbox';
jest.mock('../../cloud/supabase/client', () => ({
    isSupabaseConfigured: () => true,
}));
jest.mock('../storage/moodStorage', () => ({
    getAllEntries: jest.fn(async () => ({
        '2026-05-01': { date: '2026-05-01', mood: 'A', note: '', createdAt: 1, updatedAt: 1 },
        '2026-05-02': { date: '2026-05-02', mood: 'B', note: '', createdAt: 1, updatedAt: 1 },
    })),
}));
jest.mock('../storage/habitSelectionsStorage', () => ({
    getHabitSelectionsRecordSnapshot: jest.fn(async () => ({ '2026-05-01': ['workout', 'read_book'] })),
}));
jest.mock('../storage/habitTrackingStorage', () => ({
    getTrackedHabitsForSync: jest.fn(async () => ({ ids: ['workout'], syncTimes: { workout: 70 } })),
}));
jest.mock('../storage/goalsStorage', () => ({
    getGoals: jest.fn(async () => []),
}));
jest.mock('../storage/settingsStorage', () => ({
    getSharedSettingsWithTimes: jest.fn(async () => ({
        values: { appearance: 'dark', habitsEnabled: false, todayTodoEnabled: false },
        times: { appearance: 40, todayTodoEnabled: 50 },
    })),
}));
jest.mock('../storage/tasksStorage', () => ({
    getTasksRecordSnapshot: jest.fn(async () => ({ version: 1, tasksById: {} })),
    getTasksForDate: jest.fn(async (date) => (date === '2026-05-01'
        ? [{ id: 'mine', title: 'Mine', done: true }, { id: 'theirs', title: 'Theirs', done: false }]
        : [])),
}));
jest.mock('../storage/insightsReflectionStateStorage', () => ({
    insightsReflectionStateStorage: {
        getTimingState: jest.fn(async () => ({})),
    },
}));
function getAsyncStorage() {
    const mod = require('@react-native-async-storage/async-storage');
    return mod?.default ?? mod;
}
describe('cloudSnapshotEnqueue', () => {
    beforeEach(async () => {
        resetSyncOutboxForTests();
        await getAsyncStorage().clear();
        await clearOutbox();
    });
    it('enqueues full snapshot in one outbox persist', async () => {
        const storage = getAsyncStorage();
        const setItemMock = storage.setItem;
        const callsBefore = setItemMock.mock.calls.length;
        await enqueueFullLocalSnapshotForCloud({ selections: {}, days: {} });
        const ops = await peekOutbox();
        expect(ops.length).toBeGreaterThan(0);
        expect(setItemMock.mock.calls.length - callsBefore).toBe(1);
    });
    // Row 50: a setting someone changed uploads at the time it changed; one never changed stays the account's.
    it('uploads each changed setting at the time it changed, and no setting never changed', async () => {
        await enqueueFullLocalSnapshotForCloud({ selections: {}, days: {} });
        const ops = (await peekOutbox()).filter((op) => op.kind === 'setting_change');
        expect(ops.map((op) => `${op.key} ${op.value} ${op.at}`).sort()).toEqual(['appearance dark 40', 'todayTodoEnabled false 50']);
    });
    // Row 76: the tracked list uploads with when each habit was last switched, so the cloud keeps the
    // newer switch per habit.
    it('uploads the tracked list with its switch times', async () => {
        await enqueueFullLocalSnapshotForCloud({ selections: {}, days: {} });
        expect((await peekOutbox()).filter((op) => op.kind === 'tracked_habits_snapshot'))
            .toEqual([expect.objectContaining({ habitIds: ['workout'], syncTimes: { workout: 70 } })]);
    });
    it("uploads only the device's own check-offs and reminders, as it holds them now (row 48)", async () => {
        // Made here before signing in: one check-off still set and one since cleared, and one reminder since done.
        const deviceMade = {
            selections: { '2026-05-01': ['workout'], '2026-05-02': ['workout'] },
            days: { '2026-05-01': [{ id: 'mine', title: 'Mine', done: false }] },
        };
        await enqueueFullLocalSnapshotForCloud(deviceMade);
        const ops = await peekOutbox();
        expect(ops.filter((op) => op.kind === 'habit_change').map((op) => `${op.date} ${op.habitId} ${op.checked}`)).toEqual(['2026-05-01 workout true']);
        expect(ops.filter((op) => op.kind === 'reminder_change').map((op) => `${op.itemId} ${op.item.done}`)).toEqual(['mine true']);
    });
});

/**
 * @fileoverview syncEngine retry and orchestration tests.
 */
import { runSyncCycle, runInitialCloudRestore, resetSyncEngineForTests, registerCloudPullApplier } from './syncEngine';
import { getSyncStatus } from './syncStatusStore';
import { restoreAuthSession } from '../auth/authService';
import { pullCloudDataToLocal } from './cloudPull';
import { pushOutboxToCloud } from './cloudPush';
jest.mock('../supabase/client', () => ({
    isSupabaseConfigured: () => true,
}));
jest.mock('../auth/authService', () => ({
    restoreAuthSession: jest.fn(),
}));
jest.mock('./cloudPull', () => ({
    pullCloudDataToLocal: jest.fn(async () => undefined),
}));
jest.mock('./cloudPush', () => ({
    pushOutboxToCloud: jest.fn(async () => ({ remaining: 1 })),
}));
jest.useFakeTimers();
describe('syncEngine', () => {
    beforeEach(() => {
        resetSyncEngineForTests();
        jest.clearAllMocks();
        registerCloudPullApplier({
            getLocalMoodEntries: async () => ({}),
            applyMoodEntries: async () => undefined,
            applyHabitSelections: async () => undefined,
            applyTrackedHabitIds: async () => undefined,
            applyGoalsRecord: async () => undefined,
            mergeSettings: async () => undefined,
            applyTasksRecord: async () => undefined,
            applyTaskDayItems: async () => undefined,
            applyInsightsTiming: async () => undefined,
        });
        restoreAuthSession.mockResolvedValue({
            user: { id: 'user-1' },
        });
    });
    afterEach(() => {
        jest.runOnlyPendingTimers();
        jest.useRealTimers();
        jest.useFakeTimers();
    });
    it('schedules retry with restored session after partial push', async () => {
        await runSyncCycle({ user: { id: 'user-1' } });
        expect(pushOutboxToCloud).toHaveBeenCalledTimes(1);
        jest.advanceTimersByTime(15000);
        // Wait for the retry's second pull rather than counting microtask ticks.
        for (let i = 0; i < 50 && pullCloudDataToLocal.mock.calls.length < 2; i++)
            await Promise.resolve();
        expect(restoreAuthSession).toHaveBeenCalledTimes(1);
        expect(pullCloudDataToLocal).toHaveBeenCalledTimes(2);
    });
    it('leaves "syncing" when the first cloud restore fails, and still stops the sign-in flow', async () => {
        pullCloudDataToLocal.mockRejectedValueOnce(new Error('network down'));
        await expect(runInitialCloudRestore({ id: 'user-1' })).rejects.toThrow('network down');
        expect(getSyncStatus().status).toBe('offline');
        expect(pushOutboxToCloud).not.toHaveBeenCalled();
    });
});

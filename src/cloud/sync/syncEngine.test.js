/**
 * @fileoverview syncEngine retry and orchestration tests.
 */
import { runSyncCycle, runInitialCloudRestore, resetSyncEngineForTests, registerCloudPullApplier } from './syncEngine';
import { getSyncStatus } from './syncStatusStore';
import { restoreAuthSession } from '../auth/authService';
import { pullCloudDataToLocal } from './cloudPull';
import { pushOutboxToCloud } from './cloudPush';
import { subscribePullApplied } from './pullApplied';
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
    beforeEach(async () => {
        resetSyncEngineForTests();
        jest.clearAllMocks();
        // The device is linked to the session's account, as the app's sign-in leaves it (row 79).
        await require('./syncLink').setSyncLink({ state: 'linked', userId: 'user-1' });
        registerCloudPullApplier({
            getLocalMoodEntries: async () => ({}),
            applyMoodEntries: async () => undefined,
            applyHabitSelections: async () => undefined,
            mergeTrackedHabits: async () => undefined,
            patchGoals: async () => true,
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
    // Row 67: an open screen reloads when told a pull landed, so it shows the other phone's changes.
    it('tells open screens once its pull has landed, before the upload, and not after a failed pull', async () => {
        const order = [];
        const unsubscribe = subscribePullApplied(() => order.push('screens'));
        pullCloudDataToLocal.mockImplementationOnce(async () => { order.push('pull'); });
        pushOutboxToCloud.mockImplementationOnce(async () => { order.push('push'); return { remaining: 0 }; });
        await runSyncCycle({ user: { id: 'user-1' } });
        expect(order).toEqual(['pull', 'screens', 'push']);
        pullCloudDataToLocal.mockRejectedValueOnce(new Error('offline'));
        await runSyncCycle({ user: { id: 'user-1' } });
        expect(order).toEqual(['pull', 'screens', 'push']);
        await runInitialCloudRestore({ id: 'user-1' });
        expect(order).toEqual(['pull', 'screens', 'push', 'screens']);
        unsubscribe();
    });
    // Row 79: a cycle that starts before anything loaded the sync link loads it first, so a device that
    // is signing out, or linked to another account, neither pulls nor pushes.
    it('loads the sync link before it syncs, and syncs only the account the device is linked to', async () => {
        const syncLink = require('./syncLink');
        await syncLink.setSyncLink({ state: 'signing_out', userId: 'user-1' });
        syncLink.resetSyncLinkForTests();
        expect(syncLink.peekSyncLink()).toBeNull();
        await runSyncCycle({ user: { id: 'user-1' } });
        expect(syncLink.peekSyncLink()).toMatchObject({ state: 'signing_out' });
        await syncLink.setSyncLink({ state: 'linked', userId: 'user-2' });
        syncLink.resetSyncLinkForTests();
        await runSyncCycle({ user: { id: 'user-1' } });
        expect(pullCloudDataToLocal).not.toHaveBeenCalled();
        expect(pushOutboxToCloud).not.toHaveBeenCalled();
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

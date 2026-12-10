/**
 * @fileoverview syncBridge: which local writes are queued for upload, in what order, and when a
 * sync is scheduled. The queue decision comes from the sync link (docs/engineering/SYNC_DESIGN.md §1).
 */
import { forgetQueuedChangeTimes, notifyHabitChanges, notifyMoodEntryUpserted, notifyGoalsChanged, notifyReminderChanges, queuedChangeTimes, resetSyncBridgeForTests } from './syncBridge';
import { runSyncCycle } from '../../cloud/sync/syncEngine';
import { enqueueSyncOperation } from '../../cloud/sync/syncOutbox';
import { restoreAuthSession } from '../../cloud/auth/authService';
import { resetAuthSessionCacheForTests, setCachedAuthSession } from '../../cloud/auth/authSessionCache';
import { isSupabaseConfigured } from '../../cloud/supabase/client';
import { readPersistedAuthUserId } from '../../cloud/supabase/sessionStorage';
import { peekSyncLink, resetSyncLinkForTests, setSyncLink } from '../../cloud/sync/syncLink';
jest.mock('../../cloud/sync/syncEngine', () => ({
    runSyncCycle: jest.fn(async () => undefined),
}));
jest.mock('../../cloud/sync/syncOutbox', () => ({
    enqueueSyncOperation: jest.fn(async () => undefined),
}));
jest.mock('../../cloud/auth/authService', () => ({
    restoreAuthSession: jest.fn(),
}));
jest.mock('../../cloud/supabase/sessionStorage', () => ({
    readPersistedAuthUserId: jest.fn(async () => null),
}));
jest.mock('../../cloud/supabase/client', () => ({
    isSupabaseConfigured: jest.fn(() => true),
}));
const sampleEntry = {
    date: '2026-05-01',
    mood: 'A',
    note: '',
    createdAt: 1,
    updatedAt: 1,
};
const flush = async () => {
    for (let i = 0; i < 10; i += 1)
        await Promise.resolve();
};
describe('syncBridge', () => {
    beforeEach(async () => {
        resetSyncBridgeForTests();
        resetAuthSessionCacheForTests();
        resetSyncLinkForTests();
        jest.clearAllMocks();
        isSupabaseConfigured.mockReturnValue(true);
        restoreAuthSession.mockResolvedValue({ user: { id: 'user-1' } });
        readPersistedAuthUserId.mockResolvedValue(null);
        await setSyncLink({ state: 'linked', userId: 'user-1' });
    });
    // Row 8: pull writes use …ForSync storage writers that never reach the bridge, so the bridge
    // queues every write it sees, including a user's while a pull runs.
    it('queues every write it receives; there is no pull-time skip', () => {
        notifyMoodEntryUpserted(sampleEntry);
        expect(enqueueSyncOperation).toHaveBeenCalledWith({ kind: 'mood_upsert', entry: sampleEntry });
    });
    it('enqueues mood upsert and debounces runSyncCycle when pull is inactive', async () => {
        jest.useFakeTimers();
        notifyMoodEntryUpserted(sampleEntry);
        expect(enqueueSyncOperation).toHaveBeenCalledWith({ kind: 'mood_upsert', entry: sampleEntry });
        await flush();
        expect(runSyncCycle).not.toHaveBeenCalled();
        jest.advanceTimersByTime(400);
        await flush();
        expect(restoreAuthSession).toHaveBeenCalledTimes(1);
        expect(runSyncCycle).toHaveBeenCalledTimes(1);
        jest.useRealTimers();
    });
    it('uses cached session without SecureStore read on debounced sync', async () => {
        jest.useFakeTimers();
        setCachedAuthSession({ user: { id: 'user-1' } });
        notifyMoodEntryUpserted(sampleEntry);
        await flush();
        jest.advanceTimersByTime(400);
        await flush();
        expect(restoreAuthSession).not.toHaveBeenCalled();
        expect(runSyncCycle).toHaveBeenCalledWith({ user: { id: 'user-1' } });
        jest.useRealTimers();
    });
    it('skips entirely when Supabase is not configured', () => {
        isSupabaseConfigured.mockReturnValue(false);
        notifyMoodEntryUpserted(sampleEntry);
        expect(enqueueSyncOperation).not.toHaveBeenCalled();
    });
    it('queues ops in write order, whatever order the session lookups finish in (row 36)', async () => {
        const delays = [40, 5];
        restoreAuthSession.mockImplementation(() => new Promise((r) => setTimeout(() => r({ user: { id: 'user-1' } }), delays.shift() ?? 0)));
        notifyGoalsChanged({ version: 2, goalsById: { g: { title: 'older' } } });
        notifyGoalsChanged({ version: 2, goalsById: { g: { title: 'newer' } } });
        expect(enqueueSyncOperation.mock.calls.map(([op]) => op.record.goalsById.g.title)).toEqual(['older', 'newer']);
    });
    describe('a device that was never linked, or has signed out', () => {
        beforeEach(async () => {
            await setSyncLink({ state: 'never_linked' });
        });
        it('does not queue a note for upload, even if a session resolves', async () => {
            notifyMoodEntryUpserted({ ...sampleEntry, note: 'private note' });
            await flush();
            expect(enqueueSyncOperation).not.toHaveBeenCalled();
            expect(runSyncCycle).not.toHaveBeenCalled();
        });
        it('does not queue domain snapshots either', async () => {
            notifyGoalsChanged({ version: 2, goalsById: {} });
            await flush();
            expect(enqueueSyncOperation).not.toHaveBeenCalled();
        });
    });
    it('does not queue while a sign-out is wiping the device', async () => {
        await setSyncLink({ state: 'signing_out', userId: 'user-1' });
        notifyMoodEntryUpserted(sampleEntry);
        await flush();
        expect(enqueueSyncOperation).not.toHaveBeenCalled();
    });
    describe('linked but offline with an expired access token', () => {
        it('queues the write, then syncs once a session resolves', async () => {
            jest.useFakeTimers();
            restoreAuthSession.mockResolvedValue(null);
            notifyMoodEntryUpserted({ ...sampleEntry, note: 'written on a plane' });
            await flush();
            expect(enqueueSyncOperation).toHaveBeenCalledWith({ kind: 'mood_upsert', entry: { ...sampleEntry, note: 'written on a plane' } });
            expect(runSyncCycle).not.toHaveBeenCalled();
            const session = { user: { id: 'user-1' } };
            setCachedAuthSession(session);
            jest.advanceTimersByTime(400);
            await flush();
            expect(runSyncCycle).toHaveBeenCalledWith(session);
            jest.useRealTimers();
        });
    });
    describe('waiting for the user to sign in again after a revoked login', () => {
        beforeEach(async () => {
            await setSyncLink({ state: 'needs_sign_in', userId: 'user-1', since: 1 });
        });
        it('queues the write but schedules no sync', async () => {
            jest.useFakeTimers();
            notifyMoodEntryUpserted(sampleEntry);
            await flush();
            jest.advanceTimersByTime(400);
            await flush();
            expect(enqueueSyncOperation).toHaveBeenCalledTimes(1);
            expect(runSyncCycle).not.toHaveBeenCalled();
            jest.useRealTimers();
        });
    });
    it('never schedules a sync with a session for a different account', async () => {
        jest.useFakeTimers();
        setCachedAuthSession({ user: { id: 'someone-else' } });
        notifyMoodEntryUpserted(sampleEntry);
        await flush();
        jest.advanceTimersByTime(400);
        await flush();
        expect(runSyncCycle).not.toHaveBeenCalled();
        jest.useRealTimers();
    });
    // Pull reads these notes as changes this phone will upload (audit rows 44, 46 and 49).
    describe('the times of queued check-off and reminder changes', () => {
        const toggle = { date: '2026-05-01', habitId: 'workout', checked: false, at: 5 };
        const edit = { itemId: 'r1', date: '2026-05-01', item: null, deleted: true, at: 6 };
        const notes = () => ({ habit: Object.fromEntries(queuedChangeTimes('habit')), reminder: Object.fromEntries(queuedChangeTimes('reminder')) });
        it('notes each queued change for the account it is queued for', () => {
            notifyHabitChanges([toggle]);
            notifyReminderChanges([edit]);
            expect(notes()).toEqual({ habit: { '2026-05-01|workout': 5 }, reminder: { r1: 6 } });
        });
        it('notes nothing a device never linked or signing out makes, because none of it uploads (row 49)', async () => {
            for (const link of [{ state: 'never_linked' }, { state: 'signing_out', userId: 'user-1' }]) {
                await setSyncLink(link);
                notifyHabitChanges([toggle]);
                notifyReminderChanges([edit]);
                await setSyncLink({ state: 'linked', userId: 'user-1' });
                expect(notes()).toEqual({ habit: {}, reminder: {} });
            }
        });
        it('notes changes made while waiting to sign in again, which still upload', async () => {
            await setSyncLink({ state: 'needs_sign_in', userId: 'user-1', since: 1 });
            notifyHabitChanges([toggle]);
            await setSyncLink({ state: 'linked', userId: 'user-1' });
            expect(notes().habit).toEqual({ '2026-05-01|workout': 5 });
        });
        it("never offers one account's notes to another", async () => {
            notifyHabitChanges([toggle]);
            await setSyncLink({ state: 'linked', userId: 'user-2' });
            expect(notes().habit).toEqual({});
            notifyHabitChanges([{ ...toggle, habitId: 'read_book', at: 7 }]);
            expect(notes().habit).toEqual({ '2026-05-01|read_book': 7 });
            await setSyncLink({ state: 'linked', userId: 'user-1' });
            expect(notes().habit).toEqual({});
        });
        it('forgets one kind after a wipe', () => {
            notifyHabitChanges([toggle]);
            notifyReminderChanges([edit]);
            forgetQueuedChangeTimes('habit');
            expect(notes()).toEqual({ habit: {}, reminder: { r1: 6 } });
        });
    });
    describe('first write after launch, before the link has loaded', () => {
        beforeEach(async () => {
            const AsyncStorage = require('@react-native-async-storage/async-storage');
            await (AsyncStorage.default ?? AsyncStorage).clear();
            resetSyncLinkForTests();
        });
        it('derives the link from the saved login and queues for a signed-in user', async () => {
            readPersistedAuthUserId.mockResolvedValue('user-1');
            notifyMoodEntryUpserted(sampleEntry);
            await new Promise((r) => setTimeout(r, 20)); // AsyncStorage + SecureStore reads
            expect(peekSyncLink()).toEqual({ state: 'linked', userId: 'user-1' });
            expect(enqueueSyncOperation).toHaveBeenCalledTimes(1);
        });
        it('queues nothing when no login is saved', async () => {
            notifyMoodEntryUpserted(sampleEntry);
            await new Promise((r) => setTimeout(r, 20)); // AsyncStorage + SecureStore reads
            expect(peekSyncLink()).toEqual({ state: 'never_linked' });
            expect(enqueueSyncOperation).not.toHaveBeenCalled();
        });
        it('notes the goals a queued change deleted', async () => {
            readPersistedAuthUserId.mockResolvedValue('user-1');
            notifyGoalsChanged({ version: 2, goalsById: {} }, { removedGoals: [{ id: 'g1', at: 7 }] });
            await new Promise((r) => setTimeout(r, 20)); // AsyncStorage + SecureStore reads
            expect(Object.fromEntries(queuedChangeTimes('goal'))).toEqual({ g1: 7 });
            expect(Object.fromEntries(queuedChangeTimes('habit'))).toEqual({});
        });
        it('notes a check-off change once the link says it queues, and not otherwise', async () => {
            const toggle = { date: '2026-05-01', habitId: 'workout', checked: true, at: 5 };
            readPersistedAuthUserId.mockResolvedValue('user-1');
            notifyHabitChanges([toggle]);
            await new Promise((r) => setTimeout(r, 20)); // AsyncStorage + SecureStore reads
            expect(Object.fromEntries(queuedChangeTimes('habit'))).toEqual({ '2026-05-01|workout': 5 });
            resetSyncBridgeForTests();
            resetSyncLinkForTests();
            const AsyncStorage = require('@react-native-async-storage/async-storage');
            await (AsyncStorage.default ?? AsyncStorage).clear();
            readPersistedAuthUserId.mockResolvedValue(null);
            notifyHabitChanges([toggle]);
            await new Promise((r) => setTimeout(r, 20));
            expect(peekSyncLink()).toEqual({ state: 'never_linked' });
            expect(Object.fromEntries(queuedChangeTimes('habit'))).toEqual({});
        });
    });
});

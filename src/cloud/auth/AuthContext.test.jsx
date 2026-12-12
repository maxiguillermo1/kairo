/**
 * @fileoverview AuthProvider against supabase-js auth events: what each event does to the device's
 * data, the outbox and the sync link (docs/engineering/SYNC_DESIGN.md §1, §4; audit row 33).
 * Storage, outbox and link are real; auth, network sync and the sign-in restore are stubbed.
 */
import React from 'react';
import { Alert, AppState } from 'react-native';
import { act, render } from '@testing-library/react-native';
import { AuthProvider, useAuth } from './AuthContext';
import * as mood from '../../data/storage/moodStorage';
import * as outbox from '../sync/syncOutbox';
import * as link from '../sync/syncLink';
import * as sessionStorage from '../supabase/sessionStorage';
import * as authService from './authService';
import * as fresh from './freshSignInFlow';
import * as engine from '../sync/syncEngine';
import * as dayPhotos from '../../data/storage/dayPhotosStorage';

let mockAuthCallback = null;
const mockAuthRefresh = { startAutoRefresh: jest.fn(async () => undefined), stopAutoRefresh: jest.fn(async () => undefined) };
jest.mock('../supabase/client', () => ({ isSupabaseConfigured: () => true, getSupabaseClient: () => ({ auth: mockAuthRefresh }) }));
jest.mock('./authService', () => ({
    onAuthStateChange: (cb) => {
        mockAuthCallback = cb;
        return () => { mockAuthCallback = null; };
    },
    signOut: jest.fn(async () => undefined),
    deleteCloudAccount: jest.fn(async () => ({ ok: true })),
    restoreAuthSession: jest.fn(async () => null),
    signInWithEmail: jest.fn(),
    signUpWithEmail: jest.fn(),
    signInWithApple: jest.fn(),
    signInWithGoogle: jest.fn(),
}));
jest.mock('../supabase/sessionStorage', () => ({
    hasPersistedAuthSession: jest.fn(async () => true),
    readPersistedAuthUserId: jest.fn(async () => 'user-a'),
}));
jest.mock('./freshSignInFlow', () => ({ runFreshSignInFlow: jest.fn(async () => undefined) }));
jest.mock('../../data/storage/dayPhotosStorage', () => ({ clearAllDayPhotos: jest.fn(async () => undefined) }));
jest.mock('../../data/sync/cloudPullApplier', () => ({ registerKairoCloudPullApplier: jest.fn(async () => undefined) }));
jest.mock('../sync/syncEngine', () => ({
    ...jest.requireActual('../sync/syncEngine'),
    runSyncCycle: jest.fn(async () => undefined),
}));

const A = { user: { id: 'user-a', email: 'a@example.com' }, access_token: 'a' };
const B = { user: { id: 'user-b', email: 'b@example.com' }, access_token: 'b' };
const settle = () => act(async () => { await new Promise((r) => setTimeout(r, 30)); });

let ctx;

function Probe() {
    ctx = useAuth();
    return null;
}

async function mount() {
    render(React.createElement(AuthProvider, null, React.createElement(Probe)));
    await settle();
}

async function emit(event, session) {
    await act(async () => {
        mockAuthCallback(event, session);
    });
    await settle();
}

/** A mood entry saved on this device, queued but not yet uploaded. */
async function savePendingEntry(date, note) {
    await mood.upsertEntry({ date, mood: 'B', note });
    await outbox.enqueueSyncOperation({ kind: 'mood_upsert', entry: await mood.getEntry(date) });
}

beforeEach(async () => {
    mockAuthCallback = null;
    jest.clearAllMocks();
    const AsyncStorage = require('@react-native-async-storage/async-storage');
    await (AsyncStorage.default ?? AsyncStorage).clear();
    link.resetSyncLinkForTests();
    outbox.resetSyncOutboxForTests();
    engine.resetSyncEngineForTests();
    mood.invalidateMoodEntriesSessionCache();
    sessionStorage.hasPersistedAuthSession.mockResolvedValue(true);
    sessionStorage.readPersistedAuthUserId.mockResolvedValue('user-a');
    authService.signOut.mockImplementation(async () => undefined);
    jest.spyOn(Alert, 'alert').mockImplementation(() => undefined);
});

afterEach(() => {
    jest.restoreAllMocks();
});

describe('first launch after the link shipped', () => {
    it('a user who was already signed in is linked from the saved login', async () => {
        await mount();
        await emit('INITIAL_SESSION', A);
        expect(link.peekSyncLink()).toEqual({ state: 'linked', userId: 'user-a' });
        expect(fresh.runFreshSignInFlow).not.toHaveBeenCalled();
        expect(engine.runSyncCycle).toHaveBeenCalledWith(A);
    });

    it('offline at launch with an expired token keeps the link and the app open', async () => {
        await mount();
        // supabase-js offline: INITIAL_SESSION with no session, saved login kept.
        await emit('INITIAL_SESSION', null);
        expect(link.peekSyncLink()).toEqual({ state: 'linked', userId: 'user-a' });
        expect(ctx.syncLink.state).toBe('linked');
    });
});

// Row 67: a sync ran only at launch, after a change here, or from Account's Sync button, so the
// other phone's changes waited while Kairo sat in the background.
describe('row 67: back from the background', () => {
    // React Native's Jest setup makes addEventListener a mock, so a spy would share it and its restore
    // would wipe it for later tests. Swap the function and put the original back.
    let appStateListeners = [];
    const original = AppState.addEventListener;
    beforeEach(() => {
        appStateListeners = [];
        AppState.addEventListener = (type, listener) => {
            if (type === 'change')
                appStateListeners.push(listener);
            return { remove: () => { appStateListeners = appStateListeners.filter((l) => l !== listener); } };
        };
    });
    afterEach(() => {
        AppState.addEventListener = original;
    });
    const appStates = async (...states) => {
        for (const state of states)
            await act(async () => { appStateListeners.forEach((listener) => listener(state)); });
        await settle();
    };

    it('syncs when the app returns from the background, and not on a pass through inactive', async () => {
        await mount();
        await emit('INITIAL_SESSION', A);
        engine.runSyncCycle.mockClear();
        await appStates('inactive', 'active');
        expect(engine.runSyncCycle).not.toHaveBeenCalled();
        await appStates('background', 'active');
        expect(engine.runSyncCycle.mock.calls).toEqual([[A]]);
        await appStates('background', 'inactive', 'active');
        expect(engine.runSyncCycle).toHaveBeenCalledTimes(2);
    });

    // supabase-js can't tell whether an app is in front outside a browser, and asks the app to start
    // its session refresh when it comes to the front and stop it when it leaves.
    it("starts the login's refresh in front and stops it behind", async () => {
        await mount();
        await emit('INITIAL_SESSION', A);
        mockAuthRefresh.startAutoRefresh.mockClear();
        mockAuthRefresh.stopAutoRefresh.mockClear();
        await appStates('inactive');
        expect(mockAuthRefresh.stopAutoRefresh).toHaveBeenCalledTimes(1);
        await appStates('active', 'background');
        expect(mockAuthRefresh.startAutoRefresh).toHaveBeenCalledTimes(1);
        expect(mockAuthRefresh.stopAutoRefresh).toHaveBeenCalledTimes(2);
    });

    it('does nothing while signed out', async () => {
        await mount();
        await emit('INITIAL_SESSION', null);
        engine.runSyncCycle.mockClear();
        await appStates('background', 'active');
        expect(engine.runSyncCycle).not.toHaveBeenCalled();
    });
});

describe('row 33: a login revoked while the app is open', () => {
    it('keeps the device entries and the queued edits', async () => {
        await mount();
        await emit('INITIAL_SESSION', A);
        await savePendingEntry('2026-11-28', 'written before the password change');
        // supabase-js after a rejected refresh: deletes the saved login, then SIGNED_OUT.
        sessionStorage.hasPersistedAuthSession.mockResolvedValue(false);
        await emit('SIGNED_OUT', null);
        expect((await mood.getEntry('2026-11-28'))?.note).toBe('written before the password change');
        expect(await outbox.peekOutbox()).toHaveLength(1);
        expect(link.peekSyncLink()).toMatchObject({ state: 'needs_sign_in', userId: 'user-a' });
        expect(ctx.syncLink.state).toBe('needs_sign_in');
    });

    it('signing back in as the same account resumes sync and keeps everything', async () => {
        await mount();
        await emit('INITIAL_SESSION', A);
        await savePendingEntry('2026-11-28', 'kept');
        sessionStorage.hasPersistedAuthSession.mockResolvedValue(false);
        await emit('SIGNED_OUT', null);
        engine.runSyncCycle.mockClear();
        await emit('SIGNED_IN', A);
        expect(link.peekSyncLink()).toEqual({ state: 'linked', userId: 'user-a' });
        expect(engine.runSyncCycle).toHaveBeenCalledWith(A);
        expect(fresh.runFreshSignInFlow).not.toHaveBeenCalled();
        expect(await outbox.peekOutbox()).toHaveLength(1);
        expect(Alert.alert).not.toHaveBeenCalled();
    });
});

describe('D3: a different account signs in on a device waiting for the previous one', () => {
    async function revokedThenSignInAsB(choice) {
        Alert.alert.mockImplementation((_title, _body, buttons) => {
            buttons.find((b) => b.text === choice).onPress?.();
        });
        await mount();
        await emit('INITIAL_SESSION', A);
        await savePendingEntry('2026-11-28', "A's note");
        sessionStorage.hasPersistedAuthSession.mockResolvedValue(false);
        await emit('SIGNED_OUT', null);
        await emit('SIGNED_IN', B);
    }

    it('asks first, and the safe default is to cancel', async () => {
        await revokedThenSignInAsB('Cancel');
        const [, , buttons] = Alert.alert.mock.calls[0];
        expect(buttons.map((b) => b.text)).toEqual(['Cancel', 'Delete Entries', 'Add to This Account']);
        expect(buttons.find((b) => b.style === 'cancel').text).toBe('Cancel');
        // Cancel signs B out and leaves A's entries waiting for A.
        expect(authService.signOut).toHaveBeenCalled();
        expect(link.peekSyncLink()).toMatchObject({ state: 'needs_sign_in', userId: 'user-a' });
        expect((await mood.getEntry('2026-11-28'))?.note).toBe("A's note");
        expect(fresh.runFreshSignInFlow).not.toHaveBeenCalled();
    });

    it('Delete Entries wipes the device and its queue, then signs in fresh', async () => {
        await revokedThenSignInAsB('Delete Entries');
        expect(await mood.getEntry('2026-11-28')).toBeFalsy();
        expect(await outbox.peekOutbox()).toHaveLength(0);
        expect(link.peekSyncLink()).toEqual({ state: 'linked', userId: 'user-b' });
        expect(fresh.runFreshSignInFlow).toHaveBeenCalledWith(B);
    });

    it('Add to This Account keeps the entries and signs in fresh', async () => {
        await revokedThenSignInAsB('Add to This Account');
        expect((await mood.getEntry('2026-11-28'))?.note).toBe("A's note");
        expect(link.peekSyncLink()).toEqual({ state: 'linked', userId: 'user-b' });
        expect(fresh.runFreshSignInFlow).toHaveBeenCalledWith(B);
    });
});

describe('D2: before the user signs out', () => {
    it('prepareSignOut tries one upload, then reports what is still queued', async () => {
        await mount();
        await emit('INITIAL_SESSION', A);
        await savePendingEntry('2026-11-28', 'not uploaded');
        engine.runSyncCycle.mockClear();
        let result;
        await act(async () => { result = await ctx.prepareSignOut(); });
        expect(engine.runSyncCycle).toHaveBeenCalledWith(A);
        expect(result).toEqual({ pending: 1, notesSynced: false });
        // Nothing was wiped by asking.
        expect((await mood.getEntry('2026-11-28'))?.note).toBe('not uploaded');
    });
});

describe('D2: a pre-sign-out upload that never finishes', () => {
    it('gives up after 10 seconds, not before', async () => {
        await mount();
        await emit('INITIAL_SESSION', A);
        engine.runSyncCycle.mockImplementation(() => new Promise(() => undefined));
        jest.useFakeTimers();
        try {
            let settled;
            ctx.prepareSignOut().then((r) => { settled = { r }; }, (e) => { settled = { e }; });
            await act(async () => { await jest.advanceTimersByTimeAsync(9999); });
            expect(settled).toBeUndefined();
            await act(async () => { await jest.advanceTimersByTimeAsync(1); });
            expect(settled.e?.message).toMatch(/timed out/);
        }
        finally {
            jest.useRealTimers();
        }
    });
});

describe('user-initiated sign-out and account deletion still wipe', () => {
    it('Sign out wipes the device and unlinks it', async () => {
        await mount();
        await emit('INITIAL_SESSION', A);
        await mood.upsertEntry({ date: '2026-11-28', mood: 'B', note: 'synced' });
        sessionStorage.hasPersistedAuthSession.mockResolvedValue(false);
        authService.signOut.mockImplementation(async () => {
            mockAuthCallback('SIGNED_OUT', null);
        });
        await act(async () => { await ctx.signOutUser(); });
        await settle();
        expect(await mood.getEntry('2026-11-28')).toBeFalsy();
        expect(link.peekSyncLink()).toEqual({ state: 'never_linked' });
    });

    it('Sign out while waiting to sign in again wipes the device and unlinks it', async () => {
        await mount();
        await emit('INITIAL_SESSION', A);
        await savePendingEntry('2026-11-28', 'waiting');
        sessionStorage.hasPersistedAuthSession.mockResolvedValue(false);
        await emit('SIGNED_OUT', null);
        expect(link.peekSyncLink().state).toBe('needs_sign_in');
        let prepared;
        await act(async () => { prepared = await ctx.prepareSignOut(); });
        expect(prepared.pending).toBe(1);
        expect(engine.runSyncCycle).not.toHaveBeenCalledWith(null);
        await act(async () => { await ctx.signOutUser(); });
        await settle();
        expect(await mood.getEntry('2026-11-28')).toBeFalsy();
        expect(await outbox.peekOutbox()).toHaveLength(0);
        expect(link.peekSyncLink()).toEqual({ state: 'never_linked' });
        expect(ctx.deviceLinked).toBe(false);
    });

    it('a failed account deletion leaves the device linked and its data in place', async () => {
        await mount();
        await emit('INITIAL_SESSION', A);
        await mood.upsertEntry({ date: '2026-11-28', mood: 'B', note: 'kept' });
        authService.deleteCloudAccount.mockResolvedValueOnce({ ok: false, message: 'network' });
        await act(async () => { await ctx.deleteAccount(); });
        expect(link.peekSyncLink()).toEqual({ state: 'linked', userId: 'user-a' });
        expect((await mood.getEntry('2026-11-28'))?.note).toBe('kept');
    });

    it('account deletion wipes the device and unlinks it', async () => {
        await mount();
        await emit('INITIAL_SESSION', A);
        await mood.upsertEntry({ date: '2026-11-28', mood: 'B', note: 'gone' });
        sessionStorage.hasPersistedAuthSession.mockResolvedValue(false);
        authService.deleteCloudAccount.mockImplementationOnce(async () => {
            mockAuthCallback('SIGNED_OUT', null);
            return { ok: true };
        });
        await act(async () => { await ctx.deleteAccount(); });
        await settle();
        expect(await mood.getEntry('2026-11-28')).toBeFalsy();
        expect(link.peekSyncLink()).toEqual({ state: 'never_linked' });
        // Decision 24: deleting the account erases everything Kairo holds, the phone's day photos too.
        expect(dayPhotos.clearAllDayPhotos).toHaveBeenCalledTimes(1);
    });

    // Decision 24: day photos never sync, so the phone holds the only copy. A sign-out removes the
    // account's data from the phone, which the cloud still has, and must not remove them.
    it('signing out keeps the day photos, which only this phone holds', async () => {
        await mount();
        await emit('INITIAL_SESSION', A);
        await act(async () => { await ctx.signOutUser(); });
        await settle();
        expect(link.peekSyncLink()).toEqual({ state: 'never_linked' });
        expect(dayPhotos.clearAllDayPhotos).not.toHaveBeenCalled();
    });

    it('a failed account deletion keeps the day photos', async () => {
        await mount();
        await emit('INITIAL_SESSION', A);
        authService.deleteCloudAccount.mockResolvedValueOnce({ ok: false, message: 'network' });
        await act(async () => { await ctx.deleteAccount(); });
        expect(dayPhotos.clearAllDayPhotos).not.toHaveBeenCalled();
    });

    it('a sign-out interrupted by a crash finishes its wipe on the next launch', async () => {
        await mood.upsertEntry({ date: '2026-11-28', mood: 'B', note: 'half wiped' });
        const AsyncStorage = require('@react-native-async-storage/async-storage');
        await settle();
        await (AsyncStorage.default ?? AsyncStorage).setItem('kairo.sync.link', JSON.stringify({ state: 'signing_out', userId: 'user-a' }));
        link.resetSyncLinkForTests(); // the next launch reads the link from disk
        sessionStorage.hasPersistedAuthSession.mockResolvedValue(false);
        await mount();
        await emit('INITIAL_SESSION', null);
        expect(await mood.getEntry('2026-11-28')).toBeFalsy();
        expect(link.peekSyncLink()).toEqual({ state: 'never_linked' });
    });
});

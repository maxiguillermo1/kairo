import { jsx as _jsx } from "react/jsx-runtime";
/**
 * @fileoverview Kairo cloud auth React context.
 * @module cloud/auth/AuthContext
 */
import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { AppState } from 'react-native';
import { logger } from '../../lib/security/logger';
import { getSupabaseClient, isSupabaseConfigured } from '../supabase/client';
import { deleteCloudAccount, onAuthStateChange, signInWithApple, signInWithEmail, signInWithGoogle, signOut, signUpWithEmail, } from './authService';
import { shouldBlockUiDuringRestore, shouldRunCloudRestore } from './authSessionPolicy';
import { runSyncCycle, onUserSignedOut, pauseSync } from '../sync/syncEngine';
import { NEVER_LINKED, linkAfterSessionLost, linkKeepsAppOpen, loadSyncLink, peekSyncLink, sessionAction, setSyncLink, subscribeSyncLink, } from '../sync/syncLink';
import { hasPersistedAuthSession } from '../supabase/sessionStorage';
import { askAccountSwitch } from './accountSwitchPrompt';
import { peekOutbox } from '../sync/syncOutbox';
import { runFreshSignInFlow } from './freshSignInFlow';
import { setCachedAuthSession } from './authSessionCache';
import { registerKairoCloudPullApplier } from '../../data/sync/cloudPullApplier';
import { clearDayPhotosAfterAccountDeletion, clearLocalUserDataOnLogout } from '../../data/sync/cloudLogout';
import { setSyncStatus } from '../sync/syncStatusStore';
import { getSettings, peekSettingsCache, setLocalOnlyMode } from '../../data/storage/settingsStorage';
import { primeAppStorage } from '../../storage/prime';
import { wallClockMs } from '../../lib/utils/wallClock';
const AuthContext = createContext(null);
/** iOS waits up to 60 s per request; the user tapping Sign out should wait at most this long. */
const SIGN_OUT_SYNC_TIMEOUT_MS = 10000;
function withTimeout(promise, ms, message) {
    let timer;
    const timeout = new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error(message)), ms);
    });
    return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}
async function handleFreshSignIn(session) {
    await runFreshSignInFlow(session);
}
async function handleSessionResume(session) {
    await registerKairoCloudPullApplier();
    await runSyncCycle(session);
}
/** Clears the outbox and every local domain. Only sign-out, account deletion and D3's Delete call it. */
async function wipeDevice() {
    await onUserSignedOut();
    await clearLocalUserDataOnLogout();
}
/** A sign-out that crashed before its wipe finished completes it on the next launch. */
async function finishInterruptedSignOut() {
    const link = await loadSyncLink();
    if (link.state !== 'signing_out')
        return;
    await wipeDevice();
    await setSyncLink(NEVER_LINKED);
}
/**
 * Moves the sync link for one auth event (docs/engineering/SYNC_DESIGN.md §1) and returns the session
 * the app should use (null when there is none, or the user cancelled an account switch) and which
 * restore to run.
 * @returns {Promise<{ session: object | null, restore: 'fresh' | 'resume' | null }>}
 */
async function applyAuthEventToLink(event, session) {
    const link = await loadSyncLink();
    if (!session) {
        if (link.state === 'signing_out')
            return { session: null, restore: null };
        const next = linkAfterSessionLost(link, await hasPersistedAuthSession());
        if (next !== link) {
            // Revoked or expired login: keep the device data and the outbox (audit row 33).
            pauseSync();
            await setSyncLink(next);
        }
        return { session: null, restore: null };
    }
    const userId = session.user.id;
    switch (sessionAction(link, userId)) {
        case 'ignore':
            return { session: null, restore: null };
        case 'ask': {
            const choice = await askAccountSwitch();
            if (choice === 'cancel') {
                await setSyncLink(link.state === 'needs_sign_in' ? link : { state: 'needs_sign_in', userId: link.userId, since: wallClockMs() });
                await signOut().catch((e) => logger.warn('auth.accountSwitch.signOut.failed', { error: e }));
                return { session: null, restore: null };
            }
            if (choice === 'delete')
                await wipeDevice();
            await setSyncLink({ state: 'linked', userId });
            return { session, restore: 'fresh' };
        }
        case 'fresh':
            await setSyncLink({ state: 'linked', userId });
            return { session, restore: 'fresh' };
        default: {
            const wasWaiting = link.state === 'needs_sign_in';
            if (wasWaiting)
                await setSyncLink({ state: 'linked', userId });
            return { session, restore: wasWaiting || shouldRunCloudRestore(event) ? 'resume' : null };
        }
    }
}
export function AuthProvider({ children }) {
    const cloudEnabled = isSupabaseConfigured();
    const [localOnlyMode, setLocalOnlyModeState] = useState(() => peekSettingsCache()?.localOnlyMode === true);
    const [settingsLoaded, setSettingsLoaded] = useState(() => !cloudEnabled || peekSettingsCache() !== null);
    const [state, setState] = useState({
        initialized: !cloudEnabled,
        restoring: false,
        session: null,
        user: null,
    });
    const [syncLink, setSyncLinkState] = useState(() => peekSyncLink());
    const restoredUserIdRef = useRef(null);
    const sessionRef = useRef(null);
    const localOnlyModeRef = useRef(false);
    useEffect(() => {
        localOnlyModeRef.current = localOnlyMode;
    }, [localOnlyMode]);
    useEffect(() => subscribeSyncLink(setSyncLinkState), []);
    // Row 67: the other phone's changes arrive when the person comes back to Kairo, not only at launch
    // or after a change here. iOS also passes through `inactive` for Control Center and the app
    // switcher, so only a return from the background counts. runSyncCycle checks the link.
    // supabase-js can't tell outside a browser whether the app is in front, so it asks the app to
    // start the login's refresh in front and stop it otherwise, as here.
    useEffect(() => {
        if (!cloudEnabled)
            return undefined;
        let wasInBackground = false;
        const subscription = AppState.addEventListener('change', (next) => {
            const auth = getSupabaseClient()?.auth;
            if (next !== 'active') {
                void auth?.stopAutoRefresh();
                if (next === 'background')
                    wasInBackground = true;
                return;
            }
            void auth?.startAutoRefresh();
            if (!wasInBackground)
                return;
            wasInBackground = false;
            const session = sessionRef.current;
            if (session && !localOnlyModeRef.current)
                void runSyncCycle(session);
        });
        return () => subscription.remove();
    }, [cloudEnabled]);
    useEffect(() => {
        if (!cloudEnabled)
            return;
        let mounted = true;
        void primeAppStorage()
            .then(() => getSettings())
            .then((settings) => {
            if (!mounted)
                return;
            setLocalOnlyModeState(settings.localOnlyMode === true);
            setSettingsLoaded(true);
        })
            .catch(() => {
            if (!mounted)
                return;
            setSettingsLoaded(true);
        });
        return () => {
            mounted = false;
        };
    }, [cloudEnabled]);
    const continueOffline = useCallback(async () => {
        await setLocalOnlyMode(true);
        setLocalOnlyModeState(true);
    }, []);
    useEffect(() => {
        if (!cloudEnabled)
            return;
        let mounted = true;
        const runRestoreForSession = async (session, mode, blockUi) => {
            const userId = session.user.id;
            if (restoredUserIdRef.current === userId)
                return;
            if (blockUi && mounted) {
                setState((prev) => ({ ...prev, restoring: true }));
            }
            try {
                if (mode === 'fresh') {
                    await handleFreshSignIn(session);
                }
                else {
                    await handleSessionResume(session);
                }
                restoredUserIdRef.current = userId;
            }
            catch (e) {
                logger.warn('auth.cloudRestore.failed', { error: e });
                setSyncStatus('offline', 'Signed in, but sync failed. Try again from Account.');
            }
            finally {
                if (blockUi && mounted) {
                    setState((prev) => ({ ...prev, restoring: false }));
                }
            }
        };
        // Link changes run one at a time, in event order, after any interrupted sign-out finishes.
        let linkTail = finishInterruptedSignOut().catch((e) => logger.warn('auth.signOutResume.failed', { error: e }));
        const serialize = (fn) => {
            const run = linkTail.then(fn);
            linkTail = run.catch(() => undefined);
            return run;
        };
        const handleAuthEvent = async (event, rawSession) => {
            if (!mounted)
                return;
            let outcome;
            try {
                outcome = await serialize(() => applyAuthEventToLink(event, rawSession));
            }
            catch (e) {
                logger.warn('auth.link.failed', { error: e });
                outcome = { session: null, restore: null };
            }
            if (!mounted)
                return;
            const { session, restore } = outcome;
            if (!session || session.user.id !== restoredUserIdRef.current)
                restoredUserIdRef.current = null;
            sessionRef.current = session;
            setCachedAuthSession(session);
            setState((prev) => {
                const nextUserId = session?.user?.id ?? null;
                const prevUserId = prev.user?.id ?? null;
                if (event === 'TOKEN_REFRESHED' && nextUserId === prevUserId && nextUserId !== null) {
                    return prev;
                }
                return {
                    ...prev,
                    initialized: true,
                    restoring: session ? prev.restoring : false,
                    session,
                    user: session?.user ?? null,
                };
            });
            if (!session)
                return;
            if (localOnlyModeRef.current) {
                void setLocalOnlyMode(false).then(() => {
                    if (mounted)
                        setLocalOnlyModeState(false);
                });
            }
            if (restore) {
                await runRestoreForSession(session, restore, shouldBlockUiDuringRestore(event));
            }
        };
        const unsubscribe = onAuthStateChange((event, session) => {
            void handleAuthEvent(event, session);
        });
        return () => {
            mounted = false;
            unsubscribe();
        };
    }, [cloudEnabled]);
    const signInEmail = useCallback(async (email, password) => signInWithEmail(email, password), []);
    const signUpEmail = useCallback(async (email, password) => signUpWithEmail(email, password), []);
    const signInApple = useCallback(async () => signInWithApple(), []);
    const signInGoogle = useCallback(async () => signInWithGoogle(), []);
    /** Decision D2: one upload attempt (at most 10 s), then how many queued changes signing out would delete. */
    const prepareSignOut = useCallback(async () => {
        const session = sessionRef.current;
        if (session)
            await withTimeout(runSyncCycle(session), SIGN_OUT_SYNC_TIMEOUT_MS, 'Sign-out check timed out');
        const notesSynced = (await getSettings()).syncJournalNotes === true;
        return { pending: (await peekOutbox()).length, notesSynced };
    }, []);
    /** User sign-out and account deletion are the only paths that wipe the device. */
    const signOutUser = useCallback(async () => {
        const previous = await loadSyncLink();
        const userId = sessionRef.current?.user?.id ?? previous.userId;
        await setSyncLink({ state: 'signing_out', userId });
        try {
            await signOut();
        }
        catch (e) {
            logger.warn('auth.signOut.failed', { error: e });
            await setSyncLink(previous);
            throw e;
        }
        await wipeDevice();
        await setSyncLink(NEVER_LINKED);
    }, []);
    const deleteAccount = useCallback(async () => {
        const previous = await loadSyncLink();
        const userId = sessionRef.current?.user?.id ?? previous.userId;
        await setSyncLink({ state: 'signing_out', userId });
        const result = await deleteCloudAccount();
        if (!result.ok) {
            await setSyncLink(previous);
            return result;
        }
        // Photos first: a crash from here on leaves the link at signing_out, and the next launch
        // finishes the wipe, which doesn't know the account was deleted and keeps photos.
        await clearDayPhotosAfterAccountDeletion();
        await wipeDevice();
        await setSyncLink(NEVER_LINKED);
        return result;
    }, []);
    const refreshSync = useCallback(async () => {
        const session = sessionRef.current;
        if (session)
            await runSyncCycle(session);
    }, []);
    const value = useMemo(() => ({
        ...state,
        cloudEnabled,
        localOnlyMode,
        settingsLoaded,
        syncLink,
        deviceLinked: linkKeepsAppOpen(syncLink),
        continueOffline,
        signInEmail,
        signUpEmail,
        signInApple,
        signInGoogle,
        prepareSignOut,
        signOutUser,
        deleteAccount,
        refreshSync,
    }), [state, cloudEnabled, localOnlyMode, settingsLoaded, syncLink, continueOffline, signInEmail, signUpEmail, signInApple, signInGoogle, prepareSignOut, signOutUser, deleteAccount, refreshSync]);
    return _jsx(AuthContext.Provider, { value: value, children: children });
}
export function useAuth() {
    const ctx = useContext(AuthContext);
    if (!ctx) {
        throw new Error('useAuth must be used within AuthProvider');
    }
    return ctx;
}

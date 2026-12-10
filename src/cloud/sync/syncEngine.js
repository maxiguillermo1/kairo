/**
 * @fileoverview Cloud sync orchestrator — pull, push outbox, retry, status.
 * @module cloud/sync/syncEngine
 */
import { logger } from '../../lib/security/logger';
import { refreshAuthSession, restoreAuthSession } from '../auth/authService';
import { isLoginRejected } from '../supabase/loginRejected';
import { getCachedAuthSession } from '../auth/authSessionCache';
import { isSupabaseConfigured } from '../supabase/client';
import { pullCloudDataToLocal } from './cloudPull';
import { pushOutboxToCloud } from './cloudPush';
import { requeueLocalMoodsOnce } from './moodRequeue';
import { clearOutbox } from './syncOutbox';
import { setSyncStatus } from './syncStatusStore';
import { loadSyncLink, peekSyncLink } from './syncLink';
import { registerJournalNotePolicy } from './notePolicy';
import { notifyPullApplied } from './pullApplied';
let syncInFlight = null;
let retryTimer = null;
let applier = null;
const RETRY_MS = 15000;
export function registerCloudPullApplier(next) {
    applier = next;
    registerJournalNotePolicy(next?.journalNotesEnabled);
}
function scheduleRetry() {
    if (retryTimer)
        return;
    retryTimer = setTimeout(() => {
        retryTimer = null;
        const cached = getCachedAuthSession();
        if (cached) {
            void runSyncCycle(cached);
            return;
        }
        void restoreAuthSession().then((session) => runSyncCycle(session));
    }, RETRY_MS);
}
/** Pushes only into the account this device is linked to (never during sign-out or a pending D3 prompt). */
function sessionMatchesLink(session) {
    const link = peekSyncLink();
    return link?.state === 'linked' && link.userId === session.user.id;
}
export async function runSyncCycle(session) {
    if (!isSupabaseConfigured() || !session?.user || !applier) {
        setSyncStatus('idle');
        return;
    }
    // Row 79: the link decides which account a cycle may push into, and a write during the pull
    // records its change time at once only while the link is loaded. The app loads it at launch; a
    // cycle that starts before then loads it here, so neither is skipped.
    if (!peekSyncLink())
        await loadSyncLink();
    if (!sessionMatchesLink(session)) {
        setSyncStatus('idle');
        return;
    }
    if (syncInFlight)
        return syncInFlight;
    syncInFlight = (async () => {
        setSyncStatus('syncing');
        try {
            try {
                await syncOnce(session);
            }
            catch (e) {
                // Row 87: the database turned the access token away. A new one from the refresh token,
                // once a cycle, then the same cycle again.
                if (!isLoginRejected(e))
                    throw e;
                const renewed = await refreshAuthSession();
                if (renewed?.user?.id !== session.user.id)
                    throw e;
                await syncOnce(renewed);
            }
        }
        catch (e) {
            logger.warn('cloud.sync.failed', { error: e });
            setSyncStatus('offline');
            scheduleRetry();
        }
        finally {
            syncInFlight = null;
        }
    })();
    return syncInFlight;
}
/** One pull, then one upload of the outbox, for `session`'s account. */
async function syncOnce(session) {
    await requeueLocalMoodsOnce(applier);
    await pullCloudDataToLocal(session.user, applier);
    notifyPullApplied();
    const { remaining } = await pushOutboxToCloud(session.user);
    if (remaining > 0) {
        setSyncStatus('offline', 'Some changes will sync when connection improves.');
        scheduleRetry();
    }
    else {
        setSyncStatus('saved');
        setTimeout(() => setSyncStatus('idle'), 2000);
    }
    logger.perf('cloud.sync.completed', {
        phase: 'warm',
        source: 'network',
        remaining,
    });
}
/** Full cloud restore after sign-in or reinstall — cloud wins, then push any newer local outbox. */
export async function runInitialCloudRestore(user) {
    if (!applier)
        return;
    setSyncStatus('syncing');
    try {
        await pullCloudDataToLocal(user, applier);
        notifyPullApplied();
        await pushOutboxToCloud(user);
    }
    catch (e) {
        logger.warn('cloud.sync.initialRestore.failed', { error: e });
        setSyncStatus('offline');
        // Re-throw: the fresh sign-in flow must not upload local snapshots over an unpulled cloud.
        throw e;
    }
    setSyncStatus('saved');
    setTimeout(() => setSyncStatus('idle'), 2000);
}
/** The login went away without a sign-out: stop retrying, keep the outbox for the next sign-in. */
export function pauseSync() {
    if (retryTimer) {
        clearTimeout(retryTimer);
        retryTimer = null;
    }
    setSyncStatus('idle');
}
export async function onUserSignedOut() {
    pauseSync();
    await clearOutbox();
}
/** @internal Jest */
export function resetSyncEngineForTests() {
    syncInFlight = null;
    if (retryTimer) {
        clearTimeout(retryTimer);
        retryTimer = null;
    }
}

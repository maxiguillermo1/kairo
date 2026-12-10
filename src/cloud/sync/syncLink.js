/**
 * @fileoverview Whether this device's data belongs to a cloud account, and why a session may be
 * missing (docs/engineering/SYNC_DESIGN.md §1). Persisted as `kairo.sync.link`.
 * @module cloud/sync/syncLink
 *
 *   { state: 'never_linked' }
 *   { state: 'linked', userId }
 *   { state: 'signing_out', userId }           user tapped Sign out; cleared when the wipe finishes
 *   { state: 'needs_sign_in', userId, since }  login revoked or expired; device data and outbox kept
 *
 * Only the sign-out and account-deletion flows wipe the device. A session going away for any other
 * reason moves `linked` to `needs_sign_in` and keeps everything.
 */
import { storage } from '../../data/storage/asyncStorage';
import { logger } from '../../lib/security/logger';
import { readPersistedAuthUserId } from '../supabase/sessionStorage';
import { wallClockMs } from '../../lib/utils/wallClock';

export const SYNC_LINK_KEY = 'kairo.sync.link';
export const NEVER_LINKED = Object.freeze({ state: 'never_linked' });

let current = null;
let loadPromise = null;
const listeners = new Set();

/** Validates a persisted value; anything else is treated as missing. */
function parseLink(raw) {
    if (typeof raw !== 'string')
        return null;
    try {
        const v = JSON.parse(raw);
        if (v?.state === 'never_linked')
            return NEVER_LINKED;
        if (typeof v?.userId !== 'string' || v.userId.length === 0)
            return null;
        if (v.state === 'linked' || v.state === 'signing_out')
            return { state: v.state, userId: v.userId };
        if (v.state === 'needs_sign_in')
            return { state: v.state, userId: v.userId, since: Number(v.since) || 0 };
        return null;
    }
    catch {
        return null;
    }
}

function publish(next) {
    current = next;
    for (const fn of listeners)
        fn(next);
}

/**
 * Loads the link once. A device without one (first launch after this shipped) derives it from the
 * saved login: a user already signed in is `linked`, anyone else `never_linked`.
 */
export function loadSyncLink() {
    if (current)
        return Promise.resolve(current);
    loadPromise ??= (async () => {
        let link = parseLink(await storage.getItem(SYNC_LINK_KEY).catch(() => null));
        if (!link) {
            const userId = await readPersistedAuthUserId();
            link = userId ? { state: 'linked', userId } : NEVER_LINKED;
            await storage.setItem(SYNC_LINK_KEY, JSON.stringify(link)).catch((e) => logger.warn('sync.link.persist_failed', { error: e }));
        }
        if (!current)
            publish(link);
        loadPromise = null;
        return current;
    })();
    return loadPromise;
}

/** The loaded link, or null before {@link loadSyncLink} resolves. Synchronous. */
export function peekSyncLink() {
    return current;
}

/** Updates memory first (so the next local write sees it), then persists. */
export async function setSyncLink(next) {
    publish(next);
    await storage.setItem(SYNC_LINK_KEY, JSON.stringify(next));
}

export function subscribeSyncLink(fn) {
    listeners.add(fn);
    return () => listeners.delete(fn);
}

/** Local writes are queued for upload only while the device belongs to an account. */
export function linkQueuesWrites(link) {
    return link?.state === 'linked' || link?.state === 'needs_sign_in';
}

/** The app stays open (no login gate) while this device's data belongs to an account. */
export function linkKeepsAppOpen(link) {
    return linkQueuesWrites(link);
}

/**
 * What a session for `userId` means for this device.
 * - `resume`: same account (or a fresh device). Merge and push the outbox.
 * - `fresh`: first link. Upload the device through the full snapshot.
 * - `ask`: a different account than the one this device's data belongs to (decision D3).
 * - `ignore`: a sign-out is in progress.
 */
export function sessionAction(link, userId) {
    switch (link?.state) {
        case 'linked':
        case 'needs_sign_in':
            return link.userId === userId ? 'resume' : 'ask';
        case 'signing_out':
            return 'ignore';
        default:
            return 'fresh';
    }
}

/**
 * The link after the session went away. `hasSavedLogin` is supabase-js's stored login: it keeps it
 * when offline and deletes it when the server rejects the refresh token (measured on 2.105.4).
 */
export function linkAfterSessionLost(link, hasSavedLogin, now = wallClockMs()) {
    if (link?.state !== 'linked' || hasSavedLogin)
        return link;
    return { state: 'needs_sign_in', userId: link.userId, since: now };
}

/** @internal Jest */
export function resetSyncLinkForTests() {
    current = null;
    loadPromise = null;
    listeners.clear();
}

/**
 * @fileoverview Tells open screens that a sync pull has landed. A screen loads when it gains focus, so
 * without this it shows what it loaded until it gains focus again, and the other phone's changes seem
 * not to arrive (audit row 67). Screens listen through `useReloadAfterPull`.
 * @module cloud/sync/pullApplied
 */
import { logger } from '../../lib/security/logger';
const listeners = new Set();
/** @returns {() => void} stops listening */
export function subscribePullApplied(listener) {
    listeners.add(listener);
    return () => {
        listeners.delete(listener);
    };
}
/** Called by the sync engine once a pull's changes are in local storage. A failing listener can't stop the sync. */
export function notifyPullApplied() {
    for (const listener of [...listeners]) {
        try {
            listener();
        }
        catch (error) {
            logger.warn('cloud.pullApplied.listener.failed', { error });
        }
    }
}

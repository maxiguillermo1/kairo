/**
 * @fileoverview In-memory auth session cache — avoids SecureStore round-trips on every local write.
 * @module cloud/auth/authSessionCache
 */
let cachedSession = null;
export function getCachedAuthSession() {
    return cachedSession;
}
const sessionAvailableListeners = new Set();
export function setCachedAuthSession(session) {
    cachedSession = session;
    if (session) {
        for (const listener of sessionAvailableListeners)
            listener(session);
    }
}
/** Called whenever a session is stored (sign-in, TOKEN_REFRESHED, restore). Returns an unsubscribe. */
export function onAuthSessionAvailable(listener) {
    sessionAvailableListeners.add(listener);
    return () => sessionAvailableListeners.delete(listener);
}
export function clearCachedAuthSession() {
    cachedSession = null;
}
/** @internal Jest */
export function resetAuthSessionCacheForTests() {
    cachedSession = null;
}

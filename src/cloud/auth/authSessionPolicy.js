/**
 * @fileoverview Auth session event policy for cloud restore triggers.
 * @module cloud/auth/authSessionPolicy
 */
export function shouldRunCloudRestore(event) {
    return event === 'SIGNED_IN' || event === 'INITIAL_SESSION';
}
export function shouldBlockUiDuringRestore(event) {
    return event === 'SIGNED_IN';
}

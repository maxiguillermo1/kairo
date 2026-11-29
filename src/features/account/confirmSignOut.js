/**
 * @fileoverview The one sign-out confirmation, used by Settings and Account (decision D2,
 * docs/engineering/SYNC_DESIGN.md §4). Signing out wipes this device, so it first tries one upload
 * and warns about anything still queued. Stay Signed In is the default.
 * @module features/account/confirmSignOut
 */
import { Alert } from 'react-native';

function runSignOut(signOutUser) {
    void signOutUser().catch(() => {
        Alert.alert('Could not sign out', 'Please try again.');
    });
}

/**
 * @param {{ prepareSignOut: () => Promise<{ pending: number, notesSynced?: boolean }>, signOutUser: () => Promise<void>, onConfirm?: () => void, onCheckingChange?: (checking: boolean) => void, needsSignIn?: boolean }} auth
 *   `onCheckingChange` drives the Sign out row's spinner while the upload attempt runs.
 */
export async function confirmSignOut({ prepareSignOut, signOutUser, onConfirm, onCheckingChange, needsSignIn = false }) {
    let pending;
    let notesSynced = false;
    onCheckingChange?.(true);
    try {
        ({ pending, notesSynced = false } = await prepareSignOut());
    }
    catch {
        pending = null; // failed or timed out: warn as if edits were pending
    }
    finally {
        onCheckingChange?.(false);
    }
    const confirm = () => {
        onConfirm?.();
        runSignOut(signOutUser);
    };
    // D1: while "Sync journal notes" is off, notes exist only on this device and sign-out deletes them.
    const notesLine = notesSynced ? '' : ' Journal notes aren\u2019t synced, so signing out deletes them from this device. To keep them, use Export My Data in Settings first.';
    if (pending === 0) {
        const backedUp = notesSynced
            ? 'Everything on this device is backed up. Signing out removes your entries from this device. Sign in again to get them back.'
            : 'Your moods, habits, goals and reminders are backed up.' + notesLine;
        Alert.alert('Sign out', backedUp, [
            { text: 'Cancel', style: 'cancel' },
            { text: 'Sign Out', style: 'destructive', onPress: confirm },
        ]);
        return;
    }
    const what = pending == null
        ? 'Some changes on this device may not have reached the cloud yet.'
        : `${pending} ${pending === 1 ? 'change on this device hasn\u2019t' : 'changes on this device haven\u2019t'} reached the cloud yet.`;
    // Waiting to sign in again: reconnecting won't upload anything, signing in will.
    const keep = needsSignIn ? 'Sign in again to upload them.' : 'Connect to the internet and try again to keep them.';
    Alert.alert('Changes not backed up', `${what} Signing out now deletes them. ${keep}${notesLine}`, [
        { text: 'Stay Signed In', style: 'cancel' },
        { text: 'Sign Out and Delete', style: 'destructive', onPress: confirm },
    ]);
}

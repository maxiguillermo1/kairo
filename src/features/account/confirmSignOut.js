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
 * @param {{ prepareSignOut: () => Promise<{ pending: number }>, signOutUser: () => Promise<void>, onConfirm?: () => void, onCheckingChange?: (checking: boolean) => void }} auth
 *   `onCheckingChange` drives the Sign out row's spinner while the upload attempt runs.
 */
export async function confirmSignOut({ prepareSignOut, signOutUser, onConfirm, onCheckingChange }) {
    let pending;
    onCheckingChange?.(true);
    try {
        ({ pending } = await prepareSignOut());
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
    if (pending === 0) {
        Alert.alert('Sign out', 'Everything on this device is backed up. Signing out removes your entries from this device. Sign in again to get them back.', [
            { text: 'Cancel', style: 'cancel' },
            { text: 'Sign Out', style: 'destructive', onPress: confirm },
        ]);
        return;
    }
    const what = pending == null
        ? 'Some changes on this device may not have reached the cloud yet.'
        : `${pending} ${pending === 1 ? 'change on this device hasn’t' : 'changes on this device haven’t'} reached the cloud yet.`;
    Alert.alert('Changes not backed up', `${what} Signing out now deletes them. Connect to the internet and try again to keep them.`, [
        { text: 'Stay Signed In', style: 'cancel' },
        { text: 'Sign Out and Delete', style: 'destructive', onPress: confirm },
    ]);
}

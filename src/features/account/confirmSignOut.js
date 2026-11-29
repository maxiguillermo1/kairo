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
 * @param {{ prepareSignOut: () => Promise<{ pending: number }>, signOutUser: () => Promise<void>, onConfirm?: () => void }} auth
 */
export async function confirmSignOut({ prepareSignOut, signOutUser, onConfirm }) {
    let pending;
    try {
        ({ pending } = await prepareSignOut());
    }
    catch {
        pending = null; // unknown: warn as if edits were pending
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

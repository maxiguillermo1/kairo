/**
 * @fileoverview Decision D3 (docs/engineering/SYNC_DESIGN.md): a different account signs in on a
 * device whose entries belong to the previous one. Nothing moves to the new account by default:
 * Cancel is the preferred button and dismissing counts as Cancel.
 * @module cloud/auth/accountSwitchPrompt
 */
import { Alert } from 'react-native';

/** @returns {Promise<'cancel' | 'delete' | 'keep'>} */
export function askAccountSwitch() {
    return new Promise((resolve) => {
        Alert.alert('Entries from another account', 'This device has entries from the account that was signed in before. You can delete them, or add them to the account you just signed in to.', [
            { text: 'Cancel', style: 'cancel', onPress: () => resolve('cancel') },
            { text: 'Delete Entries', style: 'destructive', onPress: () => resolve('delete') },
            { text: 'Add to This Account', onPress: () => resolve('keep') },
        ], { cancelable: true, onDismiss: () => resolve('cancel') });
    });
}

/**
 * @fileoverview Decision D2: Sign out first tries one upload. With edits still pending it says how
 * many and defaults to Stay Signed In; otherwise it says the entries are backed up. Audit row 33.
 */
import { Alert } from 'react-native';
import { confirmSignOut } from './confirmSignOut';

const buttonsOf = () => Alert.alert.mock.calls[0][2];
const press = (text) => buttonsOf().find((b) => b.text === text).onPress?.();

describe('confirmSignOut', () => {
    let signOutUser;
    beforeEach(() => {
        jest.spyOn(Alert, 'alert').mockImplementation(() => undefined);
        signOutUser = jest.fn(async () => undefined);
    });
    afterEach(() => jest.restoreAllMocks());

    it('with edits still pending after one upload, says how many and defaults to staying signed in', async () => {
        const prepareSignOut = jest.fn(async () => ({ pending: 3 }));
        await confirmSignOut({ prepareSignOut, signOutUser });
        expect(prepareSignOut).toHaveBeenCalledTimes(1);
        const [title, body, buttons] = Alert.alert.mock.calls[0];
        expect(title).toBe('Changes not backed up');
        expect(body).toMatch(/3 changes/);
        expect(body).not.toMatch(/stays safe/i);
        expect(buttons.map((b) => b.text)).toEqual(['Stay Signed In', 'Sign Out and Delete']);
        expect(buttons.find((b) => b.style === 'cancel').text).toBe('Stay Signed In');
        press('Stay Signed In');
        expect(signOutUser).not.toHaveBeenCalled();
        press('Sign Out and Delete');
        expect(signOutUser).toHaveBeenCalledTimes(1);
    });

    it('uses the singular for one pending change', async () => {
        await confirmSignOut({ prepareSignOut: async () => ({ pending: 1 }), signOutUser });
        expect(Alert.alert.mock.calls[0][1]).toMatch(/^1 change on this device hasn/);
    });

    it('with nothing pending, says everything is backed up', async () => {
        await confirmSignOut({ prepareSignOut: async () => ({ pending: 0, notesSynced: true }), signOutUser });
        const [title, body, buttons] = Alert.alert.mock.calls[0];
        expect(title).toBe('Sign out');
        expect(body).toMatch(/backed up/);
        expect(body).not.toMatch(/stays safe/i);
        expect(buttons.map((b) => b.text)).toEqual(['Cancel', 'Sign Out']);
        press('Sign Out');
        expect(signOutUser).toHaveBeenCalledTimes(1);
    });

    // D1: with "Sync journal notes" off, signing out deletes the notes for good. Say so.
    it('never says notes are backed up while note sync is off', async () => {
        await confirmSignOut({ prepareSignOut: async () => ({ pending: 0, notesSynced: false }), signOutUser });
        const [title, body, buttons] = Alert.alert.mock.calls[0];
        expect(title).toBe('Sign out');
        expect(body).not.toMatch(/Everything/);
        expect(body).toMatch(/journal notes/i);
        expect(body).toMatch(/Export/);
        expect(buttons.find((b) => b.style === 'cancel').text).toBe('Cancel');
    });

    it('mentions notes in the pending warning too while note sync is off', async () => {
        await confirmSignOut({ prepareSignOut: async () => ({ pending: 2, notesSynced: false }), signOutUser });
        expect(Alert.alert.mock.calls[0][1]).toMatch(/journal notes/i);
    });

    it('treats a failed check as pending, so nothing is deleted without a warning', async () => {
        await confirmSignOut({ prepareSignOut: async () => { throw new Error('offline'); }, signOutUser });
        expect(Alert.alert.mock.calls[0][0]).toBe('Changes not backed up');
    });

    it('reports progress while the check runs, and clears it however the check ends', async () => {
        const busy = [];
        let finish;
        const done = confirmSignOut({
            prepareSignOut: () => new Promise((_, reject) => { finish = reject; }),
            signOutUser,
            onCheckingChange: (v) => busy.push(v),
        });
        expect(busy).toEqual([true]);
        expect(Alert.alert).not.toHaveBeenCalled();
        finish(new Error('Sign-out check timed out'));
        await done;
        expect(busy).toEqual([true, false]);
        expect(Alert.alert.mock.calls[0][0]).toBe('Changes not backed up');
    });

    it('reports a failed sign-out', async () => {
        signOutUser.mockRejectedValueOnce(new Error('x'));
        await confirmSignOut({ prepareSignOut: async () => ({ pending: 0 }), signOutUser });
        press('Sign Out');
        await Promise.resolve();
        await Promise.resolve();
        expect(Alert.alert).toHaveBeenLastCalledWith('Could not sign out', 'Please try again.');
    });
});

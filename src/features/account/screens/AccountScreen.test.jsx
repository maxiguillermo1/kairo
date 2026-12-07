/**
 * @fileoverview Decision D4: the "Sign in again" notice appears in Account only while the login
 * was revoked or expired (`needs_sign_in`), above the sign-in form.
 */
import React from 'react';
import { Alert } from 'react-native';
import { act, fireEvent, render } from '@testing-library/react-native';
import AccountScreen from './AccountScreen';

const mockAuth = { current: null };
jest.mock('@/hooks/useAuth', () => ({ useAuth: () => mockAuth.current }));
jest.mock('@/hooks/useCloudSyncStatus', () => ({ useCloudSyncStatus: () => ({ status: 'idle', detail: null }) }));
jest.mock('@react-navigation/native', () => ({
    ...jest.requireActual('@react-navigation/native'),
    useNavigation: () => ({ goBack: jest.fn(), navigate: jest.fn() }),
}));

function authWith(syncLink) {
    return {
        cloudEnabled: true,
        initialized: true,
        user: null,
        syncLink,
        signInEmail: jest.fn(),
        signUpEmail: jest.fn(),
        signInApple: jest.fn(),
        signInGoogle: jest.fn(),
        prepareSignOut: jest.fn(async () => ({ pending: 2, notesSynced: false })),
        signOutUser: jest.fn(async () => undefined),
        deleteAccount: jest.fn(),
        refreshSync: jest.fn(),
    };
}

describe('AccountScreen sign-in-again notice', () => {
    it('shows while the device waits for the same account to sign in again', () => {
        mockAuth.current = authWith({ state: 'needs_sign_in', userId: 'u', since: 1 });
        const screen = render(React.createElement(AccountScreen));
        expect(screen.getByText('Sign in again to keep syncing')).toBeTruthy();
        expect(screen.getByText(/Your entries are still on this device/)).toBeTruthy();
    });

    it('does not show for a device that was never linked', () => {
        mockAuth.current = authWith({ state: 'never_linked' });
        const screen = render(React.createElement(AccountScreen));
        expect(screen.queryByText('Sign in again to keep syncing')).toBeNull();
    });
});

describe('AccountScreen while waiting to sign in again', () => {
    afterEach(() => jest.restoreAllMocks());

    it('offers Sign out through the same confirmation, which says to sign in again to keep changes', async () => {
        jest.spyOn(Alert, 'alert').mockImplementation(() => undefined);
        mockAuth.current = authWith({ state: 'needs_sign_in', userId: 'u', since: 1 });
        const screen = render(React.createElement(AccountScreen));
        await act(async () => { fireEvent.press(screen.getByText('Sign out')); });
        expect(mockAuth.current.prepareSignOut).toHaveBeenCalledTimes(1);
        const [title, body, buttons] = Alert.alert.mock.calls[0];
        expect(title).toBe('Changes not backed up');
        expect(body).toMatch(/Sign in again to upload them/);
        expect(body).not.toMatch(/Connect to the internet/);
        expect(buttons.find((b) => b.style === 'cancel').text).toBe('Stay Signed In');
        buttons.find((b) => b.text === 'Sign Out and Delete').onPress();
        expect(mockAuth.current.signOutUser).toHaveBeenCalledTimes(1);
    });

    it('does not offer Sign out on a device that was never linked', () => {
        mockAuth.current = authWith({ state: 'never_linked' });
        const screen = render(React.createElement(AccountScreen));
        expect(screen.queryByText('Sign out')).toBeNull();
    });
});

describe('AccountScreen header', () => {
    // docs/ACCESSIBILITY.md: VoiceOver reads the icon-only back control as a button named Back.
    it('has a Back button VoiceOver can name', () => {
        mockAuth.current = authWith({ state: 'never_linked' });
        const screen = render(React.createElement(AccountScreen));
        expect(screen.getByRole('button', { name: 'Back' })).toBeTruthy();
    });
});

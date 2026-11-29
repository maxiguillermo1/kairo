/**
 * @fileoverview Decision D4: the "Sign in again" notice appears in Account only while the login
 * was revoked or expired (`needs_sign_in`), above the sign-in form.
 */
import React from 'react';
import { render } from '@testing-library/react-native';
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
        signOutUser: jest.fn(),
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

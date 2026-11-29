/**
 * @fileoverview Decision D1: Account shows "Sync journal notes", off by default, and its copy says
 * plainly where notes live.
 */
import React from 'react';
import { act, fireEvent, render } from '@testing-library/react-native';
import { AccountSignedInPanel } from './AccountSignedInPanel';

const mockSettings = { syncJournalNotes: false };
const mockSetSyncJournalNotes = jest.fn(async () => undefined);
jest.mock('@/storage', () => ({
    getSettings: async () => mockSettings,
    setSyncJournalNotes: (v) => mockSetSyncJournalNotes(v),
}));

const props = {
    user: { email: 'a@example.com' },
    syncStatus: 'idle',
    syncDetail: null,
    refreshing: false,
    onRefreshSync: jest.fn(),
    onPrepareSignOut: jest.fn(),
    onSignOut: jest.fn(),
    onDeleteAccount: jest.fn(),
};

async function renderPanel() {
    const screen = render(React.createElement(AccountSignedInPanel, props));
    await act(async () => { await Promise.resolve(); });
    return screen;
}

describe('AccountSignedInPanel: Sync journal notes', () => {
    beforeEach(() => {
        mockSettings.syncJournalNotes = false;
        mockSetSyncJournalNotes.mockClear();
    });

    it('is off by default and says notes stay on this device', async () => {
        const screen = await renderPanel();
        expect(screen.getByLabelText('Sync journal notes').props.value).toBe(false);
        expect(screen.getByText(/Notes stay only on this device/)).toBeTruthy();
        expect(screen.getByText(/Journal notes stay on this device\./)).toBeTruthy();
        expect(screen.queryByText(/journal entries, habits, and goals are stored/)).toBeNull();
    });

    it('turning it on calls setSyncJournalNotes(true) and updates the copy', async () => {
        const screen = await renderPanel();
        await act(async () => { fireEvent(screen.getByLabelText('Sync journal notes'), 'valueChange', true); });
        expect(mockSetSyncJournalNotes).toHaveBeenCalledWith(true);
        expect(screen.getByText(/Notes upload with your moods/)).toBeTruthy();
    });
});

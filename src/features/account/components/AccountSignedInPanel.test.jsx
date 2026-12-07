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

    it('is off by default and says notes stay on each device', async () => {
        const screen = await renderPanel();
        expect(screen.getByLabelText('Sync journal notes').props.value).toBe(false);
        expect(screen.getByText(/Notes stay on each device\. .*every device signed in to this account/)).toBeTruthy();
        expect(screen.getByText(/Journal notes stay on each device\./)).toBeTruthy();
        expect(screen.queryByText(/journal entries, habits, and goals are stored/)).toBeNull();
    });

    it('turning it on calls setSyncJournalNotes(true) and updates the copy', async () => {
        const screen = await renderPanel();
        await act(async () => { fireEvent(screen.getByLabelText('Sync journal notes'), 'valueChange', true); });
        expect(mockSetSyncJournalNotes).toHaveBeenCalledWith(true);
        // Decision 20: the choice is the account's, so the copy says it covers every device.
        expect(screen.getByText(/Notes from every device signed in to this account upload with your moods/)).toBeTruthy();
    });
});

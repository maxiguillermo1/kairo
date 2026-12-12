import { jsx as _jsx } from "react/jsx-runtime";
import React from 'react';
import { Alert } from 'react-native';
import { act, fireEvent, render, waitFor } from '@testing-library/react-native';
import { GestureHandlerRootView } from 'react-native-gesture-handler';
import { AppThemeProvider } from '../../theme';
import { DayPhoto } from './DayPhoto';
import { __held as held, removeDayPhoto, setDayPhotoFromFile } from '../../storage';
import { pickDayPhoto } from '../../system/dayPhotoPicker';

jest.mock('../../system/dayPhotoPicker', () => ({ pickDayPhoto: jest.fn() }));
jest.mock('../../storage', () => {
    const held = new Map();
    return {
        ...jest.requireActual('../../storage'),
        __held: held,
        getDayPhoto: jest.fn(async (date) => held.get(date) ?? null),
        setDayPhotoFromFile: jest.fn(async (date, uri) => {
            const photo = { date, uri: `file:///photos/${date}.jpg?from=${uri}` };
            held.set(date, photo);
            return photo;
        }),
        removeDayPhoto: jest.fn(async (date) => void held.delete(date)),
    };
});

const DAY = '2026-03-01';
const show = () => render(_jsx(GestureHandlerRootView, { children: _jsx(AppThemeProvider, { children: _jsx(DayPhoto, { date: DAY }) }) }));

beforeEach(() => {
    held.clear();
    jest.clearAllMocks();
    jest.spyOn(Alert, 'alert').mockImplementation(() => { });
});

it('offers to add a photo, says where it stays, and shows it once picked', async () => {
    const view = show();
    const add = await view.findByRole('button', { name: 'Add a photo' });
    expect(view.getByText('Stays on this iPhone. Never synced.')).toBeTruthy();
    pickDayPhoto.mockResolvedValueOnce({ uri: 'file:///cache/picked.jpg' });
    await act(async () => {
        fireEvent.press(add);
    });
    const photo = await view.findByRole('imagebutton', { name: 'Photo for this day' });
    expect(photo).toBeTruthy();
    expect(view.queryByRole('button', { name: 'Add a photo' })).toBeNull();
    expect(setDayPhotoFromFile).toHaveBeenCalledWith(DAY, 'file:///cache/picked.jpg');
});

it('tells the person when the photo could not be kept', async () => {
    const view = show();
    const add = await view.findByRole('button', { name: 'Add a photo' });
    pickDayPhoto.mockRejectedValueOnce(new Error('no space'));
    await act(async () => {
        fireEvent.press(add);
    });
    await waitFor(() => expect(Alert.alert).toHaveBeenCalledWith('Photo not saved', expect.any(String)));
    expect(await view.findByRole('button', { name: 'Add a photo' })).toBeTruthy();
});

it('a tap on the photo offers another photo or removal, and removal asks storage for that day only', async () => {
    held.set(DAY, { date: DAY, uri: 'file:///photos/old.jpg' });
    const view = show();
    fireEvent.press(await view.findByRole('imagebutton', { name: 'Photo for this day' }));
    const [title, , buttons] = Alert.alert.mock.calls[0];
    expect(title).toBe('Photo');
    expect(buttons.map((b) => [b.text, b.style])).toEqual([['Choose Another', undefined], ['Remove Photo', 'destructive'], ['Cancel', 'cancel']]);
    await act(async () => {
        buttons[1].onPress();
    });
    expect(removeDayPhoto).toHaveBeenCalledWith(DAY);
    expect(await view.findByRole('button', { name: 'Add a photo' })).toBeTruthy();
});

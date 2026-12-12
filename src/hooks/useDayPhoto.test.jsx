import { act, renderHook, waitFor } from '@testing-library/react-native';
import { useDayPhoto } from './useDayPhoto';
import * as storage from '../storage';
import { pickDayPhoto } from '../system/dayPhotoPicker';

jest.mock('../system/dayPhotoPicker', () => ({ pickDayPhoto: jest.fn() }));
jest.mock('../storage', () => {
    const held = new Map();
    let n = 0;
    return {
        __held: held,
        getDayPhoto: jest.fn(async (date) => held.get(date) ?? null),
        setDayPhotoFromFile: jest.fn(async (date) => {
            const photo = { date, uri: `file:///photos/${date}.${(n += 1)}.jpg` };
            held.set(date, photo);
            return photo;
        }),
        removeDayPhoto: jest.fn(async (date) => void held.delete(date)),
    };
});

const DAY = '2026-03-01';
const OTHER = '2026-03-02';

beforeEach(() => {
    storage.__held.clear();
    jest.clearAllMocks();
});

const settled = (result) => waitFor(() => expect(result.current.status).not.toBe('loading'));

it('shows no photo for a day without one, then the photo once one is picked', async () => {
    const { result } = renderHook(() => useDayPhoto(DAY));
    await settled(result);
    expect(result.current).toMatchObject({ status: 'none', photo: null });
    pickDayPhoto.mockResolvedValueOnce({ uri: 'file:///cache/picked.jpg' });
    let outcome;
    await act(async () => {
        outcome = await result.current.choose();
    });
    expect(outcome).toBe('saved');
    expect(storage.setDayPhotoFromFile).toHaveBeenCalledWith(DAY, 'file:///cache/picked.jpg');
    await waitFor(() => expect(result.current.status).toBe('shown'));
    expect(result.current.photo.date).toBe(DAY);
});

it('writes nothing when the person cancels the picker', async () => {
    const { result } = renderHook(() => useDayPhoto(DAY));
    await settled(result);
    pickDayPhoto.mockResolvedValueOnce(null);
    let outcome;
    await act(async () => {
        outcome = await result.current.choose();
    });
    expect(outcome).toBe('cancelled');
    expect(storage.setDayPhotoFromFile).not.toHaveBeenCalled();
    expect(result.current.status).toBe('none');
});

it('keeps showing the photo the day had when a new one fails to save', async () => {
    storage.__held.set(DAY, { date: DAY, uri: 'file:///photos/old.jpg' });
    const { result } = renderHook(() => useDayPhoto(DAY));
    await settled(result);
    pickDayPhoto.mockResolvedValueOnce({ uri: 'file:///cache/picked.jpg' });
    storage.setDayPhotoFromFile.mockRejectedValueOnce(new Error('no space'));
    let outcome;
    await act(async () => {
        outcome = await result.current.choose();
    });
    expect(outcome).toBe('failed');
    await waitFor(() => expect(result.current.status).toBe('shown'));
    expect(result.current.photo.uri).toBe('file:///photos/old.jpg');
});

it('removes the photo', async () => {
    storage.__held.set(DAY, { date: DAY, uri: 'file:///photos/old.jpg' });
    const { result } = renderHook(() => useDayPhoto(DAY));
    await settled(result);
    await act(async () => {
        expect(await result.current.remove()).toBe('removed');
    });
    await waitFor(() => expect(result.current.status).toBe('none'));
});

it('follows the day it is given, and drops a load that finishes for the day before', async () => {
    storage.__held.set(OTHER, { date: OTHER, uri: 'file:///photos/other.jpg' });
    let release;
    storage.getDayPhoto.mockImplementationOnce(() => new Promise((resolve) => {
        release = () => resolve({ date: DAY, uri: 'file:///photos/stale.jpg' });
    }));
    const { result, rerender } = renderHook(({ date }) => useDayPhoto(date), { initialProps: { date: DAY } });
    rerender({ date: OTHER });
    await waitFor(() => expect(result.current.status).toBe('shown'));
    await act(async () => {
        release();
    });
    expect(result.current.photo.uri).toBe('file:///photos/other.jpg');
});

it('a second editor open on the same day shows the change, and one on another day is left alone', async () => {
    const today = renderHook(() => useDayPhoto(DAY));
    const sheet = renderHook(() => useDayPhoto(DAY));
    const other = renderHook(() => useDayPhoto(OTHER));
    await settled(today.result);
    await settled(sheet.result);
    await settled(other.result);
    const loadsOfOther = storage.getDayPhoto.mock.calls.filter(([date]) => date === OTHER).length;
    pickDayPhoto.mockResolvedValueOnce({ uri: 'file:///cache/picked.jpg' });
    await act(async () => {
        await sheet.result.current.choose();
    });
    await waitFor(() => expect(today.result.current.status).toBe('shown'));
    expect(today.result.current.photo).toEqual(sheet.result.current.photo);
    expect(storage.getDayPhoto.mock.calls.filter(([date]) => date === OTHER)).toHaveLength(loadsOfOther);
});

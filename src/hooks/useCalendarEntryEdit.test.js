/**
 * @fileoverview The calendar sheet's save carries the grade and note the sheet opened with (audit rows 54,
 * 64), and once the write settles the calendar shows what the phone holds (row 82).
 * @module hooks/useCalendarEntryEdit.test
 */
import { act, renderHook } from '@testing-library/react-native';
import { Alert } from 'react-native';
import { useCalendarEntryEdit } from './useCalendarEntryEdit';
const mockGetEntry = jest.fn();
const mockUpsertEntry = jest.fn();
jest.mock('../storage/entries', () => ({
    getEntry: (...a) => mockGetEntry(...a),
    upsertEntry: (...a) => mockUpsertEntry(...a),
    createEntry: (date, mood, note) => ({ date, mood, note, createdAt: 1, updatedAt: 1 }),
}));
jest.mock('../system/haptics', () => ({ haptics: { select: jest.fn(), success: jest.fn(), error: jest.fn() } }));
jest.mock('../perf', () => ({
    perfProbe: { enabled: false, nowMs: () => 0, setCulpritPhase: jest.fn(), measureSince: jest.fn(), breadcrumb: jest.fn() },
}));
describe('useCalendarEntryEdit', () => {
    it("saves with the grade and note the sheet opened with, whatever the person chose since", async () => {
        mockGetEntry.mockResolvedValue({ date: '2026-06-15', mood: 'A', note: 'opened with', createdAt: 1, updatedAt: 2 });
        mockUpsertEntry.mockResolvedValue(undefined);
        const { result } = renderHook(() => useCalendarEntryEdit({
            initialSelectedDate: '2026-06-15',
            mountedRef: { current: true },
            entriesRevisionRef: { current: 0 },
            setEntriesByMonthKey: jest.fn(),
            reduceMotion: true,
            onEntriesMutated: jest.fn(),
        }));
        await act(async () => {
            await result.current.handlePressDate('2026-06-15');
        });
        act(() => {
            result.current.setEditMood('C');
            result.current.setEditNote('typed');
        });
        await act(async () => {
            await result.current.handleSave();
        });
        expect(mockUpsertEntry).toHaveBeenCalledWith(expect.objectContaining({ date: '2026-06-15', mood: 'C', note: 'typed', baseMood: 'A', baseNote: 'opened with' }));
    });

    // Row 82: the calendar shows the sheet's values before the write. A save that writes nothing, on a
    // day a sync removed while the sheet was open (row 75), or a write that fails, must not leave the
    // calendar showing a day the phone doesn't hold.
    const day = '2026-06-15';
    const opened = { date: day, mood: 'A', note: 'opened with', createdAt: 1, updatedAt: 2 };
    async function saveOnCalendar({ stored, write, chosenMood }) {
        let shown = { '2026-06': { [day]: opened } };
        const setEntriesByMonthKey = jest.fn((update) => { shown = typeof update === 'function' ? update(shown) : update; });
        mockGetEntry.mockResolvedValueOnce(opened);
        const { result } = renderHook(() => useCalendarEntryEdit({
            initialSelectedDate: day,
            mountedRef: { current: true },
            entriesRevisionRef: { current: 0 },
            setEntriesByMonthKey,
            reduceMotion: true,
            onEntriesMutated: jest.fn(),
        }));
        await act(async () => {
            await result.current.handlePressDate(day);
        });
        if (chosenMood)
            act(() => result.current.setEditMood(chosenMood));
        mockGetEntry.mockResolvedValue(stored);
        mockUpsertEntry.mockImplementation(write);
        await act(async () => {
            await result.current.handleSave();
            for (let i = 0; i < 5; i += 1)
                await new Promise((resolve) => setImmediate(resolve));
        });
        return shown['2026-06'][day] ?? null;
    }

    it('drops a day a sync removed while the sheet was open, when its save writes nothing', async () => {
        expect(await saveOnCalendar({ stored: null, write: async () => null })).toBeNull();
    });

    it('shows what the phone still holds when the save fails', async () => {
        const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => { });
        try {
            const shown = await saveOnCalendar({ stored: opened, write: async () => { throw new Error('disk full'); }, chosenMood: 'C' });
            expect(shown).toMatchObject({ mood: 'A', note: 'opened with' });
            expect(alert).toHaveBeenCalled();
        }
        finally {
            alert.mockRestore();
        }
    });

    it('keeps showing the saved grade when the save writes it', async () => {
        const saved = { date: day, mood: 'C', note: 'opened with', createdAt: 1, updatedAt: 9 };
        expect(await saveOnCalendar({ stored: saved, write: async () => saved, chosenMood: 'C' })).toMatchObject({ mood: 'C', note: 'opened with' });
    });
});

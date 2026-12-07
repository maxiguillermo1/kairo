/**
 * @fileoverview The calendar sheet's save carries the grade and note the sheet opened with (audit rows 54, 64).
 * @module hooks/useCalendarEntryEdit.test
 */
import { act, renderHook } from '@testing-library/react-native';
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
});

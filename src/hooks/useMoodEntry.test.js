/**
 * @fileoverview useMoodEntry: load/save wiring against storage façade.
 * @module hooks/useMoodEntry.test
 */
import { act, renderHook, waitFor } from '@testing-library/react-native';
import { notifyPullApplied } from '../cloud/sync/pullApplied';
import { useMoodEntry } from './useMoodEntry';
const mockGetEntry = jest.fn();
const mockPeekEntry = jest.fn();
const mockUpsertEntry = jest.fn();
const mockCreateEntry = jest.fn();
jest.mock('../storage/entries', () => ({
    getEntry: (...a) => mockGetEntry(...a),
    peekEntryFromSessionCache: (...a) => mockPeekEntry(...a),
    upsertEntry: (...a) => mockUpsertEntry(...a),
    createEntry: (...a) => mockCreateEntry(...a),
}));
jest.mock('../security', () => ({
    logger: { warn: jest.fn(), perf: jest.fn(), info: jest.fn(), error: jest.fn() },
}));
describe('useMoodEntry', () => {
    const day = '2026-06-15';
    beforeEach(() => {
        jest.clearAllMocks();
        mockPeekEntry.mockReturnValue(undefined);
        mockGetEntry.mockResolvedValue(null);
        mockUpsertEntry.mockResolvedValue(undefined);
        mockCreateEntry.mockImplementation((date, mood, note) => ({
            date,
            mood,
            note,
            createdAt: 1,
            updatedAt: 1,
        }));
    });
    // Row 67: Today loads the day on focus. A pull that lands while it is open shows the other phone's
    // grade and note, unless the person has started changing them here.
    it('shows what a pull brought while Today is open and untouched', async () => {
        const { result } = renderHook(() => useMoodEntry({ date: day }));
        await act(async () => {
            await result.current.load();
        });
        mockPeekEntry.mockReturnValue({ date: day, mood: 'A', note: 'from the other phone', createdAt: 1, updatedAt: 2 });
        await act(async () => {
            notifyPullApplied();
        });
        await waitFor(() => expect({ mood: result.current.mood, note: result.current.note }).toEqual({ mood: 'A', note: 'from the other phone' }));
    });
    it('keeps what the person is changing when a pull lands', async () => {
        const { result } = renderHook(() => useMoodEntry({ date: day }));
        await act(async () => {
            await result.current.load();
        });
        act(() => {
            result.current.setNote('half a thought');
        });
        mockPeekEntry.mockReturnValue({ date: day, mood: 'A', note: 'from the other phone', createdAt: 1, updatedAt: 2 });
        await act(async () => {
            notifyPullApplied();
            await Promise.resolve();
        });
        expect({ mood: result.current.mood, note: result.current.note }).toEqual({ mood: null, note: 'half a thought' });
    });
    // A pull merge holds the entries lock, so a save made during it writes after the pull lands. The
    // editor must not show the older entry the pull left while that save waits.
    it('keeps the saved grade and note while the save waits behind a pull', async () => {
        let finishWrite;
        mockUpsertEntry.mockImplementationOnce(() => new Promise((resolve) => (finishWrite = resolve)));
        const { result } = renderHook(() => useMoodEntry({ date: day }));
        await act(async () => {
            await result.current.load();
        });
        act(() => {
            result.current.setMood('B');
        });
        await act(async () => {
            await result.current.save();
        });
        mockPeekEntry.mockReturnValue({ date: day, mood: 'C', note: 'older', createdAt: 1, updatedAt: 2 });
        await act(async () => {
            notifyPullApplied();
            await Promise.resolve();
        });
        expect({ mood: result.current.mood, note: result.current.note }).toEqual({ mood: 'B', note: '' });
        await act(async () => {
            finishWrite();
        });
    });
    it('load hydrates mood and note from getEntry', async () => {
        mockGetEntry.mockResolvedValue({
            date: day,
            mood: 'A',
            note: 'hello',
            createdAt: 1,
            updatedAt: 2,
        });
        const { result } = renderHook(() => useMoodEntry({ date: day }));
        await waitFor(() => {
            expect(result.current.mood).toBe('A');
            expect(result.current.note).toBe('hello');
            expect(result.current.isExisting).toBe(true);
        });
    });
    // Rows 54 and 64: the save says which grade and text the editor started from, so what the person
    // didn't touch doesn't count as a change.
    it('save passes the grade and note it loaded as the base, and the saved ones after a save', async () => {
        mockGetEntry.mockResolvedValue({ date: day, mood: 'A', note: 'hello', createdAt: 1, updatedAt: 2 });
        const { result } = renderHook(() => useMoodEntry({ date: day }));
        await waitFor(() => expect(result.current.note).toBe('hello'));
        act(() => result.current.setMood('B'));
        await act(async () => {
            await result.current.save();
        });
        expect(mockUpsertEntry).toHaveBeenLastCalledWith(expect.objectContaining({ mood: 'B', note: 'hello', baseMood: 'A', baseNote: 'hello' }));
        act(() => result.current.setNote('hello again'));
        await act(async () => {
            await result.current.save();
        });
        expect(mockUpsertEntry).toHaveBeenLastCalledWith(expect.objectContaining({ mood: 'B', note: 'hello again', baseMood: 'B', baseNote: 'hello' }));
        await act(async () => {
            await result.current.save();
        });
        expect(mockUpsertEntry).toHaveBeenLastCalledWith(expect.objectContaining({ mood: 'B', note: 'hello again', baseMood: 'B', baseNote: 'hello again' }));
    });
    it('load swallows storage errors without throwing', async () => {
        mockGetEntry.mockRejectedValueOnce(new Error('io'));
        const { result } = renderHook(() => useMoodEntry({ date: day }));
        await act(async () => {
            await result.current.load();
        });
        expect(result.current.mood).toBeNull();
        expect(result.current.note).toBe('');
    });
});

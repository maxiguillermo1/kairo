/**
 * @fileoverview useMoodEntry: load/save wiring against storage façade.
 * @module hooks/useMoodEntry.test
 */
import { act, renderHook, waitFor } from '@testing-library/react-native';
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

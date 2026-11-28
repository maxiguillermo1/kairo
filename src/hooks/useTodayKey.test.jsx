/**
 * @fileoverview useTodayKey: midnight rollover without polling, foreground resync, cleanup.
 * `npm test` pins TZ=America/Los_Angeles, so 2026-11-01 is a 25-hour (DST fall-back) day.
 */
import { act, renderHook } from '@testing-library/react-native';
import { AppState } from 'react-native';
import { useTodayKey } from './useTodayKey';
const at = (y, m0, d, h = 0, min = 0, s = 0) => new Date(y, m0, d, h, min, s);
describe('useTodayKey', () => {
    let appStateListener;
    let removeAppStateListener;
    beforeEach(() => {
        jest.useFakeTimers();
        appStateListener = null;
        removeAppStateListener = jest.fn();
        jest.spyOn(AppState, 'addEventListener').mockImplementation((_type, fn) => {
            appStateListener = fn;
            return { remove: removeAppStateListener };
        });
    });
    afterEach(() => {
        jest.useRealTimers();
        jest.restoreAllMocks();
    });
    it('starts on the local day', () => {
        jest.setSystemTime(at(2026, 10, 28, 9, 30));
        const { result } = renderHook(() => useTodayKey());
        expect(result.current.todayKey).toBe('2026-11-28');
        expect(result.current.todayKeyRef.current).toBe('2026-11-28');
    });
    it('flips at local midnight and keeps rolling over on later days', () => {
        jest.setSystemTime(at(2026, 10, 28, 23, 59, 59));
        const { result } = renderHook(() => useTodayKey());
        expect(result.current.todayKey).toBe('2026-11-28');
        act(() => jest.advanceTimersByTime(1000));
        expect(result.current.todayKey).toBe('2026-11-29');
        act(() => jest.advanceTimersByTime(24 * 60 * 60 * 1000));
        expect(result.current.todayKey).toBe('2026-11-30');
    });
    it('rolls over at the real midnight across the 25-hour DST fall-back day', () => {
        jest.setSystemTime(at(2026, 9, 31, 23, 59, 59));
        const { result } = renderHook(() => useTodayKey());
        act(() => jest.advanceTimersByTime(1000));
        expect(result.current.todayKey).toBe('2026-11-01');
        // 24 h after midnight is still 23:00 on Nov 1 (the day has 25 hours).
        act(() => jest.advanceTimersByTime(24 * 60 * 60 * 1000));
        expect(result.current.todayKey).toBe('2026-11-01');
        act(() => jest.advanceTimersByTime(60 * 60 * 1000));
        expect(result.current.todayKey).toBe('2026-11-02');
    });
    it('catches up when the app returns to the foreground after midnight', () => {
        jest.setSystemTime(at(2026, 10, 28, 22, 0));
        const { result } = renderHook(() => useTodayKey());
        // Backgrounded overnight: the clock moves on but the JS timer never fired.
        jest.setSystemTime(at(2026, 10, 29, 7, 0));
        expect(result.current.todayKey).toBe('2026-11-28');
        act(() => appStateListener('active'));
        expect(result.current.todayKey).toBe('2026-11-29');
    });
    it('ignores non-active app state changes', () => {
        jest.setSystemTime(at(2026, 10, 28, 22, 0));
        const { result } = renderHook(() => useTodayKey());
        jest.setSystemTime(at(2026, 10, 29, 7, 0));
        act(() => appStateListener('background'));
        expect(result.current.todayKey).toBe('2026-11-28');
    });
    it('clears its timer and listener on unmount', () => {
        jest.setSystemTime(at(2026, 10, 28, 12, 0));
        const { unmount } = renderHook(() => useTodayKey());
        expect(jest.getTimerCount()).toBe(1);
        unmount();
        expect(jest.getTimerCount()).toBe(0);
        expect(removeAppStateListener).toHaveBeenCalledTimes(1);
    });
});

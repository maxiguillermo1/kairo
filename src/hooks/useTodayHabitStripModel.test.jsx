import { jsx as _jsx } from "react/jsx-runtime";
/**
 * @fileoverview Today habit strip: no marked-day count reads (Habits screen owns that contract).
 * @module hooks/useTodayHabitStripModel.test
 */
import React from 'react';
import { act, renderHook, waitFor } from '@testing-library/react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import * as habitSelections from '../data/storage/habitSelectionsStorage';
import * as settingsStorage from '../data/storage/settingsStorage';
import * as storage from '../storage';
import { AppThemeProvider } from '../theme';
import { resetPersistenceBootstrapForTests } from '../data/persistence/bootstrap';
import { notifyPullApplied } from '../cloud/sync/pullApplied';
import { useTodayHabitStripModel } from './useTodayHabitStripModel';
const mockUseIsFocused = jest.fn(() => true);
jest.mock('@react-navigation/native', () => ({
    useIsFocused: () => mockUseIsFocused(),
}));
globalThis.IS_REACT_ACT_ENVIRONMENT = true;
function TestWrapper({ children }) {
    return _jsx(AppThemeProvider, { children: children });
}
describe('useTodayHabitStripModel', () => {
    const day = '2026-05-20';
    beforeEach(async () => {
        mockUseIsFocused.mockReturnValue(true);
        await AsyncStorage.clear();
        resetPersistenceBootstrapForTests();
        storage.resetHabitSelectionsStorageSessionStateForTests();
        storage.resetHabitTrackingStorageSessionStateForTests();
        await settingsStorage.setHabitsEnabled(true);
    });
    it('never calls getHabitMarkedDayCounts on focus load', async () => {
        const spy = jest.spyOn(habitSelections, 'getHabitMarkedDayCounts');
        const { result } = renderHook(() => useTodayHabitStripModel(day), { wrapper: TestWrapper });
        await act(async () => {
            await waitFor(() => expect(result.current.trackedReady).toBe(true));
        });
        expect(spy).not.toHaveBeenCalled();
        spy.mockRestore();
    });
    it('never calls getHabitMarkedDayCounts after a successful toggle', async () => {
        const spy = jest.spyOn(habitSelections, 'getHabitMarkedDayCounts');
        const { result } = renderHook(() => useTodayHabitStripModel(day), { wrapper: TestWrapper });
        await act(async () => {
            await waitFor(() => expect(result.current.trackedReady).toBe(true));
        });
        spy.mockClear();
        await act(async () => {
            await result.current.onToggle('workout');
        });
        expect(spy).not.toHaveBeenCalled();
        spy.mockRestore();
    });
    // Row 67: the strip loads on focus. A pull that lands while Today is open must show too.
    it('shows a check-off a pull brought while Today is open', async () => {
        const { result } = renderHook(() => useTodayHabitStripModel(day), { wrapper: TestWrapper });
        await act(async () => {
            await waitFor(() => expect(result.current.trackedReady).toBe(true));
        });
        await habitSelections.setHabitChecked(day, 'workout', true);
        await act(async () => {
            notifyPullApplied();
        });
        await waitFor(() => expect(result.current.selected.has('workout')).toBe(true));
    });
    // Row 66: the strip doesn't hear about a pull. A tap must do what the person saw, not flip what
    // the phone holds, or another phone's check-off is undone and the tap seems to bounce back.
    it('a tap checks a habit shown unchecked, even when a sync checked it after the strip loaded', async () => {
        const { result } = renderHook(() => useTodayHabitStripModel(day), { wrapper: TestWrapper });
        await act(async () => {
            await waitFor(() => expect(result.current.trackedReady).toBe(true));
        });
        expect(result.current.selected.has('workout')).toBe(false);
        await habitSelections.setHabitChecked(day, 'workout', true);
        await act(async () => {
            await result.current.onToggle('workout');
        });
        expect(await habitSelections.getHabitSelectionsForDate(day)).toContain('workout');
        expect(result.current.selected.has('workout')).toBe(true);
    });
});

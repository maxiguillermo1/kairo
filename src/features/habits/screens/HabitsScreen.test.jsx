/**
 * @fileoverview The Habits screen doesn't hear about a pull, so its taps send what the person saw and
 * meant, applied to what the phone holds now (audit row 66).
 */
import React from 'react';
import { act, fireEvent, render, waitFor } from '@testing-library/react-native';
import { getHabitSelectionsForDate, getTrackedHabitIds, mergeTrackedHabitsForSync, setHabitChecked, setHabitsEnabled } from '@/storage';
import { AppThemeProvider } from '@/theme';
import { notifyPullApplied } from '../../../cloud/sync/pullApplied';
import HabitsScreen from './HabitsScreen';

const DAY = '2026-12-07';
jest.mock('@/hooks/useTodayKey', () => ({ useTodayKey: () => ({ todayKey: '2026-12-07' }) }));
jest.mock('react-native-safe-area-context', () => require('react-native-safe-area-context/jest/mock').default);
jest.mock('@/system/haptics', () => {
    const { haptics: actual } = jest.requireActual('@/system/haptics');
    return { haptics: Object.fromEntries(Object.keys(actual).map((kind) => [kind, jest.fn()])) };
});
// The screen loads when it gains focus, as it does once here.
jest.mock('@react-navigation/native', () => ({
    ...jest.requireActual('@react-navigation/native'),
    useNavigation: () => ({ goBack: jest.fn(), navigate: jest.fn() }),
    useFocusEffect: (effect) => require('react').useEffect(effect, [effect]),
}));

const renderScreen = () => render(React.createElement(AppThemeProvider, null, React.createElement(HabitsScreen)));

describe('HabitsScreen', () => {
    beforeEach(async () => {
        await setHabitsEnabled(true);
        await setHabitChecked(DAY, 'workout', false);
        await mergeTrackedHabitsForSync(() => ({ ids: ['workout', 'meditate'], syncTimes: {} }));
    });

    it('a tap checks a habit shown unchecked, even when a sync checked it after the screen loaded', async () => {
        const screen = renderScreen();
        const row = () => screen.getByLabelText(/^Workout done today/);
        await waitFor(() => expect(row().props.accessibilityState.checked).toBe(false));
        await setHabitChecked(DAY, 'workout', true);
        await act(async () => {
            fireEvent.press(row());
        });
        await waitFor(() => expect(row().props.accessibilityState.checked).toBe(true));
        expect(await getHabitSelectionsForDate(DAY)).toContain('workout');
    });

    // Row 67: the screen loads on focus. A pull that lands while it is open must show too.
    it('shows a check-off a pull brought while the screen is open', async () => {
        const screen = renderScreen();
        const row = () => screen.getByLabelText(/^Workout done today/);
        await waitFor(() => expect(row().props.accessibilityState.checked).toBe(false));
        await setHabitChecked(DAY, 'workout', true);
        await act(async () => {
            notifyPullApplied();
        });
        await waitFor(() => expect(row().props.accessibilityState.checked).toBe(true));
    });
    it('a switch turns one habit off and keeps a habit a sync turned on after the screen loaded', async () => {
        const screen = renderScreen();
        await waitFor(() => expect(screen.getByLabelText('Show Read Book on Today').props.value).toBe(false));
        await mergeTrackedHabitsForSync(() => ({ ids: ['workout', 'read_book', 'meditate'], syncTimes: {} }));
        await act(async () => {
            fireEvent(screen.getByLabelText('Show Meditate on Today'), 'valueChange', false);
        });
        await waitFor(async () => expect(await getTrackedHabitIds()).toEqual(['workout', 'read_book']));
    });
});

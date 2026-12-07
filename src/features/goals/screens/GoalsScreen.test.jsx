/**
 * @fileoverview Goals screen changes to a goal go through the storage calls that touch only what
 * changed, never through a whole goal saved from the list's copy (audit row 65).
 */
import React from 'react';
import { Alert } from 'react-native';
import { act, fireEvent, render } from '@testing-library/react-native';
import { resumeGoal, setGoalLength, upsertGoal } from '@/storage';
import GoalsScreen from './GoalsScreen';

const mockGoals = { current: [] };
jest.mock('@/hooks', () => ({
    ...jest.requireActual('@/hooks'),
    useGoalsFocusLoad: () => ({ goals: mockGoals.current, reload: jest.fn(async () => undefined) }),
}));
jest.mock('@/storage', () => ({
    ...jest.requireActual('@/storage'),
    setGoalLength: jest.fn(async () => null),
    resumeGoal: jest.fn(async () => null),
    upsertGoal: jest.fn(async () => null),
}));
jest.mock('react-native-safe-area-context', () => require('react-native-safe-area-context/jest/mock').default);
jest.mock('@react-navigation/native', () => ({
    ...jest.requireActual('@react-navigation/native'),
    useNavigation: () => ({ goBack: jest.fn(), navigate: jest.fn() }),
    useRoute: () => ({ params: {} }),
    useFocusEffect: () => undefined,
}));

// The list's copy, loaded before another phone's log for 2026-12-06 arrived.
const listed = (status) => ({
    id: 'goal-run',
    type: 'habit',
    status,
    title: 'Run',
    category: 'fitness',
    customCategory: null,
    accentColor: '#FF9500',
    progress: { currentValue: 0, targetValue: 1000, unit: '', frequency: 'daily' },
    reminder: null,
    milestones: [],
    history: [],
    notes: '',
    durationDays: null,
    createdAt: 1,
    updatedAt: 1,
    completedAt: null,
    archivedAt: status === 'archived' ? 2 : null,
});

/** Opens the goal's options and taps one of them. */
async function chooseOption(screen, text) {
    const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => undefined);
    fireEvent(screen.getByLabelText(/^Run, \d+% complete$/), 'longPress');
    const options = alert.mock.calls.find(([title]) => title === 'Goal options')[2];
    alert.mockRestore();
    await act(async () => {
        await options.find((option) => option.text === text).onPress();
    });
}

describe('GoalsScreen', () => {
    beforeEach(() => jest.clearAllMocks());

    it("saves a new length as the length alone, not the list's copy of the goal", async () => {
        mockGoals.current = [listed('active')];
        const screen = render(React.createElement(GoalsScreen));
        await chooseOption(screen, 'Change length');
        fireEvent.changeText(screen.getByLabelText('Goal length in days'), '30');
        await act(async () => {
            fireEvent.press(screen.getByLabelText('Save goal length'));
        });
        expect(setGoalLength).toHaveBeenCalledWith('goal-run', 30);
        expect(upsertGoal).not.toHaveBeenCalled();
    });

    it('makes a goal never ending, and resumes a paused one, by id', async () => {
        mockGoals.current = [listed('active')];
        const active = render(React.createElement(GoalsScreen));
        await chooseOption(active, 'Never ending');
        expect(setGoalLength).toHaveBeenCalledWith('goal-run', null);
        active.unmount();
        mockGoals.current = [listed('archived')];
        const paused = render(React.createElement(GoalsScreen));
        await chooseOption(paused, 'Resume');
        expect(resumeGoal).toHaveBeenCalledWith('goal-run');
        expect(upsertGoal).not.toHaveBeenCalled();
    });
});

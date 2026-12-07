/**
 * @fileoverview The Goals list loads on focus, and again when a pull lands while it is open (row 67).
 * @module hooks/useGoalsFocusLoad.test
 */
import { act, renderHook, waitFor } from '@testing-library/react-native';
import { createGoal } from '../storage';
import { notifyPullApplied } from '../cloud/sync/pullApplied';
import { useGoalsFocusLoad } from './useGoalsFocusLoad';
jest.mock('@react-navigation/native', () => {
    const React = require('react');
    return { ...jest.requireActual('@react-navigation/native'), useFocusEffect: (effect) => React.useEffect(effect, [effect]) };
});
const habitGoal = (title) => ({ title, type: 'habit', progress: { currentValue: 0, targetValue: 10, unit: '', frequency: 'daily' } });
describe('useGoalsFocusLoad', () => {
    it('shows a goal a pull brought while the list is open', async () => {
        await createGoal(habitGoal('Run'));
        const { result } = renderHook(() => useGoalsFocusLoad());
        await waitFor(() => expect(result.current.goals.map((g) => g.title)).toEqual(['Run']));
        await createGoal(habitGoal('Read'));
        await act(async () => {
            notifyPullApplied();
        });
        await waitFor(() => expect(result.current.goals.map((g) => g.title).sort()).toEqual(['Read', 'Run']));
    });
});

import { jsx as _jsx } from "react/jsx-runtime";
/**
 * @fileoverview Touchable's pressed feedback: a scroll cancels it on the pressed control only.
 *
 * Audit row 10. Every Touchable listens to the interaction queue, and a calendar month shows 28 to 31
 * of them. Counting the spring-back animations a scroll start begins is the breadcrumb the audit
 * asked for; frame times on a phone are not measured here.
 */
import { fireEvent, render } from '@testing-library/react-native';
import { View } from 'react-native';
import { withTiming } from 'react-native-reanimated';
import { interactionQueue } from './interactionQueue';
import { Touchable } from './touchable';

jest.mock('react-native-reanimated', () => {
    const actual = jest.requireActual('react-native-reanimated');
    return { __esModule: true, ...actual, withTiming: jest.fn((...args) => actual.withTiming(...args)) };
});

// A spring back to full size, the one animation a cancel starts.
const cancels = () => withTiming.mock.calls.filter(([toValue]) => toValue === 1).length;

function renderCells(count) {
    return render(_jsx(View, { children: Array.from({ length: count }, (_, day) => _jsx(Touchable, { onPress: () => undefined, accessibilityRole: 'button', accessibilityLabel: `Day ${day + 1}` }, day)) }));
}

describe('Touchable', () => {
    beforeEach(() => {
        interactionQueue.reset();
        withTiming.mockClear();
    });

    it('starts no animation on idle cells when a scroll begins', () => {
        renderCells(31);
        interactionQueue.setUserScrolling(true);
        interactionQueue.setMomentum(true);
        interactionQueue.setUserScrolling(false);
        expect(cancels()).toBe(0);
    });

    it('springs a pressed cell back when a scroll begins, once', () => {
        const { getByLabelText } = renderCells(31);
        fireEvent(getByLabelText('Day 4'), 'pressIn');
        withTiming.mockClear();
        interactionQueue.setUserScrolling(true);
        interactionQueue.setMomentum(true);
        expect(cancels()).toBe(1);
    });

    it('leaves a released cell alone', () => {
        const { getByLabelText } = renderCells(31);
        const day = getByLabelText('Day 4');
        fireEvent(day, 'pressIn');
        fireEvent(day, 'pressOut');
        withTiming.mockClear();
        interactionQueue.setUserScrolling(true);
        expect(cancels()).toBe(0);
    });
});

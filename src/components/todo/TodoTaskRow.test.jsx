import { jsx as _jsx } from "react/jsx-runtime";
/**
 * @fileoverview One reminder row: completing it, deleting it, and its drag handle.
 */
import { fireEvent, render } from '@testing-library/react-native';
import { GestureHandlerRootView } from 'react-native-gesture-handler';
import { haptics } from '../../system/haptics';
import { TodoTaskRow } from './TodoTaskRow';

jest.mock('../../system/haptics', () => {
    const { haptics: actual } = jest.requireActual('../../system/haptics');
    return { haptics: Object.fromEntries(Object.keys(actual).map((kind) => [kind, jest.fn()])) };
});

jest.mock('../../theme', () => ({
    ...jest.requireActual('../../theme'),
    useAppTheme: () => ({
        system: {
            secondaryBackground: '#fff',
            separator: '#ccc',
            label: '#000',
            secondaryLabel: '#666',
            tertiaryLabel: '#999',
            orange: '#f90',
            green: '#0a0',
            blue: '#00f',
            red: '#f00',
        },
    }),
}));

const item = { id: 'r1', title: 'Water the plants', done: false, reminderMinutes: null };

function renderRow(props = {}) {
    const handlers = { onToggle: jest.fn(), onDelete: jest.fn(), drag: jest.fn() };
    // The app renders every screen inside GestureHandlerRootView (RootApp), and Gesture Handler 3 requires it.
    const view = render(_jsx(GestureHandlerRootView, { style: { flex: 1 }, children: _jsx(TodoTaskRow, { item, dayKey: '2026-12-07', showSeparator: false, isDragging: false, ...handlers, ...props }) }));
    return { ...view, ...handlers };
}

describe('TodoTaskRow', () => {
    it('marks the reminder done', () => {
        const { getByLabelText, onToggle } = renderRow();
        fireEvent.press(getByLabelText('Mark Water the plants as done'));
        expect(onToggle).toHaveBeenCalledWith('r1', true);
    });

    // Gesture Handler 3 lets the action take touches only once the row is swiped open, which needs a
    // real gesture. Closed, a tap there must not delete.
    it('keeps the swipe action out of reach until the row is swiped open', () => {
        const { getByLabelText, onDelete } = renderRow();
        fireEvent.press(getByLabelText('Delete Water the plants'));
        expect(onDelete).not.toHaveBeenCalled();
    });

    it('deletes from the VoiceOver action', () => {
        const { getByLabelText, onDelete } = renderRow();
        fireEvent(getByLabelText('Mark Water the plants as done'), 'accessibilityAction', { nativeEvent: { actionName: 'delete' } });
        expect(onDelete).toHaveBeenCalledWith('r1');
    });

    it('starts a drag from a long press on the handle', () => {
        const { getByLabelText, drag } = renderRow();
        fireEvent(getByLabelText('Reorder task'), 'longPress');
        expect(drag).toHaveBeenCalledTimes(1);
    });

    // The list's drag start gives the one haptic, with the lift (TodoScreen.test.jsx).
    it('leaves the drag haptic to the list', () => {
        haptics.sheet.mockClear();
        const { getByLabelText } = renderRow();
        fireEvent(getByLabelText('Reorder task'), 'longPress');
        expect(haptics.sheet).not.toHaveBeenCalled();
    });
});

/**
 * @fileoverview The Reminders list: open reminders in their order, a drop saves the new order, and a
 * long press on a row's handle starts its drag.
 */
import React from 'react';
import { act, fireEvent, render } from '@testing-library/react-native';
import { GestureHandlerRootView } from 'react-native-gesture-handler';
import ReorderableList from 'react-native-reorderable-list';
import { isWorkletFunction } from 'react-native-worklets';
import { haptics } from '@/system/haptics';
import TodoScreen from './TodoScreen';

const mockTodos = { current: null };
jest.mock('@/hooks/useDayTodos', () => ({ useDayTodos: () => mockTodos.current }));
jest.mock('react-native-safe-area-context', () => require('react-native-safe-area-context/jest/mock').default);
jest.mock('@/system/haptics', () => {
    const { haptics: actual } = jest.requireActual('@/system/haptics');
    return { haptics: Object.fromEntries(Object.keys(actual).map((kind) => [kind, jest.fn()])) };
});
jest.mock('@react-navigation/native', () => ({
    ...jest.requireActual('@react-navigation/native'),
    useNavigation: () => ({ goBack: jest.fn(), navigate: jest.fn() }),
    useRoute: () => ({ params: { date: '2026-12-07' } }),
    useFocusEffect: () => undefined,
}));

const reminder = (id, title, done = false) => ({ id, title, done, reminderMinutes: null });

function todosWith(items) {
    return {
        items,
        busy: false,
        loaded: true,
        reload: jest.fn(async () => undefined),
        add: jest.fn(async () => undefined),
        toggleDone: jest.fn(async () => undefined),
        setReminder: jest.fn(async () => undefined),
        remove: jest.fn(async () => undefined),
        clearCompleted: jest.fn(async () => undefined),
        reorderOpen: jest.fn(async () => undefined),
    };
}

// The app renders every screen inside GestureHandlerRootView (RootApp), and Gesture Handler 3 requires it.
const renderScreen = () => render(React.createElement(GestureHandlerRootView, { style: { flex: 1 } }, React.createElement(TodoScreen)));

const openTitles = (screen) => screen.getAllByLabelText(/^Mark .* as done$/).map((node) => node.props.accessibilityLabel);

describe('TodoScreen', () => {
    beforeEach(() => {
        mockTodos.current = todosWith([
            reminder('a', 'Call the bank'),
            reminder('b', 'Water the plants'),
            reminder('c', 'Pack for the trip'),
            reminder('d', 'Buy stamps', true),
        ]);
    });

    it('lists the open reminders in their order, and the finished ones apart', () => {
        const screen = renderScreen();
        expect(openTitles(screen)).toEqual([
            'Mark Call the bank as done',
            'Mark Water the plants as done',
            'Mark Pack for the trip as done',
        ]);
        expect(screen.getByLabelText('Mark Buy stamps as not done')).toBeTruthy();
    });

    it('saves the new order when a row is dropped somewhere else', async () => {
        const screen = renderScreen();
        await act(async () => {
            await screen.UNSAFE_getByType(ReorderableList).props.onReorder({ from: 0, to: 2 });
        });
        expect(mockTodos.current.reorderOpen).toHaveBeenCalledWith(['b', 'c', 'a']);
    });

    // The list calls these on the UI thread, where a plain function crashes the app. Jest runs
    // everything on one thread, so only this check would notice.
    it('hands the list worklets for the drag callbacks it runs on the UI thread', () => {
        const list = renderScreen().UNSAFE_getByType(ReorderableList);
        expect(isWorkletFunction(list.props.onDragStart)).toBe(true);
        expect(isWorkletFunction(list.props.onDragEnd)).toBe(true);
    });

    it('starts a drag on the row whose handle is held', async () => {
        const screen = renderScreen();
        const handles = screen.getAllByLabelText('Reorder task');
        expect(handles).toHaveLength(3);
        await act(async () => {
            fireEvent(handles[1], 'longPress');
            // The list starts a drag on its UI-thread frame, which Worklets' Jest mock runs on a timer.
            await new Promise((resolve) => setTimeout(resolve, 50));
        });
        const dragging = screen.UNSAFE_getAllByProps({ isDragging: true });
        expect(dragging.map((row) => row.props.item.id)).toEqual(['b']);
    });

    // The handle's long press and the list's drag start each asked for one; the haptics cooldown
    // hid the second only when the drag started within 120 ms.
    it('gives one haptic when a drag starts', async () => {
        const screen = renderScreen();
        haptics.sheet.mockClear();
        await act(async () => {
            fireEvent(screen.getAllByLabelText('Reorder task')[0], 'longPress');
            await new Promise((resolve) => setTimeout(resolve, 50));
        });
        expect(screen.UNSAFE_getAllByProps({ isDragging: true }).map((row) => row.props.item.id)).toEqual(['a']);
        expect(haptics.sheet).toHaveBeenCalledTimes(1);
    });
});

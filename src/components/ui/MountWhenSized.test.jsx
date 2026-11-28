import { jsx as _jsx } from "react/jsx-runtime";
/**
 * @fileoverview MountWhenSized keeps virtualized lists out of 0×0 (hidden, preloaded) slots.
 * @module components/ui/MountWhenSized.test
 */
import React from 'react';
import { Text } from 'react-native';
import { fireEvent, render } from '@testing-library/react-native';
import { MountWhenSized } from './MountWhenSized';
function layout(height) {
    return { nativeEvent: { layout: { x: 0, y: 0, width: 402, height } } };
}
function renderSlot(onHeight = jest.fn()) {
    const utils = render(_jsx(MountWhenSized, { testID: "slot", onHeight: onHeight, children: _jsx(Text, { children: "list" }) }));
    return { ...utils, onHeight, slot: () => utils.getByTestId('slot') };
}
describe('MountWhenSized', () => {
    it('does not mount children before the slot has been laid out', () => {
        const { queryByText } = renderSlot();
        expect(queryByText('list')).toBeNull();
    });
    it('does not mount children while the slot is 0 high (hidden, preloaded tab)', () => {
        const { queryByText, slot, onHeight } = renderSlot();
        fireEvent(slot(), 'layout', layout(0));
        expect(queryByText('list')).toBeNull();
        expect(onHeight).not.toHaveBeenCalled();
    });
    it('mounts children once the slot has a real height and reports it', () => {
        const { queryByText, slot, onHeight } = renderSlot();
        fireEvent(slot(), 'layout', layout(640));
        expect(queryByText('list')).not.toBeNull();
        expect(onHeight).toHaveBeenLastCalledWith(640);
    });
    it('keeps children mounted when the slot is hidden again', () => {
        const { queryByText, slot } = renderSlot();
        fireEvent(slot(), 'layout', layout(640));
        fireEvent(slot(), 'layout', layout(0));
        expect(queryByText('list')).not.toBeNull();
    });
    it('reports later height changes but ignores zero heights', () => {
        const { slot, onHeight } = renderSlot();
        fireEvent(slot(), 'layout', layout(640));
        fireEvent(slot(), 'layout', layout(0));
        fireEvent(slot(), 'layout', layout(600));
        expect(onHeight.mock.calls.map((c) => c[0])).toEqual([640, 600]);
    });
});

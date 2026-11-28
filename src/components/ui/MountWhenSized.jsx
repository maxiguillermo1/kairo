import { jsx as _jsx } from "react/jsx-runtime";
/**
 * @fileoverview Mounts children only after the slot has been laid out with a real height.
 * @module components/ui/MountWhenSized
 *
 * FlashList v2 treats a 0×0 window as never filled and keeps rendering items until it has
 * rendered all of them. Tab screens are preloaded while hidden (0×0), so wrap virtualized lists
 * in this slot. Once mounted, children stay mounted when the slot is hidden again.
 */
import React, { useCallback, useState } from 'react';
import { View } from 'react-native';
export function MountWhenSized({ style, onHeight, testID, children }) {
    const [sized, setSized] = useState(false);
    const onLayout = useCallback((e) => {
        const height = Math.round(e.nativeEvent.layout.height);
        if (height <= 0)
            return;
        onHeight?.(height);
        setSized(true);
    }, [onHeight]);
    return (_jsx(View, { style: style, onLayout: onLayout, testID: testID, children: sized ? children : null }));
}

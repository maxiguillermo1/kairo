import { jsx as _jsx, jsxs as _jsxs } from "react/jsx-runtime";
/**
 * @fileoverview The Settings sheet's own stack (audit row 42). Settings is presented as a modal, and
 * a card pushed on the root stack while a modal is up opens underneath it. Account, opened from
 * Settings, slides in inside the sheet instead. The root stack keeps its own Account route for the
 * cloud backup prompt, which opens it from the app.
 * @module navigation/SettingsStack
 */
import React from 'react';
import { Platform } from 'react-native';
import { createNativeStackNavigator } from '@react-navigation/native-stack';
import { useAppTheme } from '../theme';
const Stack = createNativeStackNavigator();
export function SettingsStack() {
    const { groupedCanvas, a11y } = useAppTheme();
    return (_jsxs(Stack.Navigator, { screenOptions: {
            headerShown: false,
            contentStyle: { backgroundColor: groupedCanvas },
            gestureEnabled: true,
            animation: a11y.reduceMotion ? 'none' : 'slide_from_right',
            ...Platform.select({
                ios: { fullScreenGestureEnabled: true },
                default: {},
            }),
        }, children: [_jsx(Stack.Screen, { name: "SettingsHome", getComponent: () => require('@features/settings/screens/SettingsScreen').default }), _jsx(Stack.Screen, { name: "Account", getComponent: () => require('@features/account/screens/AccountScreen').default }), _jsx(Stack.Screen, { name: "Acknowledgements", getComponent: () => require('@features/settings/screens/AcknowledgementsScreen').default })] }));
}

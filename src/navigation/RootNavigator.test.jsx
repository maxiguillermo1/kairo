/**
 * @fileoverview Where Account opens (audit row 42). Settings is a sheet: Account opened from it must
 * slide in inside that sheet, not open on the root stack underneath it. The screens are stubs; the
 * navigators are the real ones.
 */
import React from 'react';
import { act, fireEvent, render, screen } from '@testing-library/react-native';
import { NavigationContainer, createNavigationContainerRef } from '@react-navigation/native';
import { MainStackNavigator } from './RootNavigator';

function mockScreen(label, target) {
    const { createElement } = require('react');
    const { Pressable, Text } = require('react-native');
    const { useNavigation } = require('@react-navigation/native');
    function Stub() {
        const navigation = useNavigation();
        const text = createElement(Text, null, label);
        return target ? createElement(Pressable, { onPress: () => navigation.navigate(target), accessibilityRole: 'button' }, text) : text;
    }
    return { __esModule: true, default: Stub };
}
jest.mock('@features/today/screens/TodayScreen', () => mockScreen('Today'));
jest.mock('@features/account/screens/AccountLoginScreen', () => mockScreen('Login'));
jest.mock('@features/settings/screens/SettingsScreen', () => mockScreen('Open Account', 'Account'));
jest.mock('@features/account/screens/AccountScreen', () => mockScreen('Account screen'));
jest.mock('./FloatingTabBar', () => ({ FloatingTabBar: () => null }));
jest.mock('./TabBarAutoHideContext', () => ({ TabBarAutoHideProvider: ({ children }) => children }));
jest.mock('../hooks/useAuth', () => ({ useAuth: () => ({}) }));

const navigation = createNavigationContainerRef();
const topRoute = () => {
    const state = navigation.getRootState();
    return state.routes[state.index];
};

beforeEach(async () => {
    render(React.createElement(NavigationContainer, { ref: navigation }, React.createElement(MainStackNavigator)));
    await screen.findByText('Today');
});

describe('Account', () => {
    it.failing('opens inside the Settings sheet when opened from Settings', async () => {
        await act(async () => navigation.navigate('Settings'));
        fireEvent.press(await screen.findByText('Open Account'));
        await screen.findByText('Account screen');
        expect(topRoute().name).toBe('Settings');
        expect(topRoute().state.routes.map((r) => r.name)).toEqual(['SettingsHome', 'Account']);
    });

    it.failing('goes back to Settings, still inside the sheet', async () => {
        await act(async () => navigation.navigate('Settings'));
        fireEvent.press(await screen.findByText('Open Account'));
        await screen.findByText('Account screen');
        await act(async () => navigation.goBack());
        expect(topRoute().name).toBe('Settings');
        expect(topRoute().state.routes.map((r) => r.name)).toEqual(['SettingsHome']);
    });

    it('still opens on its own from the app, as the cloud backup prompt does', async () => {
        await act(async () => navigation.navigate('Account'));
        await screen.findByText('Account screen');
        expect(topRoute().name).toBe('Account');
    });
});

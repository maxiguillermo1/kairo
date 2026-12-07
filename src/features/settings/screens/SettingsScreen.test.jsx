/**
 * @fileoverview Settings → Privacy & support → Acknowledgements opens the open source notices (audit
 * row 70).
 */
import React from 'react';
import { fireEvent, render } from '@testing-library/react-native';
import { AppThemeProvider } from '@/theme';
import SettingsScreen from './SettingsScreen';

const mockNavigate = jest.fn();
jest.mock('react-native-safe-area-context', () => require('react-native-safe-area-context/jest/mock').default);
jest.mock('@/hooks/useAuth', () => ({ useAuth: () => ({ cloudEnabled: false, user: null }) }));
jest.mock('@react-navigation/native', () => ({
    ...jest.requireActual('@react-navigation/native'),
    useNavigation: () => ({ navigate: mockNavigate, goBack: jest.fn() }),
    useFocusEffect: () => undefined,
}));

describe('SettingsScreen', () => {
    it('opens Acknowledgements from Privacy & support', () => {
        const screen = render(React.createElement(AppThemeProvider, null, React.createElement(SettingsScreen)));
        fireEvent.press(screen.getByLabelText('Acknowledgements'));
        expect(mockNavigate).toHaveBeenCalledWith('Acknowledgements');
    });
});

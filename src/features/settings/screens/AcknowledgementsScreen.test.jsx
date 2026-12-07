/**
 * @fileoverview Settings → Acknowledgements carries the notice of every open source package the app
 * ships, as their licenses ask (audit row 70).
 */
import React from 'react';
import { fireEvent, render } from '@testing-library/react-native';
import { AppThemeProvider } from '@/theme';
import notices from '../../../../assets/legal/third-party-notices.json';
import AcknowledgementsScreen from './AcknowledgementsScreen';

const mockGoBack = jest.fn();
jest.mock('react-native-safe-area-context', () => require('react-native-safe-area-context/jest/mock').default);
jest.mock('@react-navigation/native', () => ({
    ...jest.requireActual('@react-navigation/native'),
    useNavigation: () => ({ goBack: mockGoBack }),
}));

const renderScreen = () => render(React.createElement(AppThemeProvider, null, React.createElement(AcknowledgementsScreen)));

describe('AcknowledgementsScreen', () => {
    it('lists every shipped package, each with its license and notice', () => {
        const screen = renderScreen();
        const list = screen.getByTestId('acknowledgements-list');
        expect(list.props.data.map((p) => p.name)).toEqual(notices.packages.map((p) => p.name));
        expect(notices.packages.map((p) => p.name)).toContain('react-native');
        const [first] = notices.packages;
        expect(screen.getByText(first.name)).toBeTruthy();
        expect(screen.getAllByText(first.license).length).toBeGreaterThan(0);
        expect(screen.getByText(first.text)).toBeTruthy();
    });

    it('goes back from the header', () => {
        const screen = renderScreen();
        fireEvent.press(screen.getByLabelText('Back'));
        expect(mockGoBack).toHaveBeenCalledTimes(1);
    });
});

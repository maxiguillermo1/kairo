/**
 * @fileoverview The theme reads the shared settings at launch, and again when a sync pull lands, so a
 * change made on the other phone applies without relaunching Kairo (audit row 67).
 */
import React from 'react';
import { act, render, waitFor } from '@testing-library/react-native';
import { setAppearancePreference, setTodayGoalsEnabled } from '@/storage';
import { notifyPullApplied } from '../cloud/sync/pullApplied';
import { AppThemeProvider, useAppTheme } from './AppThemeContext';

let theme;
function Probe() {
    theme = useAppTheme();
    return null;
}

describe('AppThemeProvider', () => {
    it("applies the other phone's appearance and Today sections when a pull lands", async () => {
        render(React.createElement(AppThemeProvider, null, React.createElement(Probe)));
        await waitFor(() => expect(theme.todayGoalsEnabled).toBe(false));
        await setAppearancePreference('dark');
        await setTodayGoalsEnabled(true);
        await act(async () => {
            notifyPullApplied();
        });
        await waitFor(() => expect({ appearance: theme.appearancePreference, dark: theme.isDark, goals: theme.todayGoalsEnabled })
            .toEqual({ appearance: 'dark', dark: true, goals: true }));
    });
});

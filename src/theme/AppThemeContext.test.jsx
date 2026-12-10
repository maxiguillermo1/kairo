/**
 * @fileoverview The theme reads the shared settings at launch, and again when a sync pull lands, so a
 * change made on the other phone applies without relaunching Kairo (audit row 67).
 */
import React from 'react';
import { AccessibilityInfo } from 'react-native';
import { act, render, waitFor } from '@testing-library/react-native';
import { setAppearancePreference, setTodayGoalsEnabled } from '@/storage';
import { notifyPullApplied } from '../cloud/sync/pullApplied';
import { AppThemeProvider, useAppTheme } from './AppThemeContext';
import { systemDark, systemLight } from './systemPalettes';
import { contrastRatio } from './testing/contrast';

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

    // Row 73: Kairo read iOS's Increase Contrast but only strengthened separators, so text stayed below
    // WCAG AA's 4.5:1 in light mode. With it on, every text colour meets 4.5:1 on the main canvas, and the
    // label colours on every background (WCAG 2.2 SC 1.4.3).
    it('row 73: with Increase Contrast on, text meets WCAG AA, in light and dark', async () => {
        const original = AccessibilityInfo.isDarkerSystemColorsEnabled;
        AccessibilityInfo.isDarkerSystemColorsEnabled = jest.fn(() => Promise.resolve(true));
        try {
            for (const mode of ['light', 'dark']) {
                await setAppearancePreference(mode);
                const view = render(React.createElement(AppThemeProvider, null, React.createElement(Probe)));
                await waitFor(() => expect({ mode: theme.colorScheme, increased: theme.a11y.darkerSystemColors }).toEqual({ mode, increased: true }));
                const { system } = theme;
                const ratios = {};
                for (const token of ['label', 'secondaryLabel', 'tertiaryLabel', 'blue', 'red', 'green', 'orange', 'gray'])
                    ratios[token] = contrastRatio(system[token], system.background) >= 4.5;
                for (const token of ['label', 'secondaryLabel', 'tertiaryLabel']) {
                    for (const surface of ['secondaryBackground', 'tertiaryBackground'])
                        ratios[`${token} on ${surface}`] = contrastRatio(system[token], system[surface]) >= 4.5;
                }
                expect(Object.entries(ratios).filter(([, ok]) => !ok).map(([token]) => `${mode} ${token}`)).toEqual([]);
                view.unmount();
            }
        }
        finally {
            AccessibilityInfo.isDarkerSystemColorsEnabled = original;
        }
    });
    // Row 73: the default palette is a product decision (the audit's product-decision rows). Until it
    // changes, its text contrast must not drop below today's measured values.
    it("the default palette's text contrast doesn't drop below today's", () => {
        const worst = (palette, token) => Math.min(...['background', 'secondaryBackground', 'tertiaryBackground'].map((s) => contrastRatio(palette[token], palette[s])));
        const measured = {
            light: { label: 17.7, secondaryLabel: 3.21, tertiaryLabel: 1.69, blue: 3.38 },
            dark: { label: 13.93, secondaryLabel: 5.27, tertiaryLabel: 2.25, blue: 3.82 },
        };
        for (const [mode, palette] of [['light', systemLight], ['dark', systemDark]]) {
            for (const [token, floor] of Object.entries(measured[mode]))
                expect([mode, token, worst(palette, token) >= floor]).toEqual([mode, token, true]);
        }
    });
});

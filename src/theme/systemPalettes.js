/**
 * @fileoverview Light / dark system color palettes (interface-aware).
 * @module theme/systemPalettes
 *
 * Values track Apple’s iOS system colors closely (HIG / UIColor semantic).
 */
export const systemLight = {
    /** Primary canvas — pure white (grouped surfaces use {@link secondaryBackground}). */
    background: '#FFFFFF',
    /** Grouped lists, cards — Bright Snow. */
    secondaryBackground: '#F8F9FA',
    /** Nested / tertiary grouped surfaces — Platinum. */
    tertiaryBackground: '#E9ECEF',
    fill: 'rgba(120, 120, 128, 0.2)',
    secondaryFill: 'rgba(120, 120, 128, 0.16)',
    tertiaryFill: 'rgba(118, 118, 128, 0.12)',
    label: '#000000',
    secondaryLabel: 'rgba(60, 60, 67, 0.6)',
    tertiaryLabel: 'rgba(60, 60, 67, 0.3)',
    quaternaryLabel: 'rgba(60, 60, 67, 0.18)',
    separator: 'rgba(60, 60, 67, 0.29)',
    opaqueSeparator: '#C6C6C8',
    blue: '#007AFF',
    green: '#34C759',
    indigo: '#5856D6',
    orange: '#FF9500',
    pink: '#FF2D55',
    purple: '#AF52DE',
    red: '#FF3B30',
    teal: '#5AC8FA',
    yellow: '#FFCC00',
    gray: '#8E8E93',
    gray2: '#AEAEB2',
    gray3: '#C7C7CC',
    gray4: '#D1D1D6',
    gray5: '#E5E5EA',
    gray6: '#F2F2F7',
};
export const systemDark = {
    background: '#000000',
    secondaryBackground: '#1C1C1E',
    tertiaryBackground: '#2C2C2E',
    fill: 'rgba(120, 120, 128, 0.36)',
    secondaryFill: 'rgba(120, 120, 128, 0.32)',
    tertiaryFill: 'rgba(118, 118, 128, 0.24)',
    label: '#FFFFFF',
    secondaryLabel: 'rgba(235, 235, 245, 0.6)',
    tertiaryLabel: 'rgba(235, 235, 245, 0.3)',
    quaternaryLabel: 'rgba(235, 235, 245, 0.18)',
    separator: 'rgba(84, 84, 88, 0.65)',
    opaqueSeparator: '#38383A',
    blue: '#0A84FF',
    green: '#30D158',
    indigo: '#5E5CE6',
    orange: '#FF9F0A',
    pink: '#FF375F',
    purple: '#BF5AF2',
    red: '#FF453A',
    teal: '#64D2FF',
    yellow: '#FFD60A',
    gray: '#8E8E93',
    gray2: '#636366',
    gray3: '#48484A',
    gray4: '#3A3A3C',
    gray5: '#2C2C2E',
    gray6: '#1C1C1E',
};
export const glassLight = {
    background: 'rgba(255, 255, 255, 0.72)',
    border: 'rgba(60, 60, 67, 0.15)',
    highlight: 'rgba(255, 255, 255, 0.82)',
    shadow: 'rgba(0, 0, 0, 0.16)',
};
export const glassDark = {
    background: 'rgba(36, 36, 38, 0.80)',
    border: 'rgba(255, 255, 255, 0.12)',
    highlight: 'rgba(255, 255, 255, 0.22)',
    shadow: 'rgba(0, 0, 0, 0.58)',
};
/**
 * Text colours while iOS's Increase Contrast (or Android's high contrast text) is on (audit row 73).
 * Kairo draws with fixed colours, so the setting doesn't change them by itself; these replace the text
 * colours above. The system colours are Apple's published increased-contrast values (Human Interface
 * Guidelines, "Color", specifications as of the June 9, 2025 update), which reach WCAG 2.2's 4.5:1 on
 * the white canvas. Apple publishes none for the label colours, so each takes the smallest opacity
 * that reaches 4.5:1 on all three backgrounds, and secondary stays a step darker than tertiary.
 */
export const increasedContrastLight = {
    secondaryLabel: 'rgba(60, 60, 67, 0.8)',
    tertiaryLabel: 'rgba(60, 60, 67, 0.74)',
    blue: '#1E6EF4',
    red: '#E9152D',
    green: '#008932',
    orange: '#C55300',
    gray: '#6C6C70',
};
export const increasedContrastDark = {
    tertiaryLabel: 'rgba(235, 235, 245, 0.54)',
    blue: '#5CB8FF',
    red: '#FF6165',
    green: '#4AD968',
    orange: '#FFA056',
    gray: '#AEAEB2',
};

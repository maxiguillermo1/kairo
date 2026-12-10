/**
 * @fileoverview WCAG 2.2 contrast for tests (audit row 73). Relative luminance and contrast ratio as the
 * WCAG 2.2 glossary (§6) defines them: sRGB channels linearized at 0.04045, weights 0.2126, 0.7152 and
 * 0.0722, ratio (L1 + 0.05) / (L2 + 0.05). A colour with alpha is composited over its background first.
 * @module theme/testing/contrast
 */
/** `#RRGGBB` or `rgb(a)(r, g, b[, a])` as `[r, g, b, a]`. */
export function parseColor(color) {
    if (color.startsWith('#')) {
        const hex = color.slice(1);
        return [0, 2, 4].map((i) => parseInt(hex.slice(i, i + 2), 16)).concat(1);
    }
    const parts = color.match(/rgba?\(([^)]+)\)/)[1].split(',').map(Number);
    return [parts[0], parts[1], parts[2], parts[3] ?? 1];
}

function luminance([r, g, b]) {
    const [lr, lg, lb] = [r, g, b].map((v) => {
        const c = v / 255;
        return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
    });
    return 0.2126 * lr + 0.7152 * lg + 0.0722 * lb;
}

/** The contrast ratio of `foreground`, composited over the opaque `background`, against it. */
export function contrastRatio(foreground, background) {
    const [fr, fg, fb, alpha] = parseColor(foreground);
    const bg = parseColor(background);
    const shown = [fr, fg, fb].map((v, i) => v * alpha + bg[i] * (1 - alpha));
    const [l1, l2] = [luminance(shown), luminance(bg)].sort((a, b) => b - a);
    return (l1 + 0.05) / (l2 + 0.05);
}

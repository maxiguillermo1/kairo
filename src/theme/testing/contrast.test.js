import { contrastRatio, parseColor } from './contrast';

describe('WCAG 2.2 contrast ratio', () => {
    it('gives the reference values: 21:1 for black on white, 1:1 for a colour on itself, about 4.54:1 for #767676 on white', () => {
        expect(contrastRatio('#000000', '#FFFFFF')).toBeCloseTo(21, 5);
        expect(contrastRatio('#8E8E93', '#8E8E93')).toBeCloseTo(1, 5);
        expect(contrastRatio('#767676', '#FFFFFF')).toBeCloseTo(4.54, 2);
    });
    it('composites a colour with alpha over the background first', () => {
        expect(contrastRatio('rgba(0, 0, 0, 0)', '#FFFFFF')).toBeCloseTo(1, 5);
        expect(contrastRatio('rgba(0, 0, 0, 1)', '#FFFFFF')).toBeCloseTo(21, 5);
        expect(contrastRatio('rgba(60, 60, 67, 0.6)', '#FFFFFF')).toBeCloseTo(3.44, 2);
    });
    it('reads hex and rgb(a) colours', () => {
        expect(parseColor('#007AFF')).toEqual([0, 122, 255, 1]);
        expect(parseColor('rgba(60, 60, 67, 0.3)')).toEqual([60, 60, 67, 0.3]);
        expect(parseColor('rgb(1, 2, 3)')).toEqual([1, 2, 3, 1]);
    });
});

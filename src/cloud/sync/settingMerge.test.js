/**
 * @fileoverview Pull's merge for shared settings (audit row 50, SYNC_DESIGN.md §13).
 */
import { mergeSettings, parseSettingRows } from './settingMerge';

describe('settingMerge', () => {
    it('reads each row as a value and the time it changed, and skips rows it cannot read', () => {
        const cloud = parseSettingRows([
            { key: 'appearance', value_json: 'dark', updated_at_ms: 20 },
            { key: 'habitsEnabled', value_json: true, updated_at_ms: '30' },
            { key: 'broken', value_json: null, updated_at_ms: 40 },
            { value_json: 'no key', updated_at_ms: 50 },
        ]);
        expect([...cloud]).toEqual([['appearance', { value: 'dark', at: 20 }], ['habitsEnabled', { value: true, at: 30 }]]);
    });
    it('takes a setting the cloud changed later, and keeps one this phone changed later', () => {
        const local = { values: { appearance: 'light', habitsEnabled: false }, times: { appearance: 10, habitsEnabled: 50 } };
        const cloud = parseSettingRows([
            { key: 'appearance', value_json: 'dark', updated_at_ms: 20 },
            { key: 'habitsEnabled', value_json: true, updated_at_ms: 30 },
        ]);
        expect(mergeSettings(local, cloud)).toEqual({
            values: { appearance: 'dark', habitsEnabled: false },
            times: { appearance: 20, habitsEnabled: 50 },
        });
    });
    it('takes the cloud at an equal time, and for a setting this phone never changed', () => {
        const local = { values: { appearance: 'light', todayTodoEnabled: false }, times: { appearance: 20 } };
        const cloud = parseSettingRows([
            { key: 'appearance', value_json: 'dark', updated_at_ms: 20 },
            { key: 'todayTodoEnabled', value_json: true, updated_at_ms: 1 },
        ]);
        expect(mergeSettings(local, cloud).values).toEqual({ appearance: 'dark', todayTodoEnabled: true });
    });
});

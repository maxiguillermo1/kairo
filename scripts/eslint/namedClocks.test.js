/**
 * @fileoverview The data layers read the clock through a named clock (audit row 86). A planted
 * `Date.now` in storage, sync, model, cloud or pure logic code fails lint, and the two named clocks,
 * UI code and tests stay open. Runs the project's own lint config.
 */
const path = require('path');
const { Linter } = require('eslint');
const config = require('../../eslint.config.cjs');

const root = path.resolve(__dirname, '../..');
const clockErrors = (file, code) => new Linter({ cwd: root })
    .verify(`${code}\n`, config, { filename: path.join(root, file) })
    .filter((message) => message.ruleId === 'no-restricted-properties')
    .map((message) => message.message);

describe('reading the clock in the data layers', () => {
    it.each([
        ['src/data/storage/probe.js', 'export const at = Date.now();'],
        ['src/data/sync/probe.js', 'export const at = Date.now();'],
        ['src/data/model/probe.js', 'export const at = Date.now();'],
        ['src/cloud/sync/probe.js', 'export const at = Date.now();'],
        ['src/lib/todos/probe.js', 'export function make(now = Date.now()) { return now; }'],
        ['src/storage/probe.js', 'export const at = Date.now();'],
        ['src/data/storage/probe.js', 'const read = Date.now; export const at = read();'],
        ['src/data/storage/probe.js', 'const { now } = Date; export const at = now();'],
    ])('fails lint in %s: %s', (file, code) => {
        expect(clockErrors(file, code)).toEqual([expect.stringContaining('audit row 86')]);
    });

    it('takes either named clock', () => {
        const code = [
            "import { nextChangeTime } from './changeClock';",
            "import { wallClockMs } from '../../lib/utils/wallClock';",
            'export const times = [nextChangeTime(), wallClockMs()];',
        ].join('\n');
        expect(clockErrors('src/data/sync/probe.js', code)).toEqual([]);
    });

    it('leaves the two named clocks, UI code and tests alone', () => {
        const code = 'export const at = Date.now();';
        expect(clockErrors('src/data/sync/changeClock.js', code)).toEqual([]);
        expect(clockErrors('src/lib/utils/wallClock.js', code)).toEqual([]);
        expect(clockErrors('src/components/calendar/Probe.jsx', code)).toEqual([]);
        expect(clockErrors('src/data/storage/probe.test.js', code)).toEqual([]);
    });
});

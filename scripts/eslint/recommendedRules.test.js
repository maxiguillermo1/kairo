/**
 * @fileoverview ESLint's recommended rules run with each folder's runtime globals (audit row 68). A
 * planted undefined name, DOM global, Jest global in app code and unreachable statement each fail
 * lint, and the globals each folder really has pass. Runs the project's own lint config.
 */
const path = require('path');
const { Linter } = require('eslint');
const config = require('../../eslint.config.cjs');

const root = path.resolve(__dirname, '../..');
const lint = (file, code) => new Linter({ cwd: root })
    .verify(code, config, { filename: path.join(root, file) })
    .map((message) => `${message.ruleId}: ${message.message}`);

describe('recommended rules and runtime globals', () => {
    it.each([
        ['an undefined name', 'export const uri = () => `${KAIRO_SCHEME}://auth/callback`;\n', 'no-undef'],
        ['the DOM, which React Native lacks', 'export const title = () => document.title;\n', 'no-undef'],
        ['a Jest global', "describe('in app code', () => {});\n", 'no-undef'],
        ['unreachable code', 'export function read(day) {\n    return day;\n    day += 1;\n}\n', 'no-unreachable'],
    ])('fail lint in app code: %s', (_name, code, rule) => {
        expect(lint('src/features/probe/Probe.js', code)).toEqual([expect.stringMatching(new RegExp(`^${rule}: `))]);
    });

    it("leave each folder's own globals alone", () => {
        expect(lint('src/features/probe/Probe.js', 'export const later = (fn) => (__DEV__ ? requestAnimationFrame(fn) : setImmediate(fn));\n')).toEqual([]);
        expect(lint('src/features/probe/Probe.test.js', "describe('probe', () => it('runs', () => expect(jest.fn()).not.toHaveBeenCalled()));\n")).toEqual([]);
        expect(lint('scripts/probe.mjs', 'console.log(process.argv, __dirname);\n')).toEqual([]);
    });
});

/**
 * @fileoverview UI code can't import the storage calls that write a screen's old copy (audit rows 65
 * and 66). A planted import in a screen, a hook or a component fails lint, and the calls screens use
 * pass. Runs the project's own lint config.
 */
const path = require('path');
const { Linter } = require('eslint');
const config = require('../../eslint.config.cjs');

const root = path.resolve(__dirname, '../..');
const restrictions = (file, code) => new Linter({ cwd: root })
    .verify(`${code}\nexport default 1;\n`, config, { filename: path.join(root, file) })
    .filter((message) => message.ruleId === 'no-restricted-imports' || message.ruleId === 'no-restricted-properties')
    .map((message) => message.message);

describe("storage calls that write a screen's old copy", () => {
    it.each([
        ['src/features/habits/screens/Probe.jsx', "import { toggleHabitForDate } from '@/storage';"],
        ['src/hooks/useProbe.js', "import { setTrackedHabitIds } from '../storage';"],
        ['src/features/goals/screens/Probe.jsx', "import { upsertGoal } from '@/storage';"],
        ['src/components/habits/Probe.jsx', "import * as storage from '../../storage';"],
        // A repository object reached the same calls, and lint said nothing (2026-12-10).
        ['src/features/goals/screens/Probe.jsx', "import { goalsRepository } from '@/storage'; goalsRepository.upsertGoal({});"],
        ['src/hooks/useProbe.js', "import { extensionsRepository } from '../storage'; extensionsRepository.habitTracking.setTrackedHabitIds([]);"],
    ])('fail lint in %s: %s', (file, code) => {
        expect(restrictions(file, code)).toEqual([expect.stringContaining('audit rows 65 and 66')]);
    });

    it('leave the calls screens use alone', () => {
        const code = "import { createGoal, resumeGoal, setGoalLength, setHabitChecked, setHabitTracked } from '@/storage';";
        expect(restrictions('src/features/habits/screens/Probe.jsx', code)).toEqual([]);
    });

    it('stay open to storage and sync code', () => {
        expect(restrictions('src/data/storage/probe.js', "import { upsertGoal } from './goalsStorage';")).toEqual([]);
        expect(restrictions('src/data/sync/probe.js', "import { setTrackedHabitIds } from '../storage/habitTrackingStorage';")).toEqual([]);
    });
});

/**
 * The goals engine's answers, frozen for the native core to match (differential test).
 *
 * Seeded cases go through this app's own `normalizeGoal` and `goalMath`, and the answers are kept in
 * `native/crates/kairo-core/tests/fixtures/goal-engine-corpus.json`. The Rust test
 * `tests/goal_engine_corpus.rs` checks the core against the same file, so a rule that drifts on
 * either side fails a test: here when this engine changes without the file, there when the core
 * disagrees with it. Rewrite the file after a deliberate change to this engine with
 * `UPDATE_GOAL_CORPUS=1 npm test -- src/data/model/goalEngineCorpus.test.js`, and the core must then
 * follow.
 *
 * Text uses letters, digits, punctuation and these spaces only: no surrogate pairs or combining
 * marks, where the core cuts on whole characters and this app on UTF-16 units, by design.
 */
import fs from 'fs';
import path from 'path';
import { normalizeGoal } from './goal';
import { goalLoggedDayCount, goalProgressPercent, goalStreak, goalCompletedOnDate } from '../../lib/goals/goalMath';

const CORPUS = path.join(__dirname, '../../../native/crates/kairo-core/tests/fixtures/goal-engine-corpus.json');
const SEED = 20261212;
const PROGRESS_CASES = 400;
const TEXT_CASES = 120;

/** mulberry32: a small seeded generator, so the cases are the same on every machine. */
function generator(seed) {
    let a = seed >>> 0;
    return () => {
        a = (a + 0x6d2b79f5) >>> 0;
        let t = a;
        t = Math.imul(t ^ (t >>> 15), t | 1);
        t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
}

function dayKey(date) {
    const y = String(date.getFullYear()).padStart(4, '0');
    const m = String(date.getMonth() + 1).padStart(2, '0');
    const d = String(date.getDate()).padStart(2, '0');
    return `${y}-${m}-${d}`;
}

function addDays(key, n) {
    const [y, m, d] = key.split('-').map(Number);
    return dayKey(new Date(y, m - 1, d + n));
}

const TYPES = ['habit', 'target', 'average', 'project'];
// Windows that cross a month end, a leap day, a year end and a daylight-saving change.
const STARTS = ['2026-01-20', '2026-02-15', '2028-02-10', '2026-03-01', '2026-10-25', '2026-12-10', '2027-12-20'];
const VALUES = [0, 0, 1, 1, 0.5, 2.25, 3, 7, 30, 100];
const TARGETS = [1, 3, 10, 30, 0.5, 250, 0, -2];
const SPACES = [' ', ' ', '  ', '\t', '\n', ' ', ' ', '　', '﻿'];
const WORDS = ['read', 'Run', 'é', 'ünï', 'café', '10k', '—', 'déjà', 'ω', '水', '!', 'a', 'goal', '…'];

function pick(next, list) {
    return list[Math.floor(next() * list.length)];
}

function progressCase(next) {
    const type = pick(next, TYPES);
    const roll = next();
    const length = roll < 0.3 ? 'unset' : roll < 0.45 ? 'never' : 1 + Math.floor(next() * 40);
    const target = pick(next, TARGETS);
    const start = pick(next, STARTS);
    const span = 1 + Math.floor(next() * 45);
    const history = [];
    for (let i = 0; i < span; i += 1) {
        if (next() < 0.6)
            history.push([addDays(start, i), pick(next, VALUES)]);
    }
    const day = addDays(start, Math.floor(next() * (span + 3)) - 1);
    const goal = normalizeGoal({
        id: 'g',
        title: 'Goal',
        type,
        progress: { targetValue: target },
        durationDays: length === 'unset' ? undefined : length === 'never' ? null : length,
        history: history.map(([date, value]) => ({ date, value, note: '', createdAt: 1 })),
    });
    return {
        type,
        length,
        target,
        history,
        day,
        out: {
            target: goal.progress.targetValue,
            currentValue: goal.progress.currentValue,
            loggedDays: goalLoggedDayCount(goal.history),
            percent: goalProgressPercent(goal),
            streak: goalStreak(goal, day),
            doneOnDay: goalCompletedOnDate(goal, day),
        },
    };
}

function text(next, maxWords) {
    let s = next() < 0.3 ? pick(next, SPACES) : '';
    const words = Math.floor(next() * maxWords);
    for (let i = 0; i < words; i += 1)
        s += pick(next, WORDS) + pick(next, SPACES);
    return s;
}

function textCase(next) {
    const long = next() < 0.4;
    const title = text(next, long ? 60 : 4);
    const unit = text(next, long ? 12 : 2);
    const notes = text(next, long ? 260 : 6);
    const note = text(next, long ? 260 : 6);
    const goal = normalizeGoal({
        id: 'g',
        title,
        type: 'habit',
        progress: { targetValue: 1, unit },
        notes,
        history: [{ date: '2026-05-01', value: 1, note, createdAt: 1 }],
    });
    return {
        title,
        unit,
        notes,
        note,
        out: goal
            ? { title: goal.title, unit: goal.progress.unit, notes: goal.notes, note: goal.history[0].note }
            : null,
    };
}

function corpus() {
    const next = generator(SEED);
    return {
        about: 'Answers of the React Native goals engine (normalizeGoal, goalMath) for seeded cases. Written by src/data/model/goalEngineCorpus.test.js; checked by tests/goal_engine_corpus.rs.',
        seed: SEED,
        progress: Array.from({ length: PROGRESS_CASES }, () => progressCase(next)),
        text: Array.from({ length: TEXT_CASES }, () => textCase(next)),
    };
}

describe('goal engine corpus', () => {
    it('the frozen answers are what this engine gives today', () => {
        const now = corpus();
        if (process.env.UPDATE_GOAL_CORPUS === '1') {
            // One case per line, so a changed answer shows as one changed line in a diff.
            const lines = (cases) => cases.map((c) => JSON.stringify(c)).join(',\n');
            fs.writeFileSync(CORPUS, `{"about":${JSON.stringify(now.about)},"seed":${now.seed},\n"progress":[\n${lines(now.progress)}\n],\n"text":[\n${lines(now.text)}\n]}\n`);
        }
        const frozen = JSON.parse(fs.readFileSync(CORPUS, 'utf8'));
        if (JSON.stringify(frozen) !== JSON.stringify(now)) {
            throw new Error('The goals engine now answers differently from the corpus the native core is held to. ' +
                'If the change was meant, rewrite the corpus with UPDATE_GOAL_CORPUS=1 npm test -- src/data/model/goalEngineCorpus.test.js, ' +
                'then make `cd native && cargo test -p kairo-core --test goal_engine_corpus` pass. If it was not meant, the engine has a bug.');
        }
    });

    it('covers what it claims to cover', () => {
        const { progress, text: texts } = corpus();
        const kinds = (f) => new Set(progress.map(f));
        expect(kinds((c) => c.type).size).toBe(4);
        expect(kinds((c) => (typeof c.length === 'number' ? 'days' : c.length)).size).toBe(3);
        expect(progress.some((c) => c.out.streak >= 3)).toBe(true);
        expect(progress.some((c) => c.out.percent === 100)).toBe(true);
        expect(progress.some((c) => c.history.length === 0)).toBe(true);
        expect(texts.some((c) => c.out === null)).toBe(true);
        expect(texts.some((c) => c.out && c.out.notes.length === 200)).toBe(true);
        expect(texts.some((c) => c.out && c.out.title.length === 160)).toBe(true);
    });
});

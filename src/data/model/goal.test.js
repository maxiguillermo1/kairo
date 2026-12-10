/**
 * @fileoverview Goal normalization, which every load and every pull runs on stored or downloaded goals:
 * a well-formed goal keeps every field, each check holds at its edges, and a part time that is missing
 * or out of range reads as the goal's fields time (audit rows 72 and 77).
 */
import { goalFieldsTimeOf, goalPartTime, GOAL_PARTS, normalizeGoal } from './goal';

const full = {
    id: 'goal-1',
    type: 'target',
    status: 'completed',
    title: 'Run a 10k',
    category: 'fitness',
    customCategory: null,
    accentColor: '#34C759',
    progress: { currentValue: 3, targetValue: 10, unit: 'km', frequency: 'weekly' },
    reminder: { id: 'rem-1', enabled: true, frequency: 'custom', minutesFromMidnight: 0, weekdays: [0, 6], interval: 2 },
    milestones: [{ id: 'ms-1', title: 'First 5k', targetValue: 5, completedAt: 1_700_000_000_000, sortIndex: 0 }],
    history: [{ id: 'h-1', date: '2026-05-01', value: 3, note: 'Felt strong', createdAt: 1_600_000_000_000 }],
    notes: 'Train three times a week',
    durationDays: 30,
    createdAt: 100,
    updatedAt: 500,
    fieldsAt: 400,
    statusAt: 400,
    lengthAt: 300,
    detailsAt: 200,
    completedAt: 450,
    archivedAt: null,
};
const withReminder = (reminder) => normalizeGoal({ ...full, reminder: { ...full.reminder, ...reminder } }).reminder;
const withMilestone = (milestone) => normalizeGoal({ ...full, milestones: [milestone] }).milestones;
const withHistory = (entry) => normalizeGoal({ ...full, history: [entry] }).history;

describe('normalizeGoal', () => {
    it('keeps every field of a well-formed goal, and gives the same goal back when run again', () => {
        const goal = normalizeGoal(full);
        expect(goal).toMatchObject({
            id: 'goal-1',
            type: 'target',
            status: 'completed',
            title: 'Run a 10k',
            category: 'fitness',
            customCategory: null,
            accentColor: '#34C759',
            progress: { targetValue: 10, unit: 'km', frequency: 'weekly' },
            reminder: { id: 'rem-1', enabled: true, frequency: 'custom', minutesFromMidnight: 0, weekdays: [0, 6], interval: 2 },
            milestones: [{ id: 'ms-1', title: 'First 5k', targetValue: 5, completedAt: 1_700_000_000_000, sortIndex: 0 }],
            history: [expect.objectContaining({ id: 'h-1', date: '2026-05-01', value: 3, note: 'Felt strong', createdAt: 1_600_000_000_000 })],
            notes: 'Train three times a week',
            durationDays: 30,
            createdAt: 100,
            updatedAt: 500,
            fieldsAt: 400,
            statusAt: 400,
            lengthAt: 300,
            detailsAt: 200,
            completedAt: 450,
            archivedAt: null,
        });
        expect(normalizeGoal(goal)).toEqual(goal);
    });

    it("keeps a reminder's frequency when it is one Kairo knows, and reads any other as daily", () => {
        for (const frequency of ['daily', 'weekly', 'weekdays', 'monthly', 'custom'])
            expect(withReminder({ frequency }).frequency).toBe(frequency);
        expect(withReminder({ frequency: 'yearly' }).frequency).toBe('daily');
    });

    it('keeps a reminder time from midnight to 23:59, rounded, and drops one outside the day', () => {
        expect([0, 1439, 540.4, 1440, -1, '540'].map((minutesFromMidnight) => withReminder({ minutesFromMidnight }).minutesFromMidnight))
            .toEqual([0, 1439, 540, null, null, null]);
    });

    it('keeps the weekdays Sunday (0) to Saturday (6), whole, and drops anything else', () => {
        expect(withReminder({ weekdays: [0, 3, 6, 7, -1, '2', 2.7] }).weekdays).toEqual([0, 3, 6, 2]);
    });

    it('keeps a positive whole interval and reads anything else as 1', () => {
        expect([3, 2.9, 0, -2, '2'].map((interval) => withReminder({ interval }).interval)).toEqual([3, 2, 1, 1, 1]);
    });

    it('keeps a reminder only on, or off, as stored', () => {
        expect(withReminder({ enabled: false }).enabled).toBe(false);
        expect(withReminder({ enabled: 'yes' }).enabled).toBe(false);
        expect(normalizeGoal({ ...full, reminder: 'every day' }).reminder).toBeNull();
    });

    it("gives a milestone or a logged day without an id a new one, and keeps one's own", () => {
        const [milestone] = withMilestone({ id: '', title: 'Halfway' });
        expect(milestone.id).toMatch(/^goal-milestone-/);
        expect(withMilestone({ title: 'Halfway' })[0].id).toMatch(/^goal-milestone-/);
        const [day] = withHistory({ id: '', date: '2026-05-02', value: 1 });
        expect(day.id).toMatch(/^goal-history-/);
        expect(withHistory({ date: '2026-05-02', value: 1 })[0].id).toMatch(/^goal-history-/);
    });

    it('drops a milestone without a title, floors its target at 0, and reads a completion time that is not a number as none', () => {
        expect(withMilestone({ id: 'ms', title: '   ' })).toEqual([]);
        expect(withMilestone({ id: 'ms', targetValue: 5 })).toEqual([]);
        expect(withMilestone({ id: 'ms', title: 'Halfway', targetValue: -3, completedAt: 'soon' })[0]).toMatchObject({ targetValue: 0, completedAt: null });
    });

    it('drops a logged day without a valid date or value, and keeps its note only when it is text', () => {
        expect(withHistory({ id: 'h', date: '2026-02-30', value: 1 })).toEqual([]);
        expect(withHistory({ id: 'h', date: '2026-05-02', value: 'lots' })).toEqual([]);
        expect(withHistory({ id: 'h', date: '2026-05-02', value: 1, note: 42 })[0].note).toBe('');
    });

    it('reads only a goal with an id and a title, and skips an empty milestone or logged day without failing', () => {
        expect(normalizeGoal(null)).toBeNull();
        expect(normalizeGoal({ ...full, id: undefined })).toBeNull();
        expect(normalizeGoal({ ...full, title: '   ' })).toBeNull();
        expect(withMilestone(null)).toEqual([]);
        expect(withHistory(null)).toEqual([]);
    });

    it('keeps the statuses, progress frequencies, custom category and pause time Kairo knows', () => {
        expect(['active', 'completed', 'archived', 'paused'].map((status) => normalizeGoal({ ...full, status }).status))
            .toEqual(['active', 'completed', 'archived', 'active']);
        expect(['daily', 'weekly', 'monthly', 'none', 'yearly'].map((frequency) => normalizeGoal({ ...full, progress: { ...full.progress, frequency } }).progress.frequency))
            .toEqual(['daily', 'weekly', 'monthly', 'none', 'none']);
        expect(normalizeGoal({ ...full, category: 'custom', customCategory: 'Chess' })).toMatchObject({ category: 'custom', customCategory: 'Chess' });
        expect(normalizeGoal({ ...full, status: 'archived', archivedAt: 600 }).archivedAt).toBe(600);
        expect(normalizeGoal({ ...full, progress: { ...full.progress, targetValue: 0 } }).progress.targetValue).toBe(1);
    });

    it('reads a number that is not finite as missing', () => {
        expect(withMilestone({ id: 'ms', title: 'Halfway', targetValue: Infinity })[0].targetValue).toBe(0);
        expect(withHistory({ id: 'h', date: '2026-05-02', value: Infinity })).toEqual([]);
    });

    it('keeps a whole positive length, a cleared one, and drops any other', () => {
        expect([30, 30.7, null, 0, -5, '30'].map((durationDays) => normalizeGoal({ ...full, durationDays }).durationDays))
            .toEqual([30, 30, null, undefined, undefined, undefined]);
    });
});

describe('goal part times', () => {
    const goal = { updatedAt: 500, fieldsAt: 400 };
    it("reads a fields time that is missing, 0, negative or after the goal's own time as the goal's time", () => {
        expect(goalFieldsTimeOf(goal)).toBe(400);
        for (const fieldsAt of [undefined, NaN, 0, -5, 900])
            expect(goalFieldsTimeOf({ updatedAt: 500, fieldsAt })).toBe(500);
    });
    it("reads a part time that is missing, 0, negative or after the fields' time as the fields' time", () => {
        const [status] = GOAL_PARTS;
        expect(goalPartTime({ ...goal, statusAt: 300 }, status)).toBe(300);
        for (const statusAt of [undefined, NaN, 0, -5, 450])
            expect(goalPartTime({ ...goal, statusAt }, status)).toBe(400);
    });
});

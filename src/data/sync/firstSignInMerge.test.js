/**
 * @fileoverview The merge rules a first sign-in uses to keep what the device made before it (audit
 * row 41). The whole flow is tested in src/cloud/sync/syncDesign.prototype.test.js, "row 41".
 */
import { captureLocalBeforeFirstSignIn, hasLocalData, trackedAfterFirstSignIn, unionDayItems, unionGoals, unionIds, unionSelections, unionTasksRecord, withoutChangedIds, withoutChangedSince } from './firstSignInMerge';

describe('first sign-in merge rules', () => {
    it("adds the device's check-offs to the account's, per day", () => {
        expect(unionSelections({ '2026-11-01': ['meditate'], '2026-11-05': ['read_book'] }, { '2026-11-05': ['workout', 'read_book'] }))
            .toEqual({ '2026-11-01': ['meditate'], '2026-11-05': ['read_book', 'workout'] });
    });

    // Row 84: a check-off changed while the sign-in ran is newer than what was read before it.
    it('leaves out the check-offs changed since they were read, and a day left with none', () => {
        const read = { '2026-11-01': ['workout', 'read_book'], '2026-11-05': ['meditate'] };
        const changedAt = new Map([['2026-11-01|read_book', 5], ['2026-11-05|meditate', 6], ['2026-11-09|workout', 7]]);
        expect(withoutChangedSince(read, changedAt)).toEqual({ '2026-11-01': ['workout'] });
        expect(withoutChangedSince(read, new Map())).toEqual(read);
    });

    it('leaves out the goals and reminders changed or deleted since they were read', () => {
        const read = [{ id: 'g1', title: 'Run' }, { id: 'g2', title: 'Read' }];
        expect(withoutChangedIds(read, new Map([['g2', 9], ['g7', 3]]))).toEqual([{ id: 'g1', title: 'Run' }]);
        expect(withoutChangedIds(read, new Map())).toEqual(read);
    });

    it("adds the device's ids after the account's, without duplicates", () => {
        expect(unionIds(['meditate', 'workout'], ['workout', 'journaling'])).toEqual(['meditate', 'workout', 'journaling']);
    });

    it('keeps goals from both sides, and for a goal on both, its newer version with every progress day', () => {
        const day = (date, value, createdAt) => ({ id: `${date}-${value}`, date, value, note: '', createdAt });
        const account = [
            { id: 'g9', title: 'Read', updatedAt: 1, history: [] },
            { id: 'g1', title: 'Run', updatedAt: 1, history: [day('2026-11-01', 1, 1), day('2026-11-02', 1, 1)] },
        ];
        const device = [{ id: 'g1', title: 'Run farther', updatedAt: 2, history: [day('2026-11-02', 5, 2), day('2026-11-03', 1, 2)] }];
        const merged = unionGoals(account, device);
        expect(merged.map((g) => g.id).sort()).toEqual(['g1', 'g9']);
        const g1 = merged.find((g) => g.id === 'g1');
        expect(g1.title).toBe('Run farther');
        expect(g1.history.map((h) => [h.date, h.value])).toEqual([['2026-11-01', 1], ['2026-11-02', 5], ['2026-11-03', 1]]);
    });

    // Row 72: a log moves a goal's activity time, not its fields' time. The fields that changed later win,
    // and the goal keeps the later activity time.
    it("for a goal on both, keeps the fields that changed later, not the copy with the later log", () => {
        const account = [{ id: 'g1', title: 'Run 5k', durationDays: 30, createdAt: 1, updatedAt: 2000, fieldsAt: 2000, history: [] }];
        const device = [{ id: 'g1', title: 'Run', durationDays: 7, createdAt: 1, updatedAt: 3000, fieldsAt: 1000, history: [{ id: 'h', date: '2026-11-03', value: 1, note: '', createdAt: 3000 }] }];
        const [g1] = unionGoals(account, device);
        expect(g1).toMatchObject({ title: 'Run 5k', durationDays: 30, fieldsAt: 2000, updatedAt: 3000 });
        expect(g1.history.map((h) => h.date)).toEqual(['2026-11-03']);
    });

    // Row 77: a goal's status and its length each come from the side that changed it last, so a pause
    // made on the device before signing in stays with the account's later change of length.
    it("for a goal on both, takes its status and its length each from the side that changed it last", () => {
        const goal = { id: 'g1', title: 'Run', createdAt: 1, completedAt: null, history: [] };
        const account = [{ ...goal, title: 'Run 5k', status: 'active', archivedAt: null, statusAt: 500, durationDays: 30, lengthAt: 3000, fieldsAt: 3000, updatedAt: 3000 }];
        const device = [{ ...goal, status: 'archived', archivedAt: 2000, statusAt: 2000, durationDays: 7, lengthAt: 500, fieldsAt: 2000, updatedAt: 2000 }];
        const [g1] = unionGoals(account, device);
        expect(g1).toMatchObject({ title: 'Run 5k', status: 'archived', archivedAt: 2000, statusAt: 2000, durationDays: 30, lengthAt: 3000, fieldsAt: 3000 });
    });

    it("keeps the account's reminders for a day and adds the device's by id", () => {
        const item = (id) => ({ id, title: id, done: false, createdAt: 1, sortIndex: 0, reminderMinutes: null });
        expect(unionDayItems([item('a'), item('b')], [item('b'), item('c')]).map((i) => i.id)).toEqual(['a', 'b', 'c']);
    });

    it("adds the device's reminders, lists, tags and history the account lacks, and keeps the account's on the same id", () => {
        const account = { version: 1, tasksById: { t1: { title: 'account' } }, listsById: {}, tagsById: { x: 1 }, historyByTaskId: {} };
        const device = { version: 1, tasksById: { t1: { title: 'device' }, t2: { title: 'device only' } }, listsById: { l: 1 }, tagsById: {}, historyByTaskId: { t2: [] } };
        const merged = unionTasksRecord(account, device);
        expect(merged.tasksById).toEqual({ t1: { title: 'account' }, t2: { title: 'device only' } });
        expect(merged.listsById).toEqual({ l: 1 });
        expect(merged.tagsById).toEqual({ x: 1 });
        expect(merged.historyByTaskId).toEqual({ t2: [] });
    });

    it('counts a device as having data when it made anything before signing in', () => {
        const empty = { moodCount: 0, selections: {}, goals: [], days: {}, tasksRecord: { tasksById: {} } };
        expect(hasLocalData(empty)).toBe(false);
        expect(hasLocalData({ ...empty, moodCount: 1 })).toBe(true);
        expect(hasLocalData({ ...empty, selections: { '2026-11-01': ['workout'] } })).toBe(true);
        expect(hasLocalData({ ...empty, goals: [{ id: 'g1' }] })).toBe(true);
        expect(hasLocalData({ ...empty, days: { '2026-11-01': [{ id: 'a' }] } })).toBe(true);
        expect(hasLocalData({ ...empty, tasksRecord: { tasksById: { t1: {} } } })).toBe(true);
    });

    // Ties and the tracked list. A mutation scan on 2026-12-10 flipped each with every test passing.
    it("for a goal on both changed at the same times, keeps the account's fields, parts and logged day", () => {
        const goal = (title, createdAt, value) => ({
            id: 'g1', title, createdAt, updatedAt: 100, fieldsAt: 100, statusAt: 100, lengthAt: 100, detailsAt: 100, status: 'active',
            history: [{ id: `h-${title}`, date: '2026-11-01', value, note: '', createdAt: 50 }],
        });
        const [merged] = unionGoals([goal('Account', 1, 1)], [goal('Device', 2, 2)]);
        expect(merged).toMatchObject({ title: 'Account', createdAt: 1, history: [expect.objectContaining({ value: 1 })] });
    });

    // Row 89: one the account tracks takes the time too, or a switch-off still on its way would win.
    it('tracks each habit checked off on the device, switched on at sign-in, whether or not the account tracks it', () => {
        expect(trackedAfterFirstSignIn({ ids: ['workout'], syncTimes: { workout: 10, meditate: 7 } }, ['workout', 'read_book'], 99))
            .toEqual({ ids: ['workout', 'read_book'], syncTimes: { workout: 99, read_book: 99, meditate: 7 } });
    });

    it('leaves the account\'s list as it is when nothing was checked off on the device', () => {
        const account = { ids: ['workout'], syncTimes: { workout: 10 } };
        expect(trackedAfterFirstSignIn(account, [], 99)).toEqual(account);
    });

    it("doesn't count a day whose reminders were all deleted as something the device made", async () => {
        const tasks = require('../storage/tasksStorage');
        const [item] = await tasks.addTaskForDate('2026-11-02', 'Call the bank');
        await tasks.deleteTaskForDate('2026-11-02', item.id);
        const captured = await captureLocalBeforeFirstSignIn();
        expect(captured.days).toEqual({});
        expect(hasLocalData(captured)).toBe(false);
    });
});

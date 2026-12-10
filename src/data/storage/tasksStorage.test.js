const TASKS_KEY = 'kairo.tasks';
const LEGACY_KEY = 'kairo.dayTodos';
const DAY_INDEX_KEY = 'kairo.tasks.dayIndex';
const dayShardKey = (date) => `kairo.tasks.day.${date}`;
describe('tasksStorage foundation', () => {
    beforeEach(async () => {
        globalThis.__KAIRO_CHAOS__ = undefined;
        jest.resetModules();
        const mod = require('@react-native-async-storage/async-storage');
        await (mod?.default ?? mod).clear();
    });
    // Row 67: screens compare this generation to decide whether to reload a day's reminders. A day's
    // reminders live in their own record, so a change there, from this phone or a sync, must move it.
    it("a day's reminders changed here or by a sync move the generation screens compare", async () => {
        const tasks = require('./tasksStorage');
        const at = () => tasks.getTasksCacheGeneration();
        let generation = at();
        const [added] = await tasks.addTaskForDate('2026-09-02', 'Call the bank');
        expect(at()).toBeGreaterThan(generation);
        generation = at();
        await tasks.mergeTaskDayForSync('2026-09-02', async (current) => [...current, { ...added, id: 'from-the-other-phone', title: 'Water the plants', sortIndex: 1 }]);
        expect(at()).toBeGreaterThan(generation);
        generation = at();
        await tasks.replaceTaskDayShardForSync('2026-09-03', [{ ...added, id: 'restored', title: 'Pack for the trip' }]);
        expect(at()).toBeGreaterThan(generation);
    });
    // Row 86: a new reminder's created time orders a delete against it (reminderLiveAt), so it comes from
    // the change clock, after every change the phone has stamped or pulled, whatever its own clock reads.
    it('stamps a new reminder after every change the phone has seen', async () => {
        const { noteChangeTimesSeen } = require('../sync/changeClock');
        const tasks = require('./tasksStorage');
        const seen = Date.now() + 60 * 60 * 1000;
        noteChangeTimesSeen([seen]);
        const [added] = await tasks.addTaskForDate('2026-09-02', 'Call the bank');
        expect(added.createdAt).toBeGreaterThan(seen);
    });
    // Row 74: a reminder's parts each keep the time they last changed. Row 78: choosing what a part
    // already is keeps its value and takes the time, since it is the person's latest choice.
    it("each change moves only its part's time, and choosing what a part already is takes the time", async () => {
        const tasks = require('./tasksStorage');
        let now = 1_000_000;
        const at = jest.spyOn(Date, 'now').mockImplementation(() => now);
        try {
            const day = '2026-09-04';
            await tasks.addTaskForDate(day, 'First');
            now += 1000;
            await tasks.addTaskForDate(day, 'Second');
            const [first, second] = await tasks.getTasksForDate(day);
            now += 1000;
            await tasks.setTaskDoneForDate(day, first.id, true);
            now += 1000;
            await tasks.setTaskReminderForDate(day, first.id, 540);
            now += 1000;
            await tasks.setTaskDoneForDate(day, first.id, true);
            await tasks.setTaskReminderForDate(day, first.id, 540);
            const chosenAgain = (await tasks.getTasksForDate(day)).find((i) => i.id === first.id);
            expect(chosenAgain).toMatchObject({ done: true, doneAt: 1_004_000, reminderMinutes: 540 });
            // Chosen after the first in the same millisecond, the time takes a later one (row 86).
            expect(chosenAgain.remindAt).toBeGreaterThan(1_004_000);
            expect(chosenAgain.remindAt).toBeLessThan(1_005_000);
            now += 1000;
            await tasks.setTaskDoneForDate(day, first.id, false);
            now += 1000;
            await tasks.reorderOpenTasksForDate(day, [second.id, first.id]);
            const byId = Object.fromEntries((await tasks.getTasksForDate(day)).map((i) => [i.id, i]));
            expect(byId[first.id]).toMatchObject({ done: false, doneAt: 1_005_000, reminderMinutes: 540, remindAt: chosenAgain.remindAt, sortIndex: 1, orderAt: 1_006_000 });
            expect(byId[second.id]).toMatchObject({ sortIndex: 0, orderAt: 1_006_000 });
            expect(byId[second.id]).not.toHaveProperty('doneAt');
        }
        finally {
            at.mockRestore();
        }
    });
    // Row 81: a reorder is the person's choice of the day's whole order, so every open reminder takes
    // its time, the ones that kept their places too. A done reminder isn't in the order it chose.
    it('a reorder gives every open reminder its time, moved or not', async () => {
        const tasks = require('./tasksStorage');
        let now = 2_000_000;
        const at = jest.spyOn(Date, 'now').mockImplementation(() => now);
        try {
            const day = '2026-09-05';
            for (const title of ['First', 'Second', 'Third', 'Done']) {
                now += 1000;
                await tasks.addTaskForDate(day, title);
            }
            const [first, second, third, done] = await tasks.getTasksForDate(day);
            await tasks.setTaskDoneForDate(day, done.id, true);
            now += 1000;
            await tasks.reorderOpenTasksForDate(day, [third.id, second.id, first.id]);
            const byId = Object.fromEntries((await tasks.getTasksForDate(day)).map((i) => [i.id, i]));
            expect([first, second, third].map((i) => byId[i.id])).toEqual([
                expect.objectContaining({ sortIndex: 2, orderAt: now }),
                expect.objectContaining({ sortIndex: 1, orderAt: now }),
                expect.objectContaining({ sortIndex: 0, orderAt: now }),
            ]);
            expect(byId[done.id].orderAt ?? 0).toBeLessThan(now);
        }
        finally {
            at.mockRestore();
        }
    });
    // A day's reminders are checked as they load from disk, and as a sync writes them (row 83): what the
    // phone shows after a pull is what it would show after a restart.
    describe('a stored or pulled day of reminders', () => {
        const day = '2026-09-07';
        const kept = { id: 'r1', title: 'Pay rent', done: true, createdAt: 10, sortIndex: 0, reminderMinutes: 0, doneAt: 20, remindAt: 30, orderAt: 40 };
        const cold = async (raw) => {
            const AsyncStorage = require('@react-native-async-storage/async-storage');
            await (AsyncStorage?.default ?? AsyncStorage).setItem(dayShardKey(day), JSON.stringify(raw));
            return require('./tasksStorage').getTasksForDate(day);
        };
        it('keeps every field of a well-formed reminder', async () => {
            expect(await cold([kept, { ...kept, id: 'r2', title: 'Water plants', done: false, sortIndex: 1, reminderMinutes: 1439 }]))
                .toEqual([kept, { ...kept, id: 'r2', title: 'Water plants', done: false, sortIndex: 1, reminderMinutes: 1439 }]);
        });
        it('checks each field at its edges', async () => {
            const at = jest.spyOn(Date, 'now').mockImplementation(() => 5_000);
            try {
                const items = await cold([
                    { id: 'a', title: '  Trimmed  ', createdAt: 1, sortIndex: 2.7, reminderMinutes: 540.4, done: 'yes', doneAt: 0, remindAt: -5, orderAt: NaN },
                    { id: 'b', title: 'No time', createdAt: 2, sortIndex: 3, reminderMinutes: 1440 },
                    { id: 'c', title: 'Negative', createdAt: 3, sortIndex: 4, reminderMinutes: -1 },
                    { id: 'd', title: 'Text time', sortIndex: 5, reminderMinutes: '540' },
                    { id: 'e', title: 'No place' },
                    { id: '', title: 'No id' },
                    { id: 'f', title: '   ' },
                    null,
                ]);
                expect(items).toEqual([
                    { id: 'a', title: 'Trimmed', done: false, createdAt: 1, sortIndex: 2, reminderMinutes: 540 },
                    { id: 'b', title: 'No time', done: false, createdAt: 2, sortIndex: 3, reminderMinutes: null },
                    { id: 'c', title: 'Negative', done: false, createdAt: 3, sortIndex: 4, reminderMinutes: null },
                    { id: 'e', title: 'No place', done: false, createdAt: 5_000, sortIndex: 4, reminderMinutes: null },
                    { id: 'd', title: 'Text time', done: false, createdAt: 5_000, sortIndex: 5, reminderMinutes: null },
                ]);
            }
            finally {
                at.mockRestore();
            }
        });
        it('reads a stored day that is not a list as empty', async () => {
            expect(await cold({ r1: kept })).toEqual([]);
        });
        it('row 83: checks a day a pull writes before anything shows it', async () => {
            const tasks = require('./tasksStorage');
            await tasks.replaceTaskDayShardForSync(day, [{ ...kept, title: '  Pay rent  ', reminderMinutes: 5000 }, { id: 'x', done: true }]);
            expect(await tasks.getTasksForDate(day)).toEqual([{ ...kept, reminderMinutes: null }]);
            await tasks.mergeTaskDayForSync(day, async (current) => [...current, { id: 'y', title: 42 }]);
            expect(await tasks.getTasksForDate(day)).toEqual([{ ...kept, reminderMinutes: null }]);
        });
    });
    // Row 74: the part times live in the day's record, so a phone that restarts still knows when each
    // part changed. Without them its next change would upload every part as set when the reminder was
    // made, and an older change from the other phone would win.
    it('a restart keeps when each part of a reminder last changed', async () => {
        const bridge = require('../sync/syncBridge');
        const notified = jest.spyOn(bridge, 'notifyReminderChanges');
        const tasks = require('./tasksStorage');
        let now = 2_000_000;
        const at = jest.spyOn(Date, 'now').mockImplementation(() => now);
        try {
            const day = '2026-09-06';
            const [made] = await tasks.addTaskForDate(day, 'Call the bank');
            now += 1000;
            await tasks.setTaskDoneForDate(day, made.id, true);
            tasks.resetTasksStorageSessionStateForTests();
            now += 1000;
            await tasks.setTaskReminderForDate(day, made.id, 540);
            expect(notified.mock.calls.at(-1)[0]).toEqual([expect.objectContaining({ itemId: made.id, item: expect.objectContaining({ done: true, doneAt: 2_001_000, reminderMinutes: 540, remindAt: 2_002_000 }) })]);
        }
        finally {
            at.mockRestore();
            notified.mockRestore();
        }
    });
    // Row 74: a delete carries the reminder it removed, so a later change from another phone brings it
    // back with its newest parts.
    it('a delete hands sync the reminder it removed', async () => {
        const bridge = require('../sync/syncBridge');
        const notified = jest.spyOn(bridge, 'notifyReminderChanges');
        const tasks = require('./tasksStorage');
        try {
            const [made] = await tasks.addTaskForDate('2026-09-05', 'Call the bank');
            await tasks.setTaskDoneForDate('2026-09-05', made.id, true);
            await tasks.deleteTaskForDate('2026-09-05', made.id);
            expect(notified.mock.calls.at(-1)[0]).toEqual([expect.objectContaining({ itemId: made.id, deleted: true, item: expect.objectContaining({ id: made.id, done: true, doneAt: expect.any(Number) }) })]);
        }
        finally {
            notified.mockRestore();
        }
    });
    it('migrates legacy day todos once and preserves day API behavior', async () => {
        const mod = require('@react-native-async-storage/async-storage');
        const AsyncStorage = mod?.default ?? mod;
        await AsyncStorage.setItem(LEGACY_KEY, JSON.stringify({
            '2026-09-01': [
                { id: 'legacy-a', title: 'legacy task', done: false, createdAt: 1, sortIndex: 0, reminderMinutes: 540 },
            ],
        }));
        const tasks = require('./tasksStorage');
        expect(await tasks.getTasksForDate('2026-09-01')).toEqual([
            { id: 'dayTodo:2026-09-01:legacy-a', title: 'legacy task', done: false, createdAt: 1, sortIndex: 0, reminderMinutes: 540 },
        ]);
        const raw = JSON.parse((await AsyncStorage.getItem(TASKS_KEY)));
        expect(raw.migratedLegacyDayTodosAt).toEqual(expect.any(Number));
        await tasks.addTaskForDate('2026-09-01', 'new task');
        const dayShard = JSON.parse((await AsyncStorage.getItem(dayShardKey('2026-09-01'))));
        expect(dayShard).toHaveLength(2);
        expect(JSON.parse((await AsyncStorage.getItem(DAY_INDEX_KEY)))).toContain('2026-09-01');
    });
    it('does not drop legacy rows when different days reuse the same item id', async () => {
        const mod = require('@react-native-async-storage/async-storage');
        const AsyncStorage = mod?.default ?? mod;
        await AsyncStorage.setItem(LEGACY_KEY, JSON.stringify({
            '2026-09-01': [{ id: 'same', title: 'first day', done: false, createdAt: 1, sortIndex: 0 }],
            '2026-09-02': [{ id: 'same', title: 'second day', done: false, createdAt: 2, sortIndex: 0 }],
        }));
        const tasks = require('./tasksStorage');
        expect((await tasks.getTasksForDate('2026-09-01'))[0]?.title).toBe('first day');
        expect((await tasks.getTasksForDate('2026-09-02'))[0]?.title).toBe('second day');
    });
    it('round-trips recurrence, subtasks, lists, tags, and history on cold load', async () => {
        const mod = require('@react-native-async-storage/async-storage');
        const AsyncStorage = mod?.default ?? mod;
        await AsyncStorage.setItem(TASKS_KEY, JSON.stringify({
            version: 1,
            tasksById: {
                t1: {
                    id: 't1',
                    title: 'rich task',
                    notes: 'note',
                    status: 'open',
                    priority: 'high',
                    listId: 'l1',
                    tagIds: ['tag1'],
                    subtasks: [{ id: 's1', title: 'sub', done: false, createdAt: 1, completedAt: null, sortIndex: 0 }],
                    reminders: [],
                    recurrence: {
                        id: 'r1',
                        frequency: 'weekly',
                        interval: 1,
                        startDate: '2026-05-11',
                        endDate: null,
                        weekdays: [1, 3],
                        lastGeneratedDate: null,
                    },
                    dueDate: '2026-05-11',
                    sortIndex: 0,
                    createdAt: 1,
                    updatedAt: 1,
                    completedAt: null,
                    archivedAt: null,
                    source: 'task',
                },
            },
            listsById: { l1: { id: 'l1', title: 'List', color: null, archived: false, createdAt: 1, updatedAt: 1, sortIndex: 0 } },
            tagsById: { tag1: { id: 'tag1', title: 'Tag', color: null, createdAt: 1, updatedAt: 1 } },
            historyByTaskId: { t1: [{ id: 'h1', taskId: 't1', type: 'created', at: 1, note: null }] },
            migratedLegacyDayTodosAt: 1,
        }));
        const tasks = require('./tasksStorage');
        const [task] = await tasks.getTasks();
        expect(task?.subtasks[0]?.title).toBe('sub');
        expect(task?.recurrence?.weekdays).toEqual([1, 3]);
    });
    it('prevents duplicate recurrence dates from generating by contract helper', () => {
        const { nextRecurrenceDate } = require('../../lib/todos/taskModel');
        const rule = {
            id: 'r',
            frequency: 'weekdays',
            interval: 1,
            startDate: '2026-05-08',
            endDate: null,
            weekdays: [],
            lastGeneratedDate: null,
        };
        expect(nextRecurrenceDate(rule, '2026-05-08')).toBe('2026-05-11');
    });
    it('handles weekly weekdays and month-end recurrence deterministically', () => {
        const { nextRecurrenceDate } = require('../../lib/todos/taskModel');
        expect(nextRecurrenceDate({ id: 'r', frequency: 'weekly', interval: 1, startDate: '2026-05-11', endDate: null, weekdays: [1, 3], lastGeneratedDate: null }, '2026-05-11')).toBe('2026-05-13');
        expect(nextRecurrenceDate({ id: 'm', frequency: 'monthly', interval: 1, startDate: '2026-01-31', endDate: null, weekdays: [], lastGeneratedDate: null }, '2026-01-31')).toBe('2026-02-28');
    });
    it('generates due recurrence occurrences incrementally without duplicates after restart', async () => {
        const mod = require('@react-native-async-storage/async-storage');
        const AsyncStorage = mod?.default ?? mod;
        await AsyncStorage.setItem(TASKS_KEY, JSON.stringify({
            version: 1,
            tasksById: {
                t1: {
                    id: 't1',
                    title: 'repeat',
                    notes: '',
                    status: 'open',
                    priority: 'medium',
                    listId: null,
                    tagIds: [],
                    subtasks: [],
                    reminders: [],
                    recurrence: {
                        id: 'r1',
                        frequency: 'daily',
                        interval: 1,
                        startDate: '2026-05-11',
                        endDate: null,
                        weekdays: [],
                        lastGeneratedDate: null,
                    },
                    dueDate: '2026-05-11',
                    sortIndex: 0,
                    createdAt: 1,
                    updatedAt: 1,
                    completedAt: null,
                    archivedAt: null,
                    source: 'task',
                },
            },
            listsById: {},
            tagsById: {},
            historyByTaskId: {},
            migratedLegacyDayTodosAt: 1,
        }));
        const tasks = require('./tasksStorage');
        // Row 86: an occurrence is a new reminder, so its created time comes from the change clock too.
        const seen = Date.now() + 60 * 60 * 1000;
        require('../sync/changeClock').noteChangeTimesSeen([seen]);
        expect(await tasks.generateDueTaskRecurrences('2026-05-13', 1)).toEqual({ processedTemplates: 1, generatedOccurrences: 1 });
        tasks.resetTasksStorageSessionStateForTests();
        expect(await tasks.generateDueTaskRecurrences('2026-05-13', 1)).toEqual({ processedTemplates: 1, generatedOccurrences: 1 });
        tasks.resetTasksStorageSessionStateForTests();
        expect(await tasks.generateDueTaskRecurrences('2026-05-13', 1)).toEqual({ processedTemplates: 0, generatedOccurrences: 0 });
        const record = JSON.parse((await AsyncStorage.getItem(TASKS_KEY)));
        expect(record.tasksById['recurrence:r1:2026-05-12']).toBeTruthy();
        expect(record.tasksById['recurrence:r1:2026-05-13']).toBeTruthy();
        expect(record.tasksById['recurrence:r1:2026-05-12'].createdAt).toBeGreaterThan(seen);
        expect(Object.keys(record.tasksById).filter((id) => id.startsWith('recurrence:r1:'))).toHaveLength(2);
    });
});
describe('tasksStorage cloud pull shards', () => {
    beforeEach(async () => {
        globalThis.__KAIRO_CHAOS__ = undefined;
        jest.resetModules();
        const mod = require('@react-native-async-storage/async-storage');
        await (mod?.default ?? mod).clear();
    });
    it('indexes a day shard restored from the cloud so getTasks() returns it', async () => {
        const mod = require('@react-native-async-storage/async-storage');
        const AsyncStorage = mod?.default ?? mod;
        const tasks = require('./tasksStorage');
        await tasks.replaceTaskDayShardForSync('2026-10-05', [
            { id: 'cloud-1', title: 'Restored reminder', done: false, createdAt: 1, sortIndex: 0 },
        ]);
        const titles = async () => (await tasks.getTasks()).map((t) => t.title);
        expect(await titles()).toContain('Restored reminder');
        expect(JSON.parse(await AsyncStorage.getItem(DAY_INDEX_KEY))).toContain('2026-10-05');
        tasks.resetTasksStorageSessionStateForTests();
        expect(await titles()).toContain('Restored reminder');
    });
});
describe('tasksStorage concurrent read and write on a day without a shard', () => {
    beforeEach(async () => {
        globalThis.__KAIRO_CHAOS__ = undefined;
        jest.resetModules();
        const mod = require('@react-native-async-storage/async-storage');
        await (mod?.default ?? mod).clear();
    });
    it('keeps a task added while the same day is being read, across storage timing interleavings', async () => {
        const lost = [];
        for (let seed = 1; seed <= 40; seed += 1) {
            jest.resetModules();
            globalThis.__KAIRO_CHAOS__ = undefined;
            const mod = require('@react-native-async-storage/async-storage');
            const AsyncStorage = mod?.default ?? mod;
            await AsyncStorage.clear();
            await AsyncStorage.setItem(LEGACY_KEY, JSON.stringify({
                '2026-09-01': [{ id: 'legacy-a', title: 'legacy task', done: false, createdAt: 1, sortIndex: 0 }],
            }));
            const tasks = require('./tasksStorage');
            await tasks.getTasksForDate('2026-09-01'); // migrate legacy rows into the tasks record
            // A day that exists only in the record: no shard on disk, nothing cached.
            await AsyncStorage.removeItem(dayShardKey('2026-09-01'));
            tasks.resetTasksStorageSessionStateForTests();
            require('./storageFaultInjection').__resetChaosForTests();
            globalThis.__KAIRO_CHAOS__ = { enabled: true, seed, minDelayMs: 0, maxDelayMs: 6, failOps: ['getItem', 'setItem'] };
            await Promise.all([
                tasks.getTasksForDate('2026-09-01'),
                tasks.addTaskForDate('2026-09-01', 'added during read'),
                tasks.getTasksForDate('2026-09-01'),
            ]);
            globalThis.__KAIRO_CHAOS__ = undefined;
            tasks.resetTasksStorageSessionStateForTests();
            const titles = (await tasks.getTasksForDate('2026-09-01')).map((t) => t.title);
            if (!titles.includes('added during read'))
                lost.push(seed);
        }
        expect(lost).toEqual([]);
    }, 60000);
});
describe('tasksStorage session peek', () => {
    beforeEach(async () => {
        globalThis.__KAIRO_CHAOS__ = undefined;
        jest.resetModules();
        const mod = require('@react-native-async-storage/async-storage');
        await (mod?.default ?? mod).clear();
    });
    it('peekDayTodosFromSessionCache is undefined before warm, then returns items after load', async () => {
        const tasks = require('./tasksStorage');
        expect(tasks.peekDayTodosFromSessionCache('2026-06-01')).toBeUndefined();
        await tasks.addTaskForDate('2026-06-01', 'Walk');
        const peeked = tasks.peekDayTodosFromSessionCache('2026-06-01');
        expect(peeked?.map((t) => t.title)).toEqual(['Walk']);
    });
});

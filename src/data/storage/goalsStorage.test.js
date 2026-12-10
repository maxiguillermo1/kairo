describe('goalsStorage foundation', () => {
    beforeEach(async () => {
        globalThis.__KAIRO_CHAOS__ = undefined;
        jest.resetModules();
        const mod = require('@react-native-async-storage/async-storage');
        await (mod?.default ?? mod).clear();
        const { resetPersistenceBootstrapForTests } = require('../persistence/bootstrap');
        resetPersistenceBootstrapForTests();
    });
    // Row 45: pull decides under the write lock, with the time of this session's last change.
    it('a pull keeps the phone goals when keepLocal says a change landed after the pull began', async () => {
        const goals = require('./goalsStorage');
        const pullStartedAt = Date.now() - 1;
        await goals.upsertGoal({ id: 'g1', title: 'Run', type: 'habit', progress: { currentValue: 0, targetValue: 10, unit: '', frequency: 'daily' } });
        const seen = [];
        const keepLocal = async (lastLocalChangeAt) => {
            seen.push(lastLocalChangeAt >= pullStartedAt);
            return lastLocalChangeAt >= pullStartedAt;
        };
        expect(await goals.patchGoalsForSync(() => ({}), keepLocal)).toBe(false);
        expect(seen).toEqual([true]);
        expect((await goals.getGoals()).map((g) => g.id)).toEqual(['g1']);
        expect(await goals.patchGoalsForSync(() => ({}), async () => false)).toBe(true);
        expect(await goals.getGoals()).toEqual([]);
    });
    // Gate 8: the pull patches the goals it read instead of replacing them all.
    it("a pull's patch applies the rows it read, keeps every other goal, and queues nothing", async () => {
        const goals = require('./goalsStorage');
        await goals.upsertGoal({ id: 'g1', title: 'Run', type: 'habit', progress: { currentValue: 0, targetValue: 10, unit: '', frequency: 'daily' } });
        await goals.upsertGoal({ id: 'g2', title: 'Read', type: 'habit', progress: { currentValue: 0, targetValue: 10, unit: '', frequency: 'daily' } });
        const seen = [];
        expect(await goals.patchGoalsForSync((goalsById) => {
            seen.push(Object.keys(goalsById).sort());
            return { ...goalsById, g1: { ...goalsById.g1, title: 'Run 5k' } };
        }, async () => false)).toBe(true);
        expect(seen).toEqual([['g1', 'g2']]);
        expect((await goals.getGoals()).map((g) => `${g.id} ${g.title}`).sort()).toEqual(['g1 Run 5k', 'g2 Read']);
        expect(await goals.patchGoalsForSync(() => ({}), async () => true)).toBe(false);
        expect(await goals.getGoals()).toHaveLength(2);
    });
    // Row 65: the Goals screen saved a goal's length from the copy it loaded earlier. A sync runs after
    // every change, so a log from the other phone could arrive in between, and that save dropped it.
    it('a save from a copy loaded before a log arrived keeps that log', async () => {
        const goals = require('./goalsStorage');
        const created = await goals.upsertGoal({ title: 'Run', type: 'habit', progress: { currentValue: 0, targetValue: 1000, unit: '', frequency: 'daily' }, durationDays: null });
        const shown = await goals.getGoalById(created.id);
        await goals.addGoalProgress(created.id, '2026-05-11', 1);
        await goals.upsertGoal({ ...shown, durationDays: 30 });
        expect((await goals.getGoalById(created.id)).history.map((h) => h.date)).toEqual(['2026-05-11']);
    });
    // Row 65: a length or resume changes only those fields of the goal as stored now.
    it("changing a goal's length or resuming it keeps everything else as stored now", async () => {
        const goals = require('./goalsStorage');
        const created = await goals.upsertGoal({ title: 'Run', type: 'habit', progress: { currentValue: 0, targetValue: 1000, unit: '', frequency: 'daily' }, durationDays: null });
        const shown = await goals.getGoalById(created.id);
        await goals.addGoalProgress(created.id, '2026-05-11', 1);
        await goals.upsertGoal({ ...(await goals.getGoalById(created.id)), title: 'Run 5k' });
        expect(await goals.setGoalLength(shown.id, 30)).toMatchObject({ title: 'Run 5k', durationDays: 30 });
        await goals.archiveGoal(shown.id);
        expect(await goals.resumeGoal(shown.id)).toMatchObject({ title: 'Run 5k', durationDays: 30, status: 'active', archivedAt: null, completedAt: null });
        expect((await goals.getGoalById(shown.id)).history.map((h) => h.date)).toEqual(['2026-05-11']);
    });
    // Row 78: setting the length a goal already has, from a screen a pull got ahead of, keeps the goal
    // as it is and takes the time: it is the person's latest choice.
    it("a goal's length set to what it already is keeps it and takes the time", async () => {
        const goals = require('./goalsStorage');
        const created = await goals.upsertGoal({ title: 'Read', type: 'habit', progress: { currentValue: 0, targetValue: 10, unit: '', frequency: 'daily' }, durationDays: 30 });
        const before = await goals.getGoalById(created.id);
        const at = jest.spyOn(Date, 'now').mockReturnValue(before.updatedAt + 1000);
        try {
            const same = await goals.setGoalLength(created.id, 30);
            expect(same).toMatchObject({ durationDays: 30, status: 'active', lengthAt: before.updatedAt + 1000, statusAt: before.statusAt });
            const never = await goals.setGoalLength(created.id, null);
            expect(never).toMatchObject({ durationDays: null });
            // Made after the first in the same millisecond, it takes a later time (row 86).
            expect(never.lengthAt).toBeGreaterThan(same.lengthAt);
        }
        finally {
            at.mockRestore();
        }
    });
    // Row 72: a goal's fields keep their own time. A change to them moves it; a log moves only the
    // goal's activity time, unless the log completes the goal, which changes its status.
    it("a log moves the goal's activity time, and only a change to its fields moves their time", async () => {
        const goals = require('./goalsStorage');
        let now = 1_000_000;
        const at = jest.spyOn(Date, 'now').mockImplementation(() => now);
        try {
            const made = await goals.createGoal({ title: 'Run', type: 'habit', progress: { currentValue: 0, targetValue: 10, unit: '', frequency: 'daily' }, durationDays: 2 });
            expect(made).toMatchObject({ updatedAt: now, fieldsAt: now });
            now += 1000;
            expect(await goals.addGoalProgress(made.id, '2026-05-11', 1)).toMatchObject({ status: 'active', updatedAt: 1_001_000, fieldsAt: 1_000_000 });
            now += 1000;
            expect(await goals.setGoalLength(made.id, 3)).toMatchObject({ updatedAt: 1_002_000, fieldsAt: 1_002_000 });
            now += 1000;
            expect(await goals.addGoalProgress(made.id, '2026-05-12', 1)).toMatchObject({ status: 'active', fieldsAt: 1_002_000 });
            now += 1000;
            expect(await goals.addGoalProgress(made.id, '2026-05-13', 1)).toMatchObject({ status: 'completed', updatedAt: 1_004_000, fieldsAt: 1_004_000 });
            now += 1000;
            expect(await goals.resumeGoal(made.id)).toMatchObject({ fieldsAt: 1_005_000 });
            now += 1000;
            await goals.archiveGoal(made.id);
            expect(await goals.getGoalById(made.id)).toMatchObject({ status: 'archived', fieldsAt: 1_006_000 });
            now += 1000;
            await goals.resumeGoal(made.id);
            now += 1000;
            expect(await goals.completeGoal(made.id)).toMatchObject({ status: 'completed', fieldsAt: 1_008_000 });
        }
        finally {
            at.mockRestore();
        }
    });
    // Row 77: a goal's status and its length each keep the time they last changed. A change moves only
    // the part it touches, a log that completes the goal moves the status time, and the times survive a
    // restart.
    it('each change moves only the time of the part it touches, across a restart', async () => {
        const goals = require('./goalsStorage');
        let now = 2_000_000;
        const at = jest.spyOn(Date, 'now').mockImplementation(() => now);
        try {
            const made = await goals.createGoal({ title: 'Run', type: 'habit', progress: { currentValue: 0, targetValue: 10, unit: '', frequency: 'daily' }, durationDays: 2 });
            expect(made).toMatchObject({ statusAt: 2_000_000, lengthAt: 2_000_000, detailsAt: 2_000_000 });
            now += 1000;
            expect(await goals.archiveGoal(made.id)).toMatchObject({ status: 'archived', statusAt: 2_001_000, lengthAt: 2_000_000 });
            now += 1000;
            // Row 78: pausing a goal already paused keeps when it paused and takes the time.
            expect(await goals.archiveGoal(made.id)).toMatchObject({ status: 'archived', archivedAt: 2_001_000, statusAt: 2_002_000, lengthAt: 2_000_000 });
            now += 1000;
            expect(await goals.setGoalLength(made.id, 3)).toMatchObject({ statusAt: 2_002_000, lengthAt: 2_003_000, detailsAt: 2_000_000 });
            now += 1000;
            await goals.resumeGoal(made.id);
            for (const day of ['2026-05-11', '2026-05-12']) {
                now += 1000;
                await goals.addGoalProgress(made.id, day, 1);
            }
            now += 1000;
            expect(await goals.addGoalProgress(made.id, '2026-05-13', 1)).toMatchObject({ status: 'completed', statusAt: 2_007_000, lengthAt: 2_003_000 });
            now += 1000;
            expect(await goals.upsertGoal({ ...(await goals.getGoalById(made.id)), title: 'Run 5k' })).toMatchObject({ title: 'Run 5k', detailsAt: 2_008_000, statusAt: 2_007_000, lengthAt: 2_003_000 });
            goals.resetGoalsStorageSessionStateForTests();
            expect(await goals.getGoalById(made.id)).toMatchObject({ statusAt: 2_007_000, lengthAt: 2_003_000, detailsAt: 2_008_000 });
        }
        finally {
            at.mockRestore();
        }
    });
    // Row 77: a goal's progress count comes from its logged days, so a copy loaded before a log counts
    // fewer. Saving that copy with a new length changes the length, not the goal's details.
    it("a save from a copy with an older progress count doesn't move the details' time", async () => {
        const goals = require('./goalsStorage');
        let now = 3_000_000;
        const at = jest.spyOn(Date, 'now').mockImplementation(() => now);
        try {
            const made = await goals.createGoal({ title: 'Run', type: 'habit', progress: { currentValue: 0, targetValue: 1000, unit: '', frequency: 'daily' }, durationDays: null });
            now += 1000;
            await goals.addGoalProgress(made.id, '2026-05-11', 1);
            now += 1000;
            expect(await goals.upsertGoal({ ...made, durationDays: 30 })).toMatchObject({ durationDays: 30, lengthAt: 3_002_000, detailsAt: 3_000_000 });
        }
        finally {
            at.mockRestore();
        }
    });
    // Row 72: a delete carries the goal's fields as it removed them, so a later change from another
    // phone brings the goal back with its newest fields.
    it("a delete hands sync the goal's fields as it removed them", async () => {
        const bridge = require('../sync/syncBridge');
        const notified = jest.spyOn(bridge, 'notifyGoalsChanged');
        const goals = require('./goalsStorage');
        try {
            const made = await goals.createGoal({ title: 'Run', type: 'habit', progress: { currentValue: 0, targetValue: 10, unit: '', frequency: 'daily' }, durationDays: 7 });
            await goals.setGoalLength(made.id, 30);
            const before = await goals.getGoalById(made.id);
            await goals.deleteGoal(made.id);
            const [, { removedGoals }] = notified.mock.calls.at(-1);
            expect(removedGoals).toEqual([{ id: made.id, at: expect.any(Number), goal: expect.objectContaining({ id: made.id, durationDays: 30, fieldsAt: before.fieldsAt }) }]);
        }
        finally {
            notified.mockRestore();
        }
    });
    // Row 65: a screen makes new goals with createGoal and changes one by id, so it has no call that
    // saves a goal it loaded.
    it('createGoal makes a new goal and refuses one with an id', async () => {
        const goals = require('./goalsStorage');
        const made = await goals.createGoal({ title: 'Read', type: 'habit', progress: { currentValue: 0, targetValue: 10, unit: '', frequency: 'daily' } });
        expect((await goals.getGoals()).map((g) => [g.id, g.title])).toEqual([[made.id, 'Read']]);
        await expect(goals.createGoal({ ...made, title: 'Read more' })).rejects.toThrow('createGoal makes a new goal');
        expect((await goals.getGoalById(made.id)).title).toBe('Read');
    });
    it('creates goals and returns defensive copies', async () => {
        const goals = require('./goalsStorage');
        const created = await goals.upsertGoal({
            title: 'Read gently',
            type: 'target',
            progress: { currentValue: 0, targetValue: 10, unit: 'books', frequency: 'none' },
        });
        created.title = 'mutated';
        const list = await goals.getGoals();
        expect(list[0]?.title).toBe('Read gently');
        list[0].title = 'mutated again';
        expect((await goals.getGoals())[0]?.title).toBe('Read gently');
    });
    it('computes progress and streak with supportive insight', async () => {
        const goals = require('./goalsStorage');
        const { computeGoalProgress } = require('../../lib/goals');
        const goal = await goals.upsertGoal({
            title: 'Meditate',
            type: 'habit',
            progress: { currentValue: 0, targetValue: 3, unit: 'times', frequency: 'weekly' },
            history: [
                { id: 'h1', date: '2026-05-10', value: 1, note: '', createdAt: 1 },
                { id: 'h2', date: '2026-05-11', value: 1, note: '', createdAt: 2 },
            ],
        });
        const result = computeGoalProgress(goal, '2026-05-11');
        expect(result.streak).toBe(2);
        expect(result.insight.message).toContain('2 days');
    });
    it('rejects invalid progress writes and sanitizes persisted goal history', async () => {
        const goals = require('./goalsStorage');
        const goal = await goals.upsertGoal({
            title: 'Walk',
            type: 'habit',
            progress: { currentValue: Number.NaN, targetValue: Number.POSITIVE_INFINITY, unit: 'steps', frequency: 'daily' },
            history: [
                { id: 'bad-date', date: '2026-99-99', value: 1, note: '', createdAt: 1 },
                { id: 'bad-value', date: '2026-05-11', value: Number.NaN, note: '', createdAt: 2 },
                { id: 'good', date: '2026-05-11', value: 1, note: '', createdAt: 3 },
            ],
        });
        expect(goal.progress.currentValue).toBe(1);
        expect(goal.progress.targetValue).toBe(1);
        expect(goal.history).toHaveLength(1);
        expect(await goals.addGoalProgress(goal.id, 'bad-date', 1)).toBeNull();
        expect(await goals.addGoalProgress(goal.id, '2026-05-12', Number.NaN)).toBeNull();
        expect(await goals.addGoalProgress(goal.id, '2026-05-12', -1)).toBeNull();
    });
    it('stores a daily goal log note with progress history', async () => {
        const goals = require('./goalsStorage');
        const goal = await goals.upsertGoal({
            title: 'Daily walk',
            type: 'target',
            progress: { currentValue: 0, targetValue: 30, unit: 'minutes per day', frequency: 'daily' },
        });
        const updated = await goals.addGoalProgress(goal.id, '2026-05-11', 20, 'Felt steady after lunch.');
        expect(updated?.history[0]).toMatchObject({
            date: '2026-05-11',
            value: 20,
            note: 'Felt steady after lunch.',
        });
    });
    it('updates the same-day note without increasing progress twice', async () => {
        const goals = require('./goalsStorage');
        const goal = await goals.upsertGoal({
            title: 'Daily walk',
            type: 'target',
            progress: { currentValue: 0, targetValue: 30, unit: 'minutes per day', frequency: 'daily' },
        });
        const first = await goals.addGoalProgress(goal.id, '2026-05-11', 20, 'First log.');
        const second = await goals.addGoalProgress(goal.id, '2026-05-11', 20, 'Duplicate log.');
        expect(first?.progress.currentValue).toBe(20);
        expect(second?.progress.currentValue).toBe(20);
        expect(second?.history).toHaveLength(1);
        expect(second?.history[0]?.value).toBe(20);
        expect(second?.history[0]?.note).toBe('Duplicate log.');
    });
    it('updates same-day value when the note is unchanged (e.g. empty note)', async () => {
        const goals = require('./goalsStorage');
        const goal = await goals.upsertGoal({
            title: 'Water',
            type: 'target',
            progress: { currentValue: 0, targetValue: 100, unit: 'ml', frequency: 'daily' },
        });
        const first = await goals.addGoalProgress(goal.id, '2026-05-11', 250, '');
        expect(first?.progress.currentValue).toBe(250);
        const second = await goals.addGoalProgress(goal.id, '2026-05-11', 400, '');
        expect(second?.progress.currentValue).toBe(400);
        expect(second?.history).toHaveLength(1);
        expect(second?.history[0]?.value).toBe(400);
    });
    it('uses duration days for percent and supports never-ending counters', async () => {
        const goals = require('./goalsStorage');
        const { computeGoalProgress } = require('../../lib/goals');
        const goal = await goals.upsertGoal({
            title: 'Walk daily',
            type: 'habit',
            durationDays: 2,
            progress: { currentValue: 0, targetValue: 99, unit: 'times', frequency: 'daily' },
        });
        const first = await goals.addGoalProgress(goal.id, '2026-05-11', 1);
        expect(Math.round(computeGoalProgress(first).percent)).toBe(50);
        const second = await goals.addGoalProgress(goal.id, '2026-05-12', 1);
        expect(Math.round(computeGoalProgress(second).percent)).toBe(100);
        expect(second?.status).toBe('completed');
        const endless = await goals.upsertGoal({
            id: second.id,
            title: second.title,
            type: second.type,
            status: 'active',
            category: second.category,
            durationDays: null,
            progress: second.progress,
            history: second.history,
            completedAt: null,
        });
        expect(computeGoalProgress(endless).percent).toBe(0);
        expect(endless.status).toBe('active');
    });
    it("Today's goal summaries have the streak and percent computeGoalProgress gives", async () => {
        const goals = require('./goalsStorage');
        const { computeGoalProgress } = require('../../lib/goals');
        const { getToday } = require('../../lib/utils/date');
        const today = getToday();
        const [yy, mm, dd] = today.split('-').map(Number);
        const prev = new Date(yy || 1970, (mm || 1) - 1, dd || 1);
        prev.setDate(prev.getDate() - 1);
        const yesterday = `${prev.getFullYear()}-${String(prev.getMonth() + 1).padStart(2, '0')}-${String(prev.getDate()).padStart(2, '0')}`;
        await goals.upsertGoal({
            title: 'Streak check',
            type: 'habit',
            progress: { currentValue: 2, targetValue: 10, unit: '', frequency: 'daily' },
            history: [
                { id: 'a', date: yesterday, value: 1, note: '', createdAt: 1 },
                { id: 'b', date: today, value: 1, note: '', createdAt: 2 },
            ],
        });
        const list = await goals.getGoals();
        const summaries = await goals.getTodayGoalSummaries();
        expect(summaries).toHaveLength(1);
        const g = list[0];
        const c = computeGoalProgress(g, today);
        expect(summaries[0].streak).toBe(c.streak);
        expect(summaries[0].completedToday).toBe(c.completedToday);
        expect(summaries[0].percent).toBeCloseTo(c.percent, 10);
        expect(summaries[0].loggedDays).toBe(2);
    });
    it('shows Today the active goals, the most recently changed first, up to its limit, from disk and from the cache alike', async () => {
        const goals = require('./goalsStorage');
        let now = 1_000;
        const at = jest.spyOn(Date, 'now').mockImplementation(() => now);
        try {
            const made = {};
            for (const title of ['Older', 'Newer', 'Newest', 'Done', 'Paused']) {
                now += 1_000;
                made[title] = (await goals.createGoal({ title, type: 'habit', progress: { currentValue: 0, targetValue: 1, unit: '', frequency: 'daily' } })).id;
            }
            now += 1_000;
            await goals.completeGoal(made.Done);
            await goals.archiveGoal(made.Paused);
            const titles = (summaries) => summaries.map((g) => g.title);
            expect(titles(await goals.getTodayGoalSummaries())).toEqual(['Newest', 'Newer', 'Older']);
            expect(titles(await goals.getTodayGoalSummaries(2))).toEqual(['Newest', 'Newer']);
            expect(titles(await goals.getTodayGoalSummaries(-1))).toEqual([]);
            expect(titles(goals.peekTodayGoalSummariesFromSessionCache(2))).toEqual(['Newest', 'Newer']);
        }
        finally {
            at.mockRestore();
        }
    });
    it('does not mutate paused goals through progress writes', async () => {
        const goals = require('./goalsStorage');
        const goal = await goals.upsertGoal({
            title: 'Paused goal',
            type: 'habit',
            status: 'archived',
            progress: { currentValue: 0, targetValue: 10, unit: 'days', frequency: 'daily' },
        });
        const updated = await goals.addGoalProgress(goal.id, '2026-05-11', 1, 'Should not save');
        expect(updated?.progress.currentValue).toBe(0);
        expect(updated?.history).toHaveLength(0);
        expect(updated?.status).toBe('archived');
    });
    it('rejects progress writes on completed goals', async () => {
        const goals = require('./goalsStorage');
        const g = await goals.upsertGoal({
            title: 'Done',
            type: 'habit',
            status: 'completed',
            progress: { currentValue: 0, targetValue: 1, unit: '', frequency: 'daily' },
            history: [{ id: 'h', date: '2026-05-01', value: 1, note: '', createdAt: 1 }],
        });
        const out = await goals.addGoalProgress(g.id, '2026-05-11', 1);
        expect(out?.history).toHaveLength(1);
        expect(out?.status).toBe('completed');
    });
    it('merges duplicate same-day history rows on upsert', async () => {
        const goals = require('./goalsStorage');
        const g = await goals.upsertGoal({
            title: 'Dup',
            type: 'target',
            progress: { currentValue: 0, targetValue: 30, unit: 'm', frequency: 'daily' },
            history: [
                { id: 'a', date: '2026-05-11', value: 10, note: '', createdAt: 1 },
                { id: 'b', date: '2026-05-11', value: 30, note: 'win', createdAt: 99 },
            ],
        });
        expect(g.history.filter((h) => h.date === '2026-05-11')).toHaveLength(1);
        expect(g.history[0].value).toBe(30);
        expect(g.progress.currentValue).toBe(30);
    });
    it('completeGoal marks an active goal completed, and a goal that is not active stays as it is', async () => {
        const goals = require('./goalsStorage');
        const g = await goals.upsertGoal({
            title: 'Finish line',
            type: 'habit',
            progress: { currentValue: 0, targetValue: 1, unit: '', frequency: 'daily' },
        });
        await goals.completeGoal(g.id);
        const list = await goals.getGoals();
        expect(list[0]?.status).toBe('completed');
        expect(list[0]?.completedAt).not.toBeNull();
        const at = jest.spyOn(Date, 'now').mockReturnValue(list[0].updatedAt + 1000);
        try {
            expect(await goals.completeGoal(g.id)).toMatchObject({ updatedAt: list[0].updatedAt, completedAt: list[0].completedAt });
        }
        finally {
            at.mockRestore();
        }
    });
    it('migrates v1 disk record to v2 and snapshots pre-migration JSON', async () => {
        const mod = require('@react-native-async-storage/async-storage');
        const AsyncStorage = mod.default ?? mod;
        await AsyncStorage.setItem('kairo.goals', JSON.stringify({
            version: 1,
            goalsById: {
                walk: {
                    id: 'walk',
                    title: 'Walk',
                    type: 'habit',
                    status: 'active',
                    category: 'personal',
                    progress: { currentValue: 0, targetValue: 3, unit: '', frequency: 'daily' },
                    history: [],
                },
            },
        }));
        expect(await AsyncStorage.getItem('kairo.goals')).toContain('walk');
        const goals = require('./goalsStorage');
        const pre = goals.testParseGoalsDiskJson(await AsyncStorage.getItem('kairo.goals'));
        expect(pre.corrupt).toBe(false);
        expect(pre.wasMigrated).toBe(true);
        expect(Object.keys(pre.record.goalsById)).toEqual(['walk']);
        await goals.getGoals();
        const raw = await AsyncStorage.getItem('kairo.goals');
        const body = JSON.parse(raw);
        expect(body.version).toBe(2);
        expect(body.goalsById.walk?.id).toBe('walk');
        const keys = await AsyncStorage.getAllKeys();
        expect(keys.some((k) => k.startsWith('kairo.goals.migrate_backup.'))).toBe(true);
    });
    it('does not re-backup when record is already v2', async () => {
        const mod = require('@react-native-async-storage/async-storage');
        const AsyncStorage = mod.default ?? mod;
        await AsyncStorage.setItem('kairo.goals', JSON.stringify({ version: 2, goalsById: {} }));
        const goals = require('./goalsStorage');
        goals.resetGoalsStorageSessionStateForTests();
        await goals.getGoals();
        const keys = await AsyncStorage.getAllKeys();
        expect(keys.some((k) => k.startsWith('kairo.goals.migrate_backup.'))).toBe(false);
    });
});

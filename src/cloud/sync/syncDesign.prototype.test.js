/**
 * @fileoverview Observations for docs/engineering/SYNC_DESIGN.md. Each test runs the real storage,
 * sync bridge, outbox, pull and push against an in-memory Supabase. The tests began as `it.failing`
 * for each bug the design had to fix (rows 8, 11, 33–36) and became plain tests as the fixes landed.
 */
jest.mock('../supabase/client', () => ({
    isSupabaseConfigured: () => true,
    getSupabaseClient: () => mockCloud.client,
}));
jest.mock('../auth/authService', () => ({ restoreAuthSession: jest.fn(async () => null) }));
jest.mock('../supabase/sessionStorage', () => ({ hasPersistedAuthSession: async () => true, readPersistedAuthUserId: async () => 'user-1' }));
// The real registerKairoCloudPullApplier registers through a dynamic import() that Jest can't run.
// Same applier, registered directly, so tests can drive freshSignInFlow as the app does.
jest.mock('../../data/sync/cloudPullApplier', () => {
    const actual = jest.requireActual('../../data/sync/cloudPullApplier');
    return {
        ...actual,
        registerKairoCloudPullApplier: async () => require('./syncEngine').registerCloudPullApplier(actual.kairoCloudPullApplier),
    };
});

/** Like a Supabase project on default settings, a select returns at most 1,000 rows (audit row 37). */
const mockCloud = require('./testing/fakePostgrest').createFakePostgrest();

const USER = { id: 'user-1' };
const SESSION = { user: USER, access_token: 't' };
const flush = () => new Promise((r) => setTimeout(r, 30));

let mood;
let habits;
let outbox;
let engine;
let bridge;

beforeEach(async () => {
    jest.resetModules();
    mockCloud.reset();
    const AsyncStorage = require('@react-native-async-storage/async-storage');
    await (AsyncStorage.default ?? AsyncStorage).clear();
    mood = require('../../data/storage/moodStorage');
    habits = require('../../data/storage/habitSelectionsStorage');
    outbox = require('./syncOutbox');
    engine = require('./syncEngine');
    bridge = require('../../data/sync/syncBridge');
    require('../auth/authSessionCache').setCachedAuthSession(SESSION);
    // registerKairoCloudPullApplier uses a dynamic import() that Jest can't run; same applier.
    engine.registerCloudPullApplier(require('../../data/sync/cloudPullApplier').kairoCloudPullApplier);
});

afterEach(() => {
    bridge.resetSyncBridgeForTests();
    engine.resetSyncEngineForTests();
});

/** Save locally, let the bridge enqueue, then run one sync cycle (what the 400 ms debounce does). */
async function saveThenSync(fn) {
    await fn();
    await flush();
    bridge.resetSyncBridgeForTests();
    await engine.runSyncCycle(SESSION);
}

const cloudMood = (date) => mockCloud.tables.mood_entries?.find((r) => r.date === date && !r.deleted_at);

/** `count` consecutive local day keys from `first`. */
function dayKeys(count, first = new Date(2016, 0, 1)) {
    const { toLocalDayKey } = require('../../lib/utils/date');
    return Array.from({ length: count }, (_, i) => toLocalDayKey(new Date(first.getFullYear(), first.getMonth(), first.getDate() + i)));
}

describe('sync design observations', () => {
    it('A queued mood edit reaches the outbox with the same updatedAt as the stored entry', async () => {
        await mood.upsertEntry({ date: '2026-11-20', mood: 'B', note: 'first' });
        await flush();
        const [op] = await outbox.peekOutbox();
        const local = await mood.getEntry('2026-11-20');
        expect(op.kind).toBe('mood_upsert');
        expect(op.entry.updatedAt).toBe(local.updatedAt);
    });

    // Q1 (fixed): the old outboxReconcile dropped a mood op when local.updatedAt >= op.updatedAt. The op *is* the
    // local entry, so they are equal and the op is dropped before the push runs.
    it('Q1 a new mood entry saved while signed in reaches the cloud', async () => {
        await saveThenSync(() => mood.upsertEntry({ date: '2026-11-21', mood: 'A', note: 'new day' }));
        expect(await outbox.peekOutbox()).toHaveLength(0);
        expect(cloudMood('2026-11-21')?.mood).toBe('A');
    });

    it('Q1 an edit to an already-synced entry reaches the cloud', async () => {
        mockCloud.tables.mood_entries = [
            { user_id: USER.id, date: '2026-11-22', mood: 'C', note: 'old', created_at_ms: 1, updated_at_ms: 1, deleted_at: null },
        ];
        await saveThenSync(() => mood.upsertEntry({ date: '2026-11-22', mood: 'A', note: 'edited' }));
        expect((await mood.getEntry('2026-11-22')).note).toBe('edited');
        expect(cloudMood('2026-11-22')?.mood).toBe('A');
    });

    // Row 34 repair: edits dropped before the fix are queued once more on the next sync.
    it('an edit dropped before the fix reaches the cloud on the next sync', async () => {
        mockCloud.tables.mood_entries = [
            { user_id: USER.id, date: '2026-11-19', mood: 'C', note: 'old', created_at_ms: 1, updated_at_ms: 1, deleted_at: null },
        ];
        await mood.upsertEntry({ date: '2026-11-19', mood: 'A', note: 'dropped edit' });
        await flush();
        await outbox.clearOutbox(); // what the old reconcile did to it
        await engine.runSyncCycle(SESSION);
        expect(cloudMood('2026-11-19')?.mood).toBe('A');
    });

    it('the one-time re-queue does not overwrite a newer copy from another device', async () => {
        await mood.upsertEntry({ date: '2026-11-18', mood: 'C', note: 'this phone' });
        await flush();
        await outbox.clearOutbox();
        const later = (await mood.getEntry('2026-11-18')).updatedAt + 60000;
        mockCloud.tables.mood_entries = [
            { user_id: USER.id, date: '2026-11-18', mood: 'A', note: 'other device', created_at_ms: 1, updated_at_ms: later, deleted_at: null },
        ];
        await engine.runSyncCycle(SESSION);
        expect(cloudMood('2026-11-18')?.mood).toBe('A');
        expect((await mood.getEntry('2026-11-18')).mood).toBe('A');
    });

    // Q2: a deleted entry comes back: pull re-adds the cloud row (local has no entry), then
    // reconcile drops the delete because the entry exists locally again.
    it('Q2 a deleted entry stays deleted after the next sync', async () => {
        mockCloud.tables.mood_entries = [
            { user_id: USER.id, date: '2026-11-23', mood: 'B', note: 'private', created_at_ms: 1, updated_at_ms: 1, deleted_at: null },
        ];
        await engine.runSyncCycle(SESSION);
        expect((await mood.getEntry('2026-11-23'))?.note).toBe('private');
        await saveThenSync(() => mood.deleteEntry('2026-11-23'));
        expect(await mood.getEntry('2026-11-23')).toBeFalsy();
        expect(cloudMood('2026-11-23')).toBeUndefined();
    });

    it('row 35 an entry deleted on another device is removed here on the next sync', async () => {
        await mood.upsertEntry({ date: '2026-11-17', mood: 'B', note: 'old note' });
        await flush();
        await outbox.clearOutbox();
        const later = (await mood.getEntry('2026-11-17')).updatedAt + 60000;
        mockCloud.tables.mood_entries = [
            { user_id: USER.id, date: '2026-11-17', mood: 'F', note: '', created_at_ms: later, updated_at_ms: later, deleted_at: new Date(later).toISOString() },
        ];
        await engine.runSyncCycle(SESSION);
        expect(await mood.getEntry('2026-11-17')).toBeFalsy();
    });

    // Row 11: goals push deleted every cloud goal, then inserted; a failed insert left none.
    it('row 11 a failed goals write leaves the cloud goals in place', async () => {
        mockCloud.tables.goals = [{ user_id: USER.id, id: 'g1', payload_json: { id: 'g1', title: 'Run' }, updated_at_ms: 1, deleted_at: null }];
        mockCloud.failWriteOnce.add('goals');
        await outbox.enqueueSyncOperation({
            kind: 'goals_snapshot',
            record: { goalsById: { g1: { id: 'g1', title: 'Run', updatedAt: 2, history: [] } } },
        });
        await require('./cloudPush').pushOutboxToCloud(USER);
        expect(mockCloud.tables.goals).toHaveLength(1);
    });

    it('row 11 a goals push removes only the goals deleted on the device', async () => {
        mockCloud.tables.goals = [
            { user_id: USER.id, id: 'keep', payload_json: { id: 'keep', title: 'Run' }, updated_at_ms: 1, deleted_at: null },
            { user_id: USER.id, id: 'gone', payload_json: { id: 'gone', title: 'Old' }, updated_at_ms: 1, deleted_at: null },
        ];
        mockCloud.tables.goal_progress = [
            { user_id: USER.id, goal_id: 'keep', date: '2026-11-01', value: 1, note: '', created_at_ms: 1, updated_at_ms: 1 },
            { user_id: USER.id, goal_id: 'keep', date: '2026-11-02', value: 1, note: '', created_at_ms: 1, updated_at_ms: 1 },
            { user_id: USER.id, goal_id: 'gone', date: '2026-11-01', value: 1, note: '', created_at_ms: 1, updated_at_ms: 1 },
        ];
        await outbox.enqueueSyncOperation({
            kind: 'goals_snapshot',
            record: { goalsById: { keep: { id: 'keep', title: 'Run far', updatedAt: 2, history: [{ date: '2026-11-02', value: 3, note: '', createdAt: 2 }] } } },
            removedGoals: [{ id: 'gone', at: 5 }],
        });
        await require('./cloudPush').pushOutboxToCloud(USER);
        // Row 45: a deleted goal stays as a tombstone, and its own progress is left alone. Row 65: a
        // day the snapshot lacks stays too.
        const live = (rows) => rows.filter((r) => !r.deleted_at);
        expect(live(mockCloud.tables.goals).map((g) => [g.id, g.payload_json.title])).toEqual([['keep', 'Run far']]);
        expect(live(mockCloud.tables.goal_progress).filter((p) => p.goal_id === 'keep').map((p) => [p.date, p.value]).sort()).toEqual([['2026-11-01', 1], ['2026-11-02', 3]]);
        expect(await outbox.peekOutbox()).toHaveLength(0);
    });

    // Row 65: an older version queued the days a goal edit dropped, and push deleted them. Those edits
    // were saved from a list loaded before a sync, so the days were another phone's logs.
    it('row 65 a day an older version queued as removed stays in the cloud', async () => {
        const day = (date, value) => ({ user_id: USER.id, goal_id: 'g1', date, value, note: '', created_at_ms: 1, updated_at_ms: 1 });
        mockCloud.tables.goals = [{ user_id: USER.id, id: 'g1', payload_json: { id: 'g1', title: 'Run' }, updated_at_ms: 1, deleted_at: null }];
        mockCloud.tables.goal_progress = [day('2026-11-01', 1), day('2026-11-02', 1)];
        await outbox.enqueueSyncOperation({
            kind: 'goals_snapshot',
            record: { goalsById: { g1: { id: 'g1', title: 'Run', updatedAt: 2, history: [{ date: '2026-11-02', value: 1, note: '', createdAt: 1 }] } } },
            removedGoals: [],
            removedProgress: [{ goalId: 'g1', date: '2026-11-01', at: 5 }],
        });
        await require('./cloudPush').pushOutboxToCloud(USER);
        expect(mockCloud.tables.goal_progress.filter((p) => !p.deleted_at).map((p) => p.date).sort()).toEqual(['2026-11-01', '2026-11-02']);
        expect(await outbox.peekOutbox()).toHaveLength(0);
    });

    it('row 11 a failed habits write leaves the cloud habits in place, and the changes go through on retry', async () => {
        mockCloud.tables.habit_selections = [
            { user_id: USER.id, date: '2026-11-01', habit_id: 'workout', updated_at_ms: 1, deleted_at: null },
            { user_id: USER.id, date: '2026-11-02', habit_id: 'workout', updated_at_ms: 1, deleted_at: null },
        ];
        await outbox.enqueueSyncOperationsBatch([
            { kind: 'habit_change', date: '2026-11-01', habitId: 'workout', checked: false, at: 5 },
            { kind: 'habit_change', date: '2026-11-03', habitId: 'workout', checked: true, at: 5 },
        ]);
        const live = () => mockCloud.tables.habit_selections.filter((r) => !r.deleted_at).map((r) => r.date).sort();
        mockCloud.failWriteOnce.add('habit_selections');
        await require('./cloudPush').pushOutboxToCloud(USER);
        expect(live()).toEqual(['2026-11-01', '2026-11-02']);
        expect(await outbox.peekOutbox()).toHaveLength(2);
        await require('./cloudPush').pushOutboxToCloud(USER);
        expect(live()).toEqual(['2026-11-02', '2026-11-03']);
    });

    // Row 8: a habit toggled while a pull was in flight was not queued, and the pull then replaced
    // local habits with the cloud copy.
    it('row 8 a habit toggled during a pull survives the pull', async () => {
        const release = mockCloud.holdNextRead('habit_selections');
        const sync = engine.runSyncCycle(SESSION);
        await flush();
        await habits.toggleHabitForDate('2026-11-24', 'workout');
        await flush();
        release();
        await sync;
        expect(await habits.getHabitSelectionsForDate('2026-11-24')).toContain('workout');
    });

    it('row 8 a habit toggled during a pull also reaches the cloud', async () => {
        const release = mockCloud.holdNextRead('habit_selections');
        const sync = engine.runSyncCycle(SESSION);
        await flush();
        await habits.toggleHabitForDate('2026-11-24', 'workout');
        await flush();
        release();
        await sync;
        await engine.runSyncCycle(SESSION);
        expect(mockCloud.tables.habit_selections?.map((r) => r.date)).toContain('2026-11-24');
    });

    it('a goal changed on the device is not replaced by the older cloud copy at the next pull', async () => {
        const goals = require('../../data/storage/goalsStorage');
        mockCloud.tables.goals = [{ user_id: USER.id, id: 'g1', payload_json: { id: 'g1', type: 'habit', title: 'Cloud title', createdAt: 1, updatedAt: 1 }, updated_at_ms: 1, deleted_at: null }];
        await goals.upsertGoal({ id: 'g1', type: 'habit', title: 'Device title' });
        await flush();
        await engine.runSyncCycle(SESSION);
        expect((await goals.getGoalById('g1'))?.title).toBe('Device title');
        expect(mockCloud.tables.goals.find((g) => g.id === 'g1').payload_json.title).toBe('Device title');
    });

    it('a pull queues nothing for upload (no echo of cloud data)', async () => {
        mockCloud.tables.goals = [{ user_id: USER.id, id: 'g1', payload_json: { id: 'g1', type: 'habit', title: 'Run', createdAt: 1, updatedAt: 1 }, updated_at_ms: 1, deleted_at: null }];
        mockCloud.tables.app_settings = [{ user_id: USER.id, settings_json: { habitsEnabled: true }, updated_at_ms: 1 }];
        mockCloud.tables.tracked_habits = [{ user_id: USER.id, habit_ids: ['workout'], updated_at_ms: 1 }];
        mockCloud.tables.tasks_records = [{ user_id: USER.id, payload_json: { version: 1, tasksById: {} }, updated_at_ms: 1 }];
        mockCloud.tables.insights_reflection_timing = [{ user_id: USER.id, payload_json: {}, updated_at_ms: 1 }];
        await engine.runSyncCycle(SESSION);
        await flush();
        expect(await outbox.peekOutbox()).toEqual([]);
    });

    // Outbox order: the bridge awaits a session lookup before enqueueing, so a later write can
    // enter the outbox first. The outbox keeps only the last-enqueued snapshot of each kind, so the
    // older snapshot replaces the newer one.
    it('the outbox keeps the newest goals snapshot when session lookups finish out of order', async () => {
        const cache = require('../auth/authSessionCache');
        cache.resetAuthSessionCacheForTests();
        const auth = require('../auth/authService');
        const delays = [40, 5];
        auth.restoreAuthSession.mockImplementation(() => new Promise((r) => setTimeout(() => r(SESSION), delays.shift() ?? 0)));
        bridge.notifyGoalsChanged({ goalsById: { g1: { id: 'g1', title: 'older' } } });
        bridge.notifyGoalsChanged({ goalsById: { g1: { id: 'g1', title: 'newer' } } });
        await new Promise((r) => setTimeout(r, 80));
        const titles = (await outbox.peekOutbox()).map((op) => op.record.goalsById.g1.title);
        expect(titles).toEqual(['newer']);
    });

    // Row 33: the sign-out wipe itself still discards unsynced edits. The guard is in front of it:
    // confirmSignOut (D2) tries one upload and warns before the user confirms.
    it('row 33 sign-out discards an edit that never reached the cloud', async () => {
        await mood.upsertEntry({ date: '2026-11-25', mood: 'B', note: 'offline note' });
        await flush();
        expect(await outbox.peekOutbox()).toHaveLength(1);
        expect(cloudMood('2026-11-25')).toBeUndefined();
        await engine.onUserSignedOut();
        await require('../../data/sync/cloudLogout').clearLocalUserDataOnLogout();
        expect(await outbox.peekOutbox()).toHaveLength(0);
        expect(await mood.getEntry('2026-11-25')).toBeFalsy();
        expect(cloudMood('2026-11-25')).toBeUndefined();
    });

    // Q1 + row 33 as a user sees it: an entry edited online after sign-in, then sign out and back in.
    it('an entry edited online survives signing out and back in (note sync on)', async () => {
        await require('../../data/sync/journalNoteSync').setSyncJournalNotes(true);
        await flush();
        await outbox.clearOutbox();
        mockCloud.tables.mood_entries = [
            { user_id: USER.id, date: '2026-11-27', mood: 'C', note: 'at sign-in', created_at_ms: 1, updated_at_ms: 1, deleted_at: null },
        ];
        await engine.runSyncCycle(SESSION);
        await saveThenSync(() => mood.upsertEntry({ date: '2026-11-27', mood: 'A', note: 'edited online' }));
        await engine.onUserSignedOut();
        await require('../../data/sync/cloudLogout').clearLocalUserDataOnLogout();
        await engine.runInitialCloudRestore(USER);
        expect((await mood.getEntry('2026-11-27'))?.note).toBe('edited online');
    });

    // D1 consequence, which the sign-out alert states: with note sync off, a note lives only here.
    it('with note sync off, signing out and back in keeps the mood but not the note', async () => {
        await saveThenSync(() => mood.upsertEntry({ date: '2026-11-14', mood: 'A', note: 'device only' }));
        await engine.onUserSignedOut();
        await require('../../data/sync/cloudLogout').clearLocalUserDataOnLogout();
        await engine.runInitialCloudRestore(USER);
        const restored = await mood.getEntry('2026-11-14');
        expect(restored?.mood).toBe('A');
        expect(restored?.note).toBe('');
    });

    // Row 39: pull read local entries, merged, and wrote the merge back. A save landing between the
    // read and the write was replaced by its older value until the next sync.
    it('row 39 an edit saved while a pull merges stays on the device', async () => {
        mockCloud.tables.mood_entries = [
            { user_id: USER.id, date: '2026-11-20', mood: 'B', note: '', created_at_ms: 1, updated_at_ms: 1, deleted_at: null },
        ];
        await engine.runSyncCycle(SESSION);
        let save;
        const merge = require('./moodMerge');
        const realMerge = merge.mergeMoodEntries;
        jest.spyOn(merge, 'mergeMoodEntries').mockImplementationOnce((...args) => {
            save = mood.upsertEntry({ date: '2026-11-20', mood: 'A', note: '' });
            return realMerge(...args);
        });
        await engine.runSyncCycle(SESSION);
        await save;
        expect((await mood.getEntry('2026-11-20')).mood).toBe('A');
    });

    // Row 37: a Supabase project returns at most 1,000 rows a select, and pull read whole tables
    // without paging, so a new phone restored only part of a long history. 2,524 daily entries is
    // the synthetic dataset behind the audit's release measurements. Reads now page (cloudRead.js).
    it('row 37 a new phone restores every entry of a long history', async () => {
        const { toLocalDayKey } = require('../../lib/utils/date');
        mockCloud.tables.mood_entries = Array.from({ length: 2524 }, (_, i) => ({
            user_id: USER.id,
            date: toLocalDayKey(new Date(2020, 0, 1 + i)),
            mood: 'B',
            note: '',
            created_at_ms: i + 1,
            updated_at_ms: i + 1,
            deleted_at: null,
        }));
        await engine.runInitialCloudRestore(USER);
        expect(Object.keys(await mood.getAllEntries())).toHaveLength(2524);
    });

    // Row 37 on a phone already in use. Pull replaces local habits and goals with what it read, so a
    // read cut at 1,000 rows also removes check-offs and progress from the device at every sync.
    it('row 37 a pull keeps habit check-offs past the first 1,000 cloud rows', async () => {
        const days = dayKeys(1200);
        mockCloud.tables.habit_selections = days.map((date) => ({ user_id: USER.id, date, habit_id: 'workout', updated_at_ms: 1 }));
        await habits.setAllHabitSelectionsRecord(Object.fromEntries(days.map((date) => [date, ['workout']])));
        await engine.runSyncCycle(SESSION);
        expect(Object.keys(await habits.getHabitSelectionsRecordSnapshot())).toHaveLength(1200);
    });

    it('row 37 a pull keeps goal progress past the first 1,000 cloud rows', async () => {
        const goals = require('../../data/storage/goalsStorage');
        const goal = { id: 'g1', type: 'habit', title: 'Run', createdAt: 1, updatedAt: 1 };
        const history = dayKeys(1200).map((date, i) => ({ id: `g1:${date}`, date, value: 1, note: '', createdAt: i + 1 }));
        await goals.mergeGoalsForSync(() => [{ ...goal, history }]);
        mockCloud.tables.goals = [{ user_id: USER.id, id: 'g1', payload_json: goal, updated_at_ms: 1, deleted_at: null }];
        mockCloud.tables.goal_progress = history.map((h) => ({
            user_id: USER.id, goal_id: 'g1', date: h.date, value: 1, note: '', created_at_ms: h.createdAt, updated_at_ms: h.createdAt,
        }));
        await engine.runSyncCycle(SESSION);
        expect((await goals.getGoalById('g1')).history).toHaveLength(1200);
    });

    // Row 37 in push: it once decided what to delete from a capped read, so a check-off removed past
    // the first 1,000 rows stayed. Since row 44 a cleared check-off uploads as a tombstone row.
    it('row 37 a habit check-off removed past the first 1,000 cloud rows leaves the cloud', async () => {
        const days = dayKeys(1200);
        mockCloud.tables.habit_selections = days.map((date) => ({ user_id: USER.id, date, habit_id: 'workout', updated_at_ms: 1 }));
        await habits.setAllHabitSelectionsRecord(Object.fromEntries(days.map((date) => [date, ['workout']])));
        await saveThenSync(() => habits.setHabitChecked(days[1100], 'workout', false));
        expect(mockCloud.tables.habit_selections.some((r) => r.date === days[1100] && !r.deleted_at)).toBe(false);
    });

    // Row 40: push deletes every cloud row missing from this phone's snapshot, so it can't tell a
    // check-off removed here from one another phone added after this phone last pulled. A change
    // queued here (offline, or restored from an iPhone backup) then deletes the other phone's rows,
    // and that phone's next pull removes them there too.
    it("row 40 a habits change queued here keeps a check-off another phone added", async () => {
        mockCloud.tables.habit_selections = [{ user_id: USER.id, date: '2026-11-01', habit_id: 'workout', updated_at_ms: 1 }];
        await engine.runSyncCycle(SESSION);
        await habits.toggleHabitForDate('2026-11-02', 'meditate');
        await flush();
        bridge.resetSyncBridgeForTests();
        mockCloud.tables.habit_selections.push({ user_id: USER.id, date: '2026-11-03', habit_id: 'read_book', updated_at_ms: 2 });
        await engine.runSyncCycle(SESSION);
        const cloud = mockCloud.tables.habit_selections.map((r) => `${r.date} ${r.habit_id}`).sort();
        expect(cloud).toEqual(['2026-11-01 workout', '2026-11-02 meditate', '2026-11-03 read_book']);
    });

    it("row 40 a goals change queued here keeps a goal another phone added, with its progress", async () => {
        const goals = require('../../data/storage/goalsStorage');
        const cloudGoal = (id, title) => ({ user_id: USER.id, id, payload_json: { id, type: 'habit', title, createdAt: 1, updatedAt: 1 }, updated_at_ms: 1, deleted_at: null });
        mockCloud.tables.goals = [cloudGoal('g1', 'Run')];
        await engine.runSyncCycle(SESSION);
        await goals.upsertGoal({ id: 'g1', type: 'habit', title: 'Run farther' });
        await flush();
        bridge.resetSyncBridgeForTests();
        mockCloud.tables.goals.push(cloudGoal('g2', 'Read'));
        mockCloud.tables.goal_progress = ['2026-11-01', '2026-11-02'].map((date) => ({
            user_id: USER.id, goal_id: 'g2', date, value: 1, note: '', created_at_ms: 2, updated_at_ms: 2,
        }));
        await engine.runSyncCycle(SESSION);
        expect(mockCloud.tables.goals.map((g) => g.id).sort()).toEqual(['g1', 'g2']);
        expect(mockCloud.tables.goal_progress).toHaveLength(2);
    });

    // As a phone sends a goal it changed: the fields carry their own time (row 72).
    const cloudGoal = (id, title, updatedAt = 1) => ({
        user_id: USER.id, id, payload_json: { id, type: 'habit', title, createdAt: 1, updatedAt, fieldsAt: updatedAt }, fields_at_ms: updatedAt, updated_at_ms: updatedAt, deleted_at: null,
    });
    const cloudProgress = (goalId, date) => ({ user_id: USER.id, goal_id: goalId, date, value: 1, note: '', created_at_ms: 1, updated_at_ms: 1 });

    it('row 40 a goal deleted here leaves the cloud with its progress', async () => {
        const goals = require('../../data/storage/goalsStorage');
        mockCloud.tables.goals = [cloudGoal('g1', 'Run')];
        mockCloud.tables.goal_progress = [cloudProgress('g1', '2026-11-01')];
        await engine.runSyncCycle(SESSION);
        await saveThenSync(() => goals.deleteGoal('g1'));
        // Row 45: the goal stays as a tombstone, so no phone shows it, and its progress waits with it.
        expect(mockCloud.tables.goals.filter((g) => !g.deleted_at)).toEqual([]);
        await engine.runSyncCycle(SESSION);
        expect(await goals.getGoalById('g1')).toBeNull();
    });

    it('row 40 a goal deleted here stays when another phone changed it after the deletion', async () => {
        const goals = require('../../data/storage/goalsStorage');
        mockCloud.tables.goals = [cloudGoal('g1', 'Run')];
        await engine.runSyncCycle(SESSION);
        await goals.deleteGoal('g1');
        await flush();
        bridge.resetSyncBridgeForTests();
        // Another phone renames it later. It writes through the cloud, so the row carries that write's
        // transaction and a pull from a cursor reads it (gate 8).
        await mockCloud.client.from('goals').upsert(cloudGoal('g1', 'Run farther', Date.now() + 60000), { onConflict: 'user_id,id' });
        await engine.runSyncCycle(SESSION);
        expect(mockCloud.tables.goals.map((g) => g.id)).toEqual(['g1']);
        await engine.runSyncCycle(SESSION);
        expect((await goals.getGoalById('g1'))?.title).toBe('Run farther');
    });

    it('row 65 a goal edit that leaves out a logged day keeps it, here and in the cloud', async () => {
        const goals = require('../../data/storage/goalsStorage');
        mockCloud.tables.goals = [cloudGoal('g1', 'Run')];
        mockCloud.tables.goal_progress = [cloudProgress('g1', '2026-11-01'), cloudProgress('g1', '2026-11-02')];
        await engine.runSyncCycle(SESSION);
        const goal = await goals.getGoalById('g1');
        await saveThenSync(() => goals.upsertGoal({ ...goal, title: 'Run farther', history: goal.history.filter((h) => h.date === '2026-11-02') }));
        expect(mockCloud.tables.goals.find((g) => g.id === 'g1').payload_json.title).toBe('Run farther');
        expect((await goals.getGoalById('g1')).history.map((h) => h.date).sort()).toEqual(['2026-11-01', '2026-11-02']);
        expect(mockCloud.tables.goal_progress.filter((p) => !p.deleted_at).map((p) => p.date).sort()).toEqual(['2026-11-01', '2026-11-02']);
    });

    it('row 40 a check-off cleared and checked again before syncing stays in the cloud', async () => {
        mockCloud.tables.habit_selections = [{ user_id: USER.id, date: '2026-11-01', habit_id: 'workout', updated_at_ms: 1 }];
        await engine.runSyncCycle(SESSION);
        await habits.toggleHabitForDate('2026-11-01', 'workout');
        await saveThenSync(() => habits.toggleHabitForDate('2026-11-01', 'workout'));
        expect(mockCloud.tables.habit_selections.map((r) => `${r.date} ${r.habit_id}`)).toEqual(['2026-11-01 workout']);
    });

    // Gate 1 in docs/engineering/SHIP_BAR.md: a 10-year user restores in full on a new phone.
    it('gate 1 a ten-year history restores in full on a new phone', async () => {
        const goals = require('../../data/storage/goalsStorage');
        const tasks = require('../../data/storage/tasksStorage');
        const days = dayKeys(3650);
        const habitIds = ['workout', 'read_book', 'meditate'];
        mockCloud.tables.mood_entries = days.map((date, i) => ({
            user_id: USER.id, date, mood: 'B', note: '', created_at_ms: i + 1, updated_at_ms: i + 1, deleted_at: null,
        }));
        mockCloud.tables.habit_selections = days.flatMap((date) => habitIds.map((habit_id) => ({ user_id: USER.id, date, habit_id, updated_at_ms: 1 })));
        mockCloud.tables.goals = [{ user_id: USER.id, id: 'g1', payload_json: { id: 'g1', type: 'habit', title: 'Run', createdAt: 1, updatedAt: 1 }, updated_at_ms: 1, deleted_at: null }];
        mockCloud.tables.goal_progress = days.map((date, i) => ({
            user_id: USER.id, goal_id: 'g1', date, value: 1, note: '', created_at_ms: i + 1, updated_at_ms: i + 1,
        }));
        mockCloud.tables.reminder_items = days.map((date, i) => ({
            user_id: USER.id, id: `r${i}`, date, item_json: { id: `r${i}`, title: 'Water plants', done: false, createdAt: 1, sortIndex: 0, reminderMinutes: null }, updated_at_ms: 1, deleted_at: null,
        }));
        await engine.runInitialCloudRestore(USER);
        expect(Object.keys(await mood.getAllEntries())).toHaveLength(3650);
        const restoredHabits = await habits.getHabitSelectionsRecordSnapshot();
        expect(Object.keys(restoredHabits)).toHaveLength(3650);
        expect(Object.values(restoredHabits).every((ids) => ids.length === 3)).toBe(true);
        expect((await goals.getGoalById('g1')).history).toHaveLength(3650);
        expect(await tasks.getTaskDayIndexSnapshot()).toHaveLength(3650);
    }, 60000);

    // Gate 8: a first sign-in uploads a ten-year history in a few dozen requests, not one per day.
    // Each day goes up twice: queued by the sign-in, then once more by the row 34 requeue on the next
    // sync. A pass sends 500 days to a request, rows with the note columns (empty notes) apart from
    // rows without them (note text stays on the phone while note sync is off).
    it('gate 8 a first sign-in uploads a ten-year history in a few dozen requests', async () => {
        const days = dayKeys(3650);
        await mood.setAllEntries(Object.fromEntries(days.map((date, i) => [date, { date, mood: 'B', note: i % 3 ? '' : 'words', createdAt: i + 1, updatedAt: i + 1 }])));
        let requests = 0;
        mockCloud.setRequestGate(({ op, table }) => {
            if (op === 'upsert' && table === 'mood_entries')
                requests += 1;
        });
        await require('../auth/freshSignInFlow').runFreshSignInFlow(SESSION);
        bridge.resetSyncBridgeForTests();
        await engine.runSyncCycle(SESSION);
        const passes = 2;
        const kindsOfRow = 2;
        expect(requests).toBeLessThanOrEqual(passes * kindsOfRow * Math.ceil(days.length / 500));
        expect(mockCloud.tables.mood_entries.filter((row) => row.mood === 'B' && !row.deleted_at)).toHaveLength(days.length);
        expect(mockCloud.tables.mood_entries.every((row) => row.note === '')).toBe(true);
        expect(await outbox.peekOutbox()).toEqual([]);
    }, 60000);

    // Row 41: a first sign-in pulls before it uploads, and pull replaces habits, goals, the tracked
    // habits, reminders and the reminders record with the account's copy. A device that was never
    // signed in has queued nothing to protect them, so what it made before signing in is overwritten.
    describe('row 41: first sign-in', () => {
        const runFreshSignIn = () => require('../auth/freshSignInFlow').runFreshSignInFlow(SESSION);
        const reminder = (id, title) => ({ id, title, done: false, createdAt: 1, sortIndex: 0, reminderMinutes: null });
        const task = (id, title) => require('../../lib/todos/taskModel').createDayTask({ id, title, date: '2026-11-05', sortIndex: 0, now: 1 });
        const local = () => ({
            goals: require('../../data/storage/goalsStorage'),
            tasks: require('../../data/storage/tasksStorage'),
            tracked: require('../../data/storage/habitTrackingStorage'),
        });

        /** Written the way a device that was never signed in writes: nothing queued for upload. */
        async function makeLocalHistory() {
            const { goals, tasks, tracked } = local();
            await mood.setAllEntries({ '2026-11-05': { date: '2026-11-05', mood: 'B', note: '', createdAt: 1, updatedAt: 1 } });
            await habits.setAllHabitSelectionsRecord({ '2026-11-05': ['workout'] });
            await tracked.mergeTrackedHabitsForSync(() => ({ ids: ['workout'], syncTimes: {} }));
            await goals.mergeGoalsForSync(() => [{ id: 'g1', type: 'habit', title: 'Run', createdAt: 1, updatedAt: 1, history: [{ date: '2026-11-05', value: 1, note: '', createdAt: 1 }] }]);
            await tasks.replaceTaskDayShardForSync('2026-11-05', [reminder('t-local', 'Call mom')]);
            const record = await tasks.getTasksRecordSnapshot();
            await tasks.replaceTasksRecordForSync({ ...record, tasksById: { 'task-local': task('task-local', 'Water plants') } });
        }

        it('keeps what was made before signing in to an empty account', async () => {
            const { goals } = local();
            await makeLocalHistory();
            await runFreshSignIn();
            expect(Object.keys(await habits.getHabitSelectionsRecordSnapshot())).toEqual(['2026-11-05']);
            expect((await goals.getGoals()).map((g) => g.id)).toEqual(['g1']);
            expect(mockCloud.tables.habit_selections?.map((r) => r.date)).toEqual(['2026-11-05']);
            expect(mockCloud.tables.goals?.map((g) => g.id)).toEqual(['g1']);
        });

        // Row 76: each habit keeps the time of its last switch, but the tracked list is a preference, so
        // at sign-in the account's wins over switches the device made before (§8).
        it("takes the account's tracked list over a habit the device switched before signing in", async () => {
            const { tracked } = local();
            await tracked.mergeTrackedHabitsForSync(({ ids }) => ({ ids: ids.filter((id) => id !== 'workout'), syncTimes: { workout: Date.now() } }));
            mockCloud.tables.tracked_habits = [{ user_id: USER.id, habit_ids: ['workout', 'meditate'], habit_times: {}, updated_at_ms: 1 }];
            await runFreshSignIn();
            expect((await tracked.getTrackedHabitIds()).sort()).toEqual(['meditate', 'workout']);
            expect([...mockCloud.tables.tracked_habits[0].habit_ids].sort()).toEqual(['meditate', 'workout']);
            expect(await outbox.peekOutbox()).toEqual([]);
        });

        // Row 76: a habit checked off here is switched on at sign-in, so it stays tracked over the
        // account's older switch, in the cloud too, even when the other phone's upload of that switch is
        // retried after the sign-in.
        it("keeps a habit checked off before signing in tracked over the account's older switch", async () => {
            const { tracked } = local();
            await habits.setAllHabitSelectionsRecord({ '2026-11-05': ['workout'] });
            const olderSwitch = { user_id: USER.id, habit_ids: ['meditate'], habit_times: { workout: 5 }, updated_at_ms: 5 };
            mockCloud.tables.tracked_habits = [{ ...olderSwitch }];
            await runFreshSignIn();
            expect((await tracked.getTrackedHabitIds()).sort()).toEqual(['meditate', 'workout']);
            expect([...mockCloud.tables.tracked_habits[0].habit_ids].sort()).toEqual(['meditate', 'workout']);
            await mockCloud.client.from('tracked_habits').upsert({ ...olderSwitch, updated_at_ms: 6 }, { onConflict: 'user_id' });
            await engine.runSyncCycle(SESSION);
            expect((await tracked.getTrackedHabitIds()).sort()).toEqual(['meditate', 'workout']);
            expect([...mockCloud.tables.tracked_habits[0].habit_ids].sort()).toEqual(['meditate', 'workout']);
        });

        it("merges what was made before signing in with the account's own data", async () => {
            const { goals, tasks, tracked } = local();
            await makeLocalHistory();
            mockCloud.tables.habit_selections = [{ user_id: USER.id, date: '2026-11-01', habit_id: 'meditate', updated_at_ms: 1 }];
            mockCloud.tables.tracked_habits = [{ user_id: USER.id, habit_ids: ['meditate'], updated_at_ms: 1 }];
            mockCloud.tables.goals = [{ user_id: USER.id, id: 'g9', payload_json: { id: 'g9', type: 'habit', title: 'Read', createdAt: 1, updatedAt: 1 }, updated_at_ms: 1, deleted_at: null }];
            mockCloud.tables.reminder_items = [{ user_id: USER.id, id: 't-cloud', date: '2026-11-05', item_json: reminder('t-cloud', 'Pay rent'), updated_at_ms: 1, deleted_at: null }];
            mockCloud.tables.tasks_records = [{ user_id: USER.id, payload_json: { version: 1, tasksById: { 'task-cloud': task('task-cloud', 'Book dentist') }, listsById: {}, tagsById: {}, historyByTaskId: {} }, updated_at_ms: 1 }];
            await runFreshSignIn();
            expect(Object.keys(await habits.getHabitSelectionsRecordSnapshot()).sort()).toEqual(['2026-11-01', '2026-11-05']);
            expect((await tracked.getTrackedHabitIds()).sort()).toEqual(['meditate', 'workout']);
            expect((await goals.getGoals()).map((g) => g.id).sort()).toEqual(['g1', 'g9']);
            expect((await tasks.getTasksForDate('2026-11-05')).map((r) => r.id).sort()).toEqual(['t-cloud', 't-local']);
            expect(Object.keys((await tasks.getTasksRecordSnapshot()).tasksById).sort()).toEqual(['task-cloud', 'task-local']);
            expect(mockCloud.tables.habit_selections.map((r) => r.date).sort()).toEqual(['2026-11-01', '2026-11-05']);
            expect(mockCloud.tables.goals.map((g) => g.id).sort()).toEqual(['g1', 'g9']);
            expect(mockCloud.tables.reminder_items.filter((r) => !r.deleted_at).map((r) => r.id).sort()).toEqual(['t-cloud', 't-local']);
        });
    });

    // D1 option B: notes stay on the device unless "Sync journal notes" is on.
    describe('D1: Sync journal notes', () => {
        const queueNote = () => outbox.enqueueSyncOperation({
            kind: 'mood_upsert',
            entry: { date: '2026-11-26', mood: 'A', note: 'my words', createdAt: 1, updatedAt: 1 },
        });

        it('is off by default, and then a note never leaves the device', async () => {
            expect((await require('../../data/storage/settingsStorage').getSettings()).syncJournalNotes).toBe(false);
            await queueNote();
            await require('./cloudPush').pushOutboxToCloud(USER);
            expect(cloudMood('2026-11-26').mood).toBe('A');
            expect(cloudMood('2026-11-26').note).toBe('');
        });

        it('when on, uploads the note as typed', async () => {
            await require('../../data/sync/journalNoteSync').setSyncJournalNotes(true);
            await outbox.clearOutbox();
            await queueNote();
            await require('./cloudPush').pushOutboxToCloud(USER);
            expect(cloudMood('2026-11-26').note).toBe('my words');
        });

        // Decision 20: the note keeps its own time, so a newer grade with no newer note keeps the device's note.
        it('a pull keeps the note on the device when the newer cloud row carries no newer note', async () => {
            await mood.upsertEntry({ date: '2026-11-16', mood: 'B', note: 'only here' });
            await flush();
            await outbox.clearOutbox();
            const later = (await mood.getEntry('2026-11-16')).updatedAt + 60000;
            mockCloud.tables.mood_entries = [
                { user_id: USER.id, date: '2026-11-16', mood: 'A', note: '', created_at_ms: 1, updated_at_ms: later, deleted_at: null },
            ];
            await engine.runSyncCycle(SESSION);
            const local = await mood.getEntry('2026-11-16');
            expect(local.mood).toBe('A');
            expect(local.note).toBe('only here');
        });

        it('turning it on uploads existing notes, and turning it off removes them from the cloud', async () => {
            await mood.upsertEntry({ date: '2026-11-15', mood: 'B', note: 'older note' });
            await flush();
            await engine.runSyncCycle(SESSION);
            expect(cloudMood('2026-11-15').note).toBe('');
            const notes = require('../../data/sync/journalNoteSync');
            await notes.setSyncJournalNotes(true);
            await flush();
            bridge.resetSyncBridgeForTests();
            await engine.runSyncCycle(SESSION);
            expect(cloudMood('2026-11-15').note).toBe('older note');
            await notes.setSyncJournalNotes(false);
            await flush();
            bridge.resetSyncBridgeForTests();
            await engine.runSyncCycle(SESSION);
            expect(cloudMood('2026-11-15').note).toBe('');
            expect((await mood.getEntry('2026-11-15')).note).toBe('older note');
        });
    });
});

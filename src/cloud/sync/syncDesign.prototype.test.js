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

/**
 * Minimal PostgREST-shaped fake: select/eq/in/maybeSingle, upsert(onConflict), delete/eq/in, insert.
 * Like a Supabase project on default settings, a select returns at most 1,000 rows (audit row 37).
 */
const SUPABASE_DEFAULT_MAX_ROWS = 1000;
const mockCloud = (() => {
    const tables = {};
    const failWriteOnce = new Set();
    const limits = { maxRows: SUPABASE_DEFAULT_MAX_ROWS };
    const rows = (t) => (tables[t] ??= []);
    const matches = (filters) => (r) => filters.every(([k, v]) => (Array.isArray(v) ? v.includes(r[k]) : r[k] === v));
    function query(table) {
        const filters = [];
        const run = () => rows(table).filter(matches(filters));
        const q = {
            select: () => q,
            eq: (k, v) => (filters.push([k, v]), q),
            in: (k, v) => (filters.push([k, [...v]]), q),
            maybeSingle: async () => ({ data: run()[0] ?? null, error: null }),
            then: (ok, bad) => Promise.resolve({ data: run().slice(0, limits.maxRows), error: null }).then(ok, bad),
        };
        return q;
    }
    function del(table) {
        const filters = [];
        const q = {
            eq: (k, v) => (filters.push([k, v]), q),
            in: (k, v) => (filters.push([k, [...v]]), q),
            then: (ok, bad) => {
                const hit = matches(filters);
                tables[table] = rows(table).filter((r) => !hit(r));
                return Promise.resolve({ error: null }).then(ok, bad);
            },
        };
        return q;
    }
    const failed = (table) => failWriteOnce.delete(table) && { error: new Error(`write to ${table} failed`) };
    const client = {
        from: (table) => ({
            select: () => query(table).select(),
            upsert: async (input, { onConflict }) => {
                const f = failed(table);
                if (f)
                    return f;
                const keys = onConflict.split(',');
                for (const row of Array.isArray(input) ? input : [input]) {
                    const list = rows(table);
                    const i = list.findIndex((r) => keys.every((k) => r[k] === row[k]));
                    if (i >= 0)
                        list[i] = { ...row };
                    else
                        list.push({ ...row });
                }
                return { error: null };
            },
            delete: () => del(table),
            insert: async (newRows) => {
                const f = failed(table);
                if (f)
                    return f;
                rows(table).push(...newRows.map((r) => ({ ...r })));
                return { error: null };
            },
        }),
    };
    return {
        client,
        tables,
        failWriteOnce,
        limits,
        reset() {
            for (const k of Object.keys(tables)) delete tables[k];
            failWriteOnce.clear();
            limits.maxRows = SUPABASE_DEFAULT_MAX_ROWS;
        },
    };
})();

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

    it('row 11 a goals push removes only the goals and progress deleted on the device', async () => {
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
        });
        await require('./cloudPush').pushOutboxToCloud(USER);
        expect(mockCloud.tables.goals.map((g) => [g.id, g.payload_json.title])).toEqual([['keep', 'Run far']]);
        expect(mockCloud.tables.goal_progress.map((p) => [p.goal_id, p.date, p.value])).toEqual([['keep', '2026-11-02', 3]]);
        expect(await outbox.peekOutbox()).toHaveLength(0);
    });

    it('row 11 a failed habits write leaves the cloud habits in place, and a push sends only the difference', async () => {
        mockCloud.tables.habit_selections = [
            { user_id: USER.id, date: '2026-11-01', habit_id: 'workout', updated_at_ms: 1 },
            { user_id: USER.id, date: '2026-11-02', habit_id: 'workout', updated_at_ms: 1 },
        ];
        const snapshot = { kind: 'habits_snapshot', selections: { '2026-11-02': ['workout'], '2026-11-03': ['workout'] } };
        mockCloud.failWriteOnce.add('habit_selections');
        await outbox.enqueueSyncOperation(snapshot);
        await require('./cloudPush').pushOutboxToCloud(USER);
        expect(mockCloud.tables.habit_selections).toHaveLength(2);
        expect(await outbox.peekOutbox()).toHaveLength(1);
        await require('./cloudPush').pushOutboxToCloud(USER);
        expect(mockCloud.tables.habit_selections.map((r) => r.date).sort()).toEqual(['2026-11-02', '2026-11-03']);
    });

    // Row 8: a habit toggled while a pull was in flight was not queued, and the pull then replaced
    // local habits with the cloud copy.
    it('row 8 a habit toggled during a pull survives the pull', async () => {
        let release;
        const gate = new Promise((r) => (release = r));
        const realFrom = mockCloud.client.from;
        mockCloud.client.from = (table) => {
            const api = realFrom(table);
            if (table !== 'habit_selections') return api;
            return { ...api, select: () => ({ eq: async (k, v) => (await gate, realFrom(table).select().eq(k, v)) }) };
        };
        try {
            const sync = engine.runSyncCycle(SESSION);
            await flush();
            await habits.toggleHabitForDate('2026-11-24', 'workout');
            await flush();
            release();
            await sync;
            expect(await habits.getHabitSelectionsForDate('2026-11-24')).toContain('workout');
        } finally {
            mockCloud.client.from = realFrom;
        }
    });

    it('row 8 a habit toggled during a pull also reaches the cloud', async () => {
        let release;
        const gate = new Promise((r) => (release = r));
        const realFrom = mockCloud.client.from;
        let gated = false;
        mockCloud.client.from = (table) => {
            const api = realFrom(table);
            if (table !== 'habit_selections' || gated) return api;
            gated = true;
            return { ...api, select: () => ({ eq: async (k, v) => (await gate, realFrom(table).select().eq(k, v)) }) };
        };
        try {
            const sync = engine.runSyncCycle(SESSION);
            await flush();
            await habits.toggleHabitForDate('2026-11-24', 'workout');
            await flush();
            release();
            await sync;
            await engine.runSyncCycle(SESSION);
            expect(mockCloud.tables.habit_selections?.map((r) => r.date)).toContain('2026-11-24');
        } finally {
            mockCloud.client.from = realFrom;
        }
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

    // Row 37: pull selects whole tables with no paging, and the project returns at most 1,000 rows
    // a select, so a new phone restores only part of a long history. 2,524 daily entries is the
    // synthetic dataset behind the audit's release measurements.
    it.failing('row 37 a new phone restores every entry of a long history', async () => {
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

        it('when off, a pull keeps the note on the device even when the cloud row is newer', async () => {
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

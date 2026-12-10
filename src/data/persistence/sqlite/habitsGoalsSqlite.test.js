/**
 * @fileoverview SQLite habit selections + goals import tests.
 */
function getAsyncStorage() {
    const mod = require('@react-native-async-storage/async-storage');
    return mod?.default ?? mod;
}
function resetSqliteTestHarness() {
    const { __resetExpoSqliteMockForTests } = require('./__mocks__/expoSqliteMock');
    __resetExpoSqliteMockForTests();
    const { __setKairoSqliteDatabaseForTests, resetKairoSqliteBootstrapForTests } = require('./database');
    const { getSharedInMemoryKairoDatabase, resetSharedInMemoryKairoDatabase } = require('./testInMemoryDatabase');
    const { resetKairoSqliteWriteLockForTests } = require('./sqliteWriteLock');
    resetSharedInMemoryKairoDatabase();
    __setKairoSqliteDatabaseForTests(getSharedInMemoryKairoDatabase());
    resetKairoSqliteBootstrapForTests();
    resetKairoSqliteWriteLockForTests();
    const { resetMoodEntriesBackendCacheForTests } = require('./storageBackend');
    const { resetHabitSelectionsBackendCacheForTests } = require('./habitsStorageBackend');
    const { resetGoalsBackendCacheForTests } = require('./goalsStorageBackend');
    resetMoodEntriesBackendCacheForTests();
    resetHabitSelectionsBackendCacheForTests();
    resetGoalsBackendCacheForTests();
    const { resetPersistenceBootstrapForTests } = require('../bootstrap');
    resetPersistenceBootstrapForTests();
}
describe('sqlite habits and goals persistence', () => {
    beforeEach(async () => {
        jest.resetModules();
        await getAsyncStorage().clear();
        resetSqliteTestHarness();
    });
    // The fake kept one goal_progress row whatever its day, since it keyed that table by a column it doesn't
    // have. A relaunch in the two-phone properties found it (2026-12-10). It now keys each table as its
    // CREATE TABLE does, and goal_progress by goal and day.
    it("keeps every day a goal logged, as the schema's (goal_id, date) key does", async () => {
        const { ensureKairoSqliteReady } = require('./database');
        const { persistGoalsRecordToSqlite, loadGoalsRecordFromSqlite } = require('./goalsStore');
        const db = await ensureKairoSqliteReady();
        const history = ['2026-03-01', '2026-03-02', '2026-03-03'].map((date, i) => ({ id: `run:${date}`, date, value: i + 1, note: '', createdAt: 100 + i }));
        const goal = { id: 'run', title: 'Run', updatedAt: 1, history };
        await persistGoalsRecordToSqlite(db, { version: 2, goalsById: { run: goal } });
        await persistGoalsRecordToSqlite(db, { version: 2, goalsById: { run: { ...goal, updatedAt: 2, history: [...history.slice(0, 2), { ...history[2], value: 9 }] } } });
        const loaded = await loadGoalsRecordFromSqlite(db);
        expect(loaded.goalsById.run.history.map((h) => [h.date, h.value])).toEqual([['2026-03-01', 1], ['2026-03-02', 2], ['2026-03-03', 9]]);
    });
    it('refuses an INSERT OR REPLACE into a table no CREATE TABLE keyed', async () => {
        const { createInMemoryKairoDatabase } = require('./testInMemoryDatabase');
        const db = createInMemoryKairoDatabase();
        await expect(db.runAsync('INSERT OR REPLACE INTO nowhere (a) VALUES (?)', 1)).rejects.toThrow('no CREATE TABLE gave a primary key');
    });
    it('imports legacy habit selections into habit_selections on bootstrap', async () => {
        await getAsyncStorage().setItem('kairo.habitSelections', JSON.stringify({ v: 3, selections: { '2026-05-01': ['workout'] }, toggleTotals: {} }));
        const { ensureLocalPersistenceReady } = require('../bootstrap');
        await ensureLocalPersistenceReady();
        const { ensureKairoSqliteReady } = require('./database');
        const { countHabitSelectionRows, loadHabitSelectionsFromSqlite } = require('./habitSelectionsStore');
        const db = await ensureKairoSqliteReady();
        expect(await countHabitSelectionRows(db)).toBe(1);
        expect(await loadHabitSelectionsFromSqlite(db)).toEqual({ '2026-05-01': ['workout'] });
        expect(await getAsyncStorage().getItem('kairo.habitSelections.backend')).toBe('sqlite');
    });
    it('imports legacy goals into goals tables on bootstrap', async () => {
        const goalsRecord = {
            version: 2,
            goalsById: {
                g1: {
                    id: 'g1',
                    title: 'Run',
                    type: 'habit',
                    habitId: 'workout',
                    progress: { currentValue: 1, targetValue: 7 },
                    history: [{ id: 'h1', date: '2026-05-01', value: 1, note: '', createdAt: 1 }],
                    createdAt: 1,
                    updatedAt: 1,
                    status: 'active',
                },
            },
        };
        await getAsyncStorage().setItem('kairo.goals', JSON.stringify(goalsRecord));
        const { ensureLocalPersistenceReady } = require('../bootstrap');
        await ensureLocalPersistenceReady();
        const { ensureKairoSqliteReady } = require('./database');
        const { countGoalsSqlite, loadGoalsRecordFromSqlite } = require('./goalsStore');
        const db = await ensureKairoSqliteReady();
        expect(await countGoalsSqlite(db)).toBe(1);
        const loaded = await loadGoalsRecordFromSqlite(db);
        expect(loaded.goalsById.g1?.title).toBe('Run');
        expect(loaded.goalsById.g1?.history).toHaveLength(1);
        expect(await getAsyncStorage().getItem('kairo.goals.backend')).toBe('sqlite');
    });
    it('imports v1 goals that lack timestamps with the same normalization as runtime reads', async () => {
        // Older installs stored goals without updatedAt / history createdAt. SQLite requires both
        // (NOT NULL); on a real device the raw insert failed and left persistence unwritable.
        await getAsyncStorage().setItem('kairo.goals', JSON.stringify({
            version: 1,
            goalsById: { g1: { id: 'g1', title: 'Run', type: 'habit', history: [{ date: '2026-11-01', value: 1 }] } },
        }));
        const { ensureLocalPersistenceReady } = require('../bootstrap');
        await ensureLocalPersistenceReady();
        const { ensureKairoSqliteReady } = require('./database');
        const db = await ensureKairoSqliteReady();
        const goals = await db.getAllAsync('SELECT id, updated_at_ms FROM goals');
        const progress = await db.getAllAsync('SELECT goal_id, created_at_ms FROM goal_progress');
        expect(goals).toHaveLength(1);
        expect(goals[0].updated_at_ms).toEqual(expect.any(Number));
        expect(progress).toHaveLength(1);
        expect(progress[0].created_at_ms).toEqual(expect.any(Number));
    });
    it.each(['kairo.entries', 'kairo.habitSelections', 'kairo.goals'])('quarantines an unreadable legacy %s blob before importing an empty domain', async (key) => {
        await getAsyncStorage().setItem(key, '{"truncated": ');
        const { ensureLocalPersistenceReady } = require('../bootstrap');
        await ensureLocalPersistenceReady();
        const keys = await getAsyncStorage().getAllKeys();
        const quarantined = keys.filter((k) => k.startsWith(`${key}.corrupt.`));
        expect(quarantined).toHaveLength(1);
        expect(await getAsyncStorage().getItem(quarantined[0])).toBe('{"truncated": ');
    });
});

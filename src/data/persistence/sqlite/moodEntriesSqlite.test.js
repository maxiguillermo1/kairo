/**
 * @fileoverview SQLite mood_entries store + AsyncStorage import tests.
 */
import { generateSyntheticMoodEntries } from '../../../qa/entriesScaleHarness';
const STORAGE_KEY = 'kairo.entries';
function getAsyncStorage() {
    const mod = require('@react-native-async-storage/async-storage');
    return mod?.default ?? mod;
}
function resetSqliteTestHarness() {
    const { __resetExpoSqliteMockForTests } = require('./__mocks__/expoSqliteMock');
    __resetExpoSqliteMockForTests();
    const { __setKairoSqliteDatabaseForTests, resetKairoSqliteBootstrapForTests } = require('./database');
    const { getSharedInMemoryKairoDatabase, resetSharedInMemoryKairoDatabase } = require('./testInMemoryDatabase');
    resetSharedInMemoryKairoDatabase();
    __setKairoSqliteDatabaseForTests(getSharedInMemoryKairoDatabase());
    resetKairoSqliteBootstrapForTests();
    const { resetMoodEntriesBackendCacheForTests } = require('./storageBackend');
    resetMoodEntriesBackendCacheForTests();
    const { resetPersistenceBootstrapForTests } = require('../bootstrap');
    resetPersistenceBootstrapForTests();
    const { resetEntriesStorageSessionStateForTests } = require('../../storage/moodStorage');
    resetEntriesStorageSessionStateForTests();
}
describe('sqlite mood entries persistence', () => {
    beforeEach(async () => {
        jest.resetModules();
        await getAsyncStorage().clear();
        resetSqliteTestHarness();
    });
    it('imports legacy AsyncStorage blob into mood_entries on bootstrap', async () => {
        const record = generateSyntheticMoodEntries(5);
        await getAsyncStorage().setItem(STORAGE_KEY, JSON.stringify(record));
        const { ensureLocalPersistenceReady } = require('../bootstrap');
        await ensureLocalPersistenceReady();
        const { ensureKairoSqliteReady } = require('./database');
        const { countMoodEntries, loadAllMoodEntriesFromSqlite } = require('./moodEntriesStore');
        const db = await ensureKairoSqliteReady();
        expect(await countMoodEntries(db)).toBe(5);
        expect(Object.keys(await loadAllMoodEntriesFromSqlite(db))).toHaveLength(5);
        const { getAllEntries } = require('../../storage/moodStorage');
        const loaded = await getAllEntries();
        expect(Object.keys(loaded)).toHaveLength(5);
        expect(loaded['2016-01-01']?.mood).toBe('A+');
        const backendFlag = await getAsyncStorage().getItem('kairo.entries.backend');
        expect(backendFlag).toBe('sqlite');
    });
    // Schema 5 (decision 20): a day's note keeps its own time. Rows written before it have none.
    it("keeps a note's own time, and reads a row from before schema 5 as its note written at the row's time", async () => {
        const { ensureLocalPersistenceReady } = require('../bootstrap');
        await ensureLocalPersistenceReady();
        const { ensureKairoSqliteReady } = require('./database');
        const { loadAllMoodEntriesFromSqlite, upsertMoodEntrySqlite } = require('./moodEntriesStore');
        const { readSqlUserVersion } = require('./migrations/runSqlMigrations');
        const db = await ensureKairoSqliteReady();
        expect(await readSqlUserVersion(db)).toBe(6);
        await db.runAsync('INSERT OR REPLACE INTO mood_entries (date, mood, note, created_at_ms, updated_at_ms) VALUES (?, ?, ?, ?, ?)', '2026-03-01', 'B', 'old words', 1, 400);
        await db.runAsync('INSERT OR REPLACE INTO mood_entries (date, mood, note, created_at_ms, updated_at_ms) VALUES (?, ?, ?, ?, ?)', '2026-03-02', 'B', '', 1, 400);
        await upsertMoodEntrySqlite(db, { date: '2026-03-03', mood: 'C', note: 'kept', createdAt: 1, updatedAt: 900, noteAt: 300 });
        const loaded = await loadAllMoodEntriesFromSqlite(db);
        expect(Object.fromEntries(Object.entries(loaded).map(([date, e]) => [date, e.noteAt]))).toEqual({ '2026-03-01': 400, '2026-03-02': 0, '2026-03-03': 300 });
    });
    // Schema 6 (row 71): a day's grade keeps its own time. Rows written before it have none.
    it("keeps a grade's own time, and reads a row from before schema 6 as its grade written at the row's time", async () => {
        const { ensureLocalPersistenceReady } = require('../bootstrap');
        await ensureLocalPersistenceReady();
        const { ensureKairoSqliteReady } = require('./database');
        const { loadAllMoodEntriesFromSqlite, upsertMoodEntrySqlite } = require('./moodEntriesStore');
        const db = await ensureKairoSqliteReady();
        await db.runAsync('INSERT OR REPLACE INTO mood_entries (date, mood, note, created_at_ms, updated_at_ms, note_at_ms) VALUES (?, ?, ?, ?, ?, ?)', '2026-03-01', 'B', 'words', 1, 400, 400);
        await upsertMoodEntrySqlite(db, { date: '2026-03-02', mood: 'C', note: 'later words', createdAt: 1, updatedAt: 900, noteAt: 900, moodAt: 300 });
        const loaded = await loadAllMoodEntriesFromSqlite(db);
        expect(Object.fromEntries(Object.entries(loaded).map(([date, e]) => [date, e.moodAt]))).toEqual({ '2026-03-01': 400, '2026-03-02': 300 });
    });
    it('upsert and delete single rows without rewriting full blob', async () => {
        const { ensureLocalPersistenceReady } = require('../bootstrap');
        await ensureLocalPersistenceReady();
        const { upsertEntry, getEntry, deleteEntry, getAllEntries } = require('../../storage/moodStorage');
        await upsertEntry({
            date: '2026-03-01',
            mood: 'B',
            note: 'sqlite row',
            createdAt: 1,
            updatedAt: 1,
        });
        expect((await getEntry('2026-03-01'))?.note).toBe('sqlite row');
        await deleteEntry('2026-03-01');
        expect(await getEntry('2026-03-01')).toBeNull();
        expect(Object.keys(await getAllEntries())).toHaveLength(0);
    });
    it('quarantines corrupt AsyncStorage JSON before sqlite import path', async () => {
        await getAsyncStorage().setItem(STORAGE_KEY, '{not json');
        process.env.KAIRO_ENTRIES_BACKEND = 'async';
        const { getAllEntries } = require('../../storage/moodStorage');
        const loaded = await getAllEntries();
        expect(loaded).toEqual({});
        delete process.env.KAIRO_ENTRIES_BACKEND;
    });
    it('preserves write-lock serialization under sqlite backend', async () => {
        const { ensureLocalPersistenceReady } = require('../bootstrap');
        await ensureLocalPersistenceReady();
        const { upsertEntry, getAllEntries } = require('../../storage/moodStorage');
        await Promise.all([
            upsertEntry({ date: '2026-04-01', mood: 'A', note: 'a', createdAt: 1, updatedAt: 1 }),
            upsertEntry({ date: '2026-04-02', mood: 'B', note: 'b', createdAt: 2, updatedAt: 2 }),
        ]);
        const all = await getAllEntries();
        expect(Object.keys(all)).toHaveLength(2);
    });
});

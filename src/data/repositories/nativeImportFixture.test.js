/**
 * @fileoverview The export file native Kairo's import is tested against, written by this app's own code.
 *
 * Native Kairo (`native/`, docs/DECISIONS.md § 25) reads in what Export My Data writes. Its tests read
 * `native/crates/kairo-core/tests/fixtures/react-native-export.json`. This test makes the same file
 * again with the real storage functions and a pinned clock, and fails when the two differ: a change
 * to what the export holds shows here first, not on someone's phone. After a deliberate change, write
 * the file again with `KAIRO_WRITE_NATIVE_FIXTURE=1 npm test -- src/data/repositories/nativeImportFixture.test.js`
 * and run the native tests.
 */
import fs from 'fs';
import path from 'path';
const FIXTURE = path.join(__dirname, '../../../native/crates/kairo-core/tests/fixtures/react-native-export.json');
function getAsyncStorage() {
    const mod = require('@react-native-async-storage/async-storage');
    return mod?.default ?? mod;
}
function resetHarness() {
    const { __resetExpoSqliteMockForTests } = require('../persistence/sqlite/__mocks__/expoSqliteMock');
    __resetExpoSqliteMockForTests();
    const { __setKairoSqliteDatabaseForTests, resetKairoSqliteBootstrapForTests } = require('../persistence/sqlite/database');
    const { getSharedInMemoryKairoDatabase, resetSharedInMemoryKairoDatabase } = require('../persistence/sqlite/testInMemoryDatabase');
    resetSharedInMemoryKairoDatabase();
    __setKairoSqliteDatabaseForTests(getSharedInMemoryKairoDatabase());
    resetKairoSqliteBootstrapForTests();
    require('../persistence/sqlite/storageBackend').resetMoodEntriesBackendCacheForTests();
    require('../persistence/sqlite/habitsStorageBackend').resetHabitSelectionsBackendCacheForTests();
    require('../persistence/sqlite/goalsStorageBackend').resetGoalsBackendCacheForTests();
    require('../persistence/bootstrap').resetPersistenceBootstrapForTests();
    require('../storage/moodStorage').resetEntriesStorageSessionStateForTests();
}
describe('the export file native Kairo reads in', () => {
    let now;
    beforeEach(async () => {
        jest.resetModules();
        await getAsyncStorage().clear();
        resetHarness();
        now = 1_780_000_000_000;
        jest.spyOn(Date, 'now').mockImplementation(() => now);
        let draws = 0;
        jest.spyOn(Math, 'random').mockImplementation(() => {
            draws += 1;
            return (draws * 0.137) % 1;
        });
    });
    afterEach(() => {
        jest.restoreAllMocks();
    });
    it('is what this app writes for a few days of use', async () => {
        const mood = require('../storage/moodStorage');
        const habits = require('../storage/habitSelectionsStorage');
        const tracking = require('../storage/habitTrackingStorage');
        const tasks = require('../storage/tasksStorage');
        const goals = require('../storage/goalsStorage');
        const step = () => {
            now += 60_000;
        };
        // A day graded, then its note written a minute later: the grade and the note keep their own times.
        await mood.upsertEntry(mood.createEntry('2026-05-01', 'B'));
        step();
        await mood.upsertEntry({ ...mood.createEntry('2026-05-01', 'B', 'Walked   by the river'), baseNote: '', baseMood: 'B' });
        step();
        // A day with a grade and no note, and one whose grade changed.
        await mood.upsertEntry(mood.createEntry('2026-05-02', 'A+'));
        step();
        await mood.upsertEntry(mood.createEntry('2026-05-03', 'D', 'Slow day'));
        step();
        await mood.upsertEntry({ ...mood.createEntry('2026-05-03', 'C', 'Slow day'), baseNote: 'Slow day', baseMood: 'D' });
        step();
        // Habits: two checked on one day, one checked then cleared, one hidden.
        await habits.setHabitChecked('2026-05-01', 'workout', true);
        await habits.setHabitChecked('2026-05-01', 'read_book', true);
        await habits.setHabitChecked('2026-05-02', 'meditate', true);
        step();
        await habits.setHabitChecked('2026-05-02', 'meditate', false);
        await tracking.setHabitTracked('no_junk_food', false);
        step();
        // Reminders: one done, one with a time of day, one made and deleted.
        const [bank] = await tasks.addTaskForDate('2026-05-01', 'Call the bank');
        step();
        const afterPlants = await tasks.addTaskForDate('2026-05-01', 'Water the plants');
        const plants = afterPlants.find((item) => item.title === 'Water the plants');
        step();
        await tasks.setTaskDoneForDate('2026-05-01', bank.id, true);
        await tasks.setTaskReminderForDate('2026-05-01', plants.id, 9 * 60 + 30);
        step();
        const afterGone = await tasks.addTaskForDate('2026-05-02', 'Made by mistake');
        await tasks.deleteTaskForDate('2026-05-02', afterGone[0].id);
        await tasks.addTaskForDate('2026-05-02', 'Book the dentist');
        step();
        // A goal: native Kairo has none yet, so its import counts it and leaves it in the file.
        await goals.createGoal({ title: 'Run', type: 'habit', progress: { currentValue: 0, targetValue: 10, unit: '', frequency: 'daily' }, durationDays: 30 });
        step();
        const { exportUserDataJson } = require('./userDataExportRepository');
        const written = `${JSON.stringify(JSON.parse(await exportUserDataJson()), null, 1)}\n`;
        if (process.env.KAIRO_WRITE_NATIVE_FIXTURE === '1') {
            fs.writeFileSync(FIXTURE, written);
        }
        expect(written).toBe(fs.readFileSync(FIXTURE, 'utf8'));
    });
});

/**
 * @fileoverview Full local reset tests (fresh account state).
 */
import AsyncStorage from '@react-native-async-storage/async-storage';
import { resetPersistenceBootstrapForTests } from '../persistence/bootstrap';
import { upsertEntry, createEntry, getAllEntries } from './moodStorage';
import { upsertGoal } from './goalsStorage';
import { addTaskForDate } from './tasksStorage';
import { toggleHabitForDate } from './habitSelectionsStorage';
import { clearAllUserData } from './userDataReset';
import { resetLocalUserDataCompletely } from '../sync/localUserDataReset';
import { insightsReflectionStateStorage } from './insightsReflectionStateStorage';
import { enqueueSyncOperation, peekOutbox } from '../../cloud/sync/syncOutbox';
describe('clearAllUserData', () => {
    beforeEach(async () => {
        globalThis.__KAIRO_CHAOS__ = undefined;
        resetPersistenceBootstrapForTests();
        await AsyncStorage.clear();
    });
    it('wipes mood entries, goals, tasks, and habit selections', async () => {
        await upsertEntry(createEntry('2026-05-01', 'A', 'note'));
        await upsertGoal({ title: 'Run', type: 'habit' });
        await addTaskForDate('2026-05-01', 'Stretch');
        await toggleHabitForDate('2026-05-01', 'workout');
        await clearAllUserData();
        expect(Object.keys(await getAllEntries())).toHaveLength(0);
        const goals = require('./goalsStorage');
        expect(await goals.getGoals()).toHaveLength(0);
        const tasks = require('./tasksStorage');
        expect(await tasks.getTasksForDate('2026-05-01')).toHaveLength(0);
        const habits = require('./habitSelectionsStorage');
        expect(await habits.getHabitSelectionsForDate('2026-05-01')).toEqual([]);
    });
});
describe('resetLocalUserDataCompletely', () => {
    beforeEach(async () => {
        globalThis.__KAIRO_CHAOS__ = undefined;
        resetPersistenceBootstrapForTests();
        await AsyncStorage.clear();
    });
    it('also clears insight timing and sync outbox', async () => {
        await upsertEntry(createEntry('2026-05-01', 'A', 'note'));
        await insightsReflectionStateStorage.recordTopicsSurfaced(['topic-a'], 1000);
        await enqueueSyncOperation({
            kind: 'habits_snapshot',
            selections: {},
        });
        await resetLocalUserDataCompletely();
        expect(Object.keys(await getAllEntries())).toHaveLength(0);
        const timing = await insightsReflectionStateStorage.getTimingState();
        expect(timing.topicLastSurfacedAtMs).toEqual({});
        expect(await peekOutbox()).toEqual([]);
    });
    it('removes migration backups and corrupt-value copies that can hold note text', async () => {
        // A real write runs the bootstrap, which writes genuine kairo.migrationBackup.* snapshots.
        await upsertEntry(createEntry('2026-05-01', 'A', 'private note'));
        const leaked = JSON.stringify({ '2026-04-01': { mood: 'B', note: 'private note' } });
        await AsyncStorage.multiSet([
            ['kairo.migrationBackup.1_to_2.1700000000000', leaked],
            ['kairo.entries.corrupt.1700000000000', leaked],
            ['kairo.goals.migrate_backup.1700000000000', leaked],
            ['kairo.sync.outbox.corrupt.1700000000000', leaked],
            ['kairo.settings.corrupt.1700000000000', '{"bad":'],
        ]);
        const before = await AsyncStorage.getAllKeys();
        expect(before.some((k) => k.startsWith('kairo.migrationBackup.0_to_1.'))).toBe(true);
        await resetLocalUserDataCompletely();
        const after = await AsyncStorage.getAllKeys();
        expect(after.filter((k) => /^kairo\.(migrationBackup\.|.*\.corrupt\.|.*\.migrate_backup\.)/.test(k))).toEqual([]);
        const values = await AsyncStorage.multiGet(after);
        expect(values.filter(([, v]) => typeof v === 'string' && v.includes('private note'))).toEqual([]);
    });
    it('keeps keys that are not backups', async () => {
        await AsyncStorage.setItem('kairo.settings', '{"appearance":"dark"}');
        await resetLocalUserDataCompletely();
        expect(await AsyncStorage.getItem('kairo.settings')).toBe('{"appearance":"dark"}');
    });
    // Decision 20: Sync journal notes is the account's choice, so it doesn't carry over to the next
    // account signed in on this phone. Other preferences stay.
    it('sets Sync journal notes back to off with no time, and keeps the other settings', async () => {
        const settings = require('./settingsStorage');
        await settings.setAppearancePreference('dark');
        await settings.setSyncJournalNotesSetting(true);
        await resetLocalUserDataCompletely();
        expect(await settings.getSharedSettingsWithTimes()).toMatchObject({ values: { appearance: 'dark', syncJournalNotes: false } });
        expect((await settings.getSharedSettingsWithTimes()).times).not.toHaveProperty('syncJournalNotes');
    });
});

const SETTINGS_KEY = 'kairo.settings';
describe('settingsStorage corrupt JSON handling', () => {
    beforeEach(async () => {
        globalThis.__KAIRO_CHAOS__ = undefined;
        jest.resetModules();
        const mod = require('@react-native-async-storage/async-storage');
        const AsyncStorage = mod?.default ?? mod;
        await AsyncStorage.clear();
    });
    it('corrupt settings JSON is quarantined/reset to defaults (#13, #20)', async () => {
        const { getSettings } = require('./settingsStorage');
        const mod = require('@react-native-async-storage/async-storage');
        const AsyncStorage = mod?.default ?? mod;
        await AsyncStorage.setItem(SETTINGS_KEY, '{not json');
        const res = await getSettings();
        expect(res.calendarMoodStyle).toBe('fill');
        expect(res.appearance).toBe('system');
        expect(res.moodGradeColorStyle).toBe('solid');
        const after = await AsyncStorage.getItem(SETTINGS_KEY);
        expect(after).toBe(JSON.stringify({
            appearance: 'system',
            calendarMoodStyle: 'fill',
            moodGradeColorStyle: 'solid',
            habitsEnabled: false,
            todayGoalsEnabled: false,
            todayTodoEnabled: false,
            todayExtensionsOrder: ['habits', 'goals', 'todo'],
            cloudBackupPromptDismissed: false,
            localOnlyMode: false,
            syncJournalNotes: false,
        }));
    });
    it('setSettings round-trips after simulated cold session (disk intact)', async () => {
        const settings = require('./settingsStorage');
        const { resetPersistenceBootstrapForTests } = require('../persistence/bootstrap');
        await settings.setSettings({
            appearance: 'dark',
            calendarMoodStyle: 'fill',
            moodGradeColorStyle: 'gradient',
            habitsEnabled: true,
            todayGoalsEnabled: false,
            todayTodoEnabled: true,
            todayExtensionsOrder: ['todo', 'habits', 'goals'],
        });
        const a = await settings.getSettings();
        expect(a.appearance).toBe('dark');
        expect(a.calendarMoodStyle).toBe('fill');
        expect(a.todayTodoEnabled).toBe(true);
        settings.resetSettingsStorageSessionStateForTests();
        resetPersistenceBootstrapForTests();
        const b = await settings.getSettings();
        expect(b.appearance).toBe('dark');
        expect(b.calendarMoodStyle).toBe('fill');
    });
    it('parses partial JSON with safe defaults for missing fields', async () => {
        const mod = require('@react-native-async-storage/async-storage');
        const AsyncStorage = mod?.default ?? mod;
        await AsyncStorage.setItem(SETTINGS_KEY, JSON.stringify({
            appearance: 'light',
            calendarMoodStyle: 'fill',
            // omit habitsEnabled, goals, todo, order, moodGradeColorStyle
        }));
        const settings = require('./settingsStorage');
        const { resetPersistenceBootstrapForTests } = require('../persistence/bootstrap');
        settings.resetSettingsStorageSessionStateForTests();
        resetPersistenceBootstrapForTests();
        const res = await settings.getSettings();
        expect(res.appearance).toBe('light');
        expect(res.habitsEnabled).toBe(false);
        expect(res.todayExtensionsOrder).toEqual(['habits', 'goals', 'todo']);
    });
    it('does not reset repairable partial settings that omit style fields', async () => {
        const mod = require('@react-native-async-storage/async-storage');
        const AsyncStorage = mod?.default ?? mod;
        await AsyncStorage.setItem(SETTINGS_KEY, JSON.stringify({
            appearance: 'dark',
            habitsEnabled: true,
            todayTodoEnabled: true,
        }));
        const settings = require('./settingsStorage');
        const { resetPersistenceBootstrapForTests } = require('../persistence/bootstrap');
        const first = await settings.getSettings();
        expect(first.appearance).toBe('dark');
        expect(first.habitsEnabled).toBe(true);
        expect(first.calendarMoodStyle).toBe('fill');
        settings.resetSettingsStorageSessionStateForTests();
        resetPersistenceBootstrapForTests();
        const second = await settings.getSettings();
        expect(second.appearance).toBe('dark');
        expect(second.habitsEnabled).toBe(true);
        expect(second.todayTodoEnabled).toBe(true);
    });
    it('serializes concurrent setting toggles without losing sibling changes', async () => {
        const settings = require('./settingsStorage');
        await Promise.all([
            settings.setHabitsEnabled(true),
            settings.setTodayGoalsEnabled(true),
            settings.setTodayTodoEnabled(true),
        ]);
        const res = await settings.getSettings();
        expect(res.habitsEnabled).toBe(true);
        expect(res.todayGoalsEnabled).toBe(true);
        expect(res.todayTodoEnabled).toBe(true);
        expect(new Set(res.todayExtensionsOrder)).toEqual(new Set(['habits', 'goals', 'todo']));
    });
    it('persists localOnlyMode for offline-first welcome gate', async () => {
        const settings = require('./settingsStorage');
        await settings.setLocalOnlyMode(true);
        const res = await settings.getSettings();
        expect(res.localOnlyMode).toBe(true);
        await settings.setLocalOnlyMode(false);
        const cleared = await settings.getSettings();
        expect(cleared.localOnlyMode).toBe(false);
    });
    it('peekSettingsCache returns null before load and a defensive copy after warm', async () => {
        const settings = require('./settingsStorage');
        expect(settings.peekSettingsCache()).toBeNull();
        const loaded = await settings.getSettings();
        const peeked = settings.peekSettingsCache();
        expect(peeked).not.toBeNull();
        expect(peeked.localOnlyMode).toBe(loaded.localOnlyMode);
        peeked.localOnlyMode = true;
        const again = await settings.getSettings();
        expect(again.localOnlyMode).toBe(loaded.localOnlyMode);
    });
    it('returns defensive copies so callers cannot mutate the session cache', async () => {
        const settings = require('./settingsStorage');
        await settings.setSettings({
            appearance: 'dark',
            calendarMoodStyle: 'fill',
            moodGradeColorStyle: 'gradient',
            habitsEnabled: true,
            todayGoalsEnabled: true,
            todayTodoEnabled: true,
            todayExtensionsOrder: ['todo', 'habits', 'goals'],
        });
        const first = await settings.getSettings();
        first.todayExtensionsOrder.reverse();
        first.appearance = 'light';
        const second = await settings.getSettings();
        expect(second.appearance).toBe('dark');
        expect(second.todayExtensionsOrder).toEqual(['todo', 'habits', 'goals']);
    });
});

// Row 47: the consent switches belong to each phone. They never upload, and a pull never changes them.
describe('settingsStorage device-only switches', () => {
    beforeEach(async () => {
        jest.resetModules();
        const mod = require('@react-native-async-storage/async-storage');
        await (mod?.default ?? mod).clear();
    });
    // DECISIONS.md § 19 for local-only mode and the prompt; § 20 makes Sync journal notes the account's.
    it("a pull keeps this phone's switches, and takes the shared preferences and the account's note choice", async () => {
        const settings = require('./settingsStorage');
        await settings.setSyncJournalNotesSetting(true);
        await settings.setLocalOnlyMode(true);
        // Even a merge that returns the switch cannot change it.
        const result = await settings.mergeSettingsForSync(async ({ values, times }) => ({
            values: { ...values, appearance: 'dark', syncJournalNotes: false, localOnlyMode: false },
            times: { ...times, appearance: 5, syncJournalNotes: 5 },
        }));
        const after = await settings.getSettings();
        expect({ notes: after.syncJournalNotes, localOnly: after.localOnlyMode, appearance: after.appearance })
            .toEqual({ notes: false, localOnly: true, appearance: 'dark' });
        expect({ before: result.before.syncJournalNotes, after: result.after.syncJournalNotes }).toEqual({ before: true, after: false });
    });
    it('what uploads leaves out every device-only switch, and keeps the note choice', () => {
        const { DEVICE_ONLY_SETTINGS, settingsForCloud } = require('./settingsStorage');
        const cloud = settingsForCloud({ appearance: 'dark', syncJournalNotes: true, localOnlyMode: true, cloudBackupPromptDismissed: true });
        expect(cloud).toEqual({ appearance: 'dark', syncJournalNotes: true });
        expect(DEVICE_ONLY_SETTINGS.every((key) => !(key in cloud))).toBe(true);
    });
    it('turning the note choice on or off says what it was before, and signing out forgets it', async () => {
        const settings = require('./settingsStorage');
        expect(await settings.setSyncJournalNotesSetting(true)).toEqual({ before: false, after: true });
        expect(await settings.setSyncJournalNotesSetting(true)).toEqual({ before: true, after: true });
        await settings.forgetJournalNotesChoice();
        expect((await settings.getSettings()).syncJournalNotes).toBe(false);
        expect((await settings.getSharedSettingsWithTimes()).times).not.toHaveProperty('syncJournalNotes');
    });
});

// Row 50: each shared setting keeps the time it last changed, saved with its value.
describe('settingsStorage change times', () => {
    let notifySettingChanges;
    beforeEach(async () => {
        jest.resetModules();
        const mod = require('@react-native-async-storage/async-storage');
        await (mod?.default ?? mod).clear();
        notifySettingChanges = jest.fn();
        jest.doMock('../sync/syncBridge', () => ({ notifySettingChanges }));
        jest.spyOn(Date, 'now').mockReturnValue(1000);
    });
    afterEach(() => {
        jest.dontMock('../sync/syncBridge');
        jest.restoreAllMocks();
    });
    const queued = () => notifySettingChanges.mock.calls.flatMap(([changes]) => changes);
    it("a change queues each shared setting it changed, with its time, and never a device's own switch", async () => {
        const settings = require('./settingsStorage');
        await settings.setAppearancePreference('dark');
        await settings.setSyncJournalNotesSetting(true);
        await settings.setLocalOnlyMode(true);
        await settings.setHabitsEnabled(true);
        // Each change in the same millisecond takes the next one (row 86); one change's settings share its time.
        expect(queued()).toEqual([
            { key: 'appearance', value: 'dark', at: 1000 },
            { key: 'syncJournalNotes', value: true, at: 1001 },
            { key: 'habitsEnabled', value: true, at: 1003 },
            { key: 'todayExtensionsOrder', value: ['goals', 'todo', 'habits'], at: 1003 },
        ]);
    });
    it('keeps the times through a cold start', async () => {
        const settings = require('./settingsStorage');
        await settings.setAppearancePreference('dark');
        settings.invalidateSettingsSessionCache();
        expect(await settings.getSharedSettingsWithTimes()).toMatchObject({ values: { appearance: 'dark' }, times: { appearance: 1000 } });
    });
    it("a pull's write keeps the times it merged and queues nothing", async () => {
        const settings = require('./settingsStorage');
        await settings.mergeSettingsForSync(async ({ values, times }) => ({ values: { ...values, appearance: 'light' }, times: { ...times, appearance: 7 } }));
        expect(queued()).toEqual([]);
        settings.invalidateSettingsSessionCache();
        expect(await settings.getSharedSettingsWithTimes()).toMatchObject({ values: { appearance: 'light' }, times: { appearance: 7 } });
    });
});

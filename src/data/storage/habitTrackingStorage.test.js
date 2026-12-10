const STORAGE_KEY = 'kairo.trackedHabits';
describe('habitTrackingStorage resilience', () => {
    beforeEach(async () => {
        globalThis.__KAIRO_CHAOS__ = undefined;
        jest.resetModules();
        const mod = require('@react-native-async-storage/async-storage');
        await (mod?.default ?? mod).clear();
    });
    // Row 76: the defaults carry no switch times, so the next pull restores the account's list.
    it('corrupt JSON falls back to catalog defaults (non-empty ordered list), with no switch times', async () => {
        const { getTrackedHabitIds, getTrackedHabitsForSync, resetHabitTrackingStorageSessionStateForTests } = require('./habitTrackingStorage');
        const mod = require('@react-native-async-storage/async-storage');
        const AsyncStorage = mod?.default ?? mod;
        await AsyncStorage.setItem(STORAGE_KEY, 'not-json');
        await AsyncStorage.setItem(`${STORAGE_KEY}.syncTimes`, JSON.stringify({ workout: 5 }));
        const ids = await getTrackedHabitIds();
        expect(Array.isArray(ids)).toBe(true);
        expect(ids.length).toBeGreaterThan(0);
        const keys = await AsyncStorage.getAllKeys();
        expect(keys.some((k) => k.startsWith(`${STORAGE_KEY}.corrupt.`))).toBe(true);
        expect((await getTrackedHabitsForSync()).syncTimes).toEqual({});
        resetHabitTrackingStorageSessionStateForTests();
        expect((await getTrackedHabitsForSync()).syncTimes).toEqual({});
    });
    it('setTrackedHabitIds dedupes and filters unknown ids', async () => {
        const habitTracking = require('./habitTrackingStorage');
        await habitTracking.setTrackedHabitIds(['workout', 'workout', 'not_a_real_habit']);
        const ids = await habitTracking.getTrackedHabitIds();
        expect(ids.includes('workout')).toBe(true);
        expect(ids.some((x) => String(x).includes('not_a_real'))).toBe(false);
    });
    // Row 66: a switch sends one habit's change, applied to the list as stored now. The whole list
    // from the screen could be older than another phone's change a sync brought.
    it('setHabitTracked changes one habit on the list as stored now', async () => {
        const habitTracking = require('./habitTrackingStorage');
        await habitTracking.setTrackedHabitIds(['workout']);
        await habitTracking.setHabitTracked('read_book', true);
        await habitTracking.setHabitTracked('workout', false);
        expect(await habitTracking.getTrackedHabitIds()).toEqual(['read_book']);
        await habitTracking.setHabitTracked('meditate', true);
        expect(await habitTracking.getTrackedHabitIds()).toEqual(['read_book', 'meditate']);
    });
    // Row 76: a switch to what the habit already is, from a screen a pull got ahead of, keeps the list
    // and takes the switch's time: it is the person's choice as of now.
    it('setHabitTracked to what the habit already is keeps the list and takes the time', async () => {
        const habitTracking = require('./habitTrackingStorage');
        const at = jest.spyOn(Date, 'now').mockReturnValue(8000);
        try {
            await habitTracking.setTrackedHabitIds(['workout']);
            at.mockReturnValue(9000);
            expect(await habitTracking.setHabitTracked('workout', true)).toEqual(['workout']);
            expect(await habitTracking.setHabitTracked('read_book', false)).toEqual(['workout']);
            // The second switch, in the same millisecond, takes the next one (row 86).
            expect((await habitTracking.getTrackedHabitsForSync()).syncTimes).toMatchObject({ workout: 9000, read_book: 9001 });
        }
        finally {
            at.mockRestore();
        }
    });
    // Row 76: each habit keeps the time it was last switched, which a sync compares with the other
    // phone's. It is stored, so a restart keeps it, and a list from before times were kept still loads.
    it('keeps when each habit was last switched, across a restart', async () => {
        const habitTracking = require('./habitTrackingStorage');
        const at = jest.spyOn(Date, 'now').mockReturnValue(5000);
        try {
            await habitTracking.setHabitTracked('workout', false);
            at.mockReturnValue(6000);
            await habitTracking.setHabitTracked('read_book', false);
            await habitTracking.setHabitTracked('read_book', false);
            habitTracking.resetHabitTrackingStorageSessionStateForTests();
            const { ids, syncTimes } = await habitTracking.getTrackedHabitsForSync();
            expect(ids).not.toContain('workout');
            expect(ids).not.toContain('read_book');
            // The second switch of read_book, in the same millisecond, took the next one (row 86).
            expect(syncTimes).toEqual({ workout: 5000, read_book: 6001 });
        }
        finally {
            at.mockRestore();
        }
        const mod = require('@react-native-async-storage/async-storage');
        await (mod?.default ?? mod).setItem(STORAGE_KEY, JSON.stringify(['meditate']));
        await (mod?.default ?? mod).removeItem(`${STORAGE_KEY}.syncTimes`);
        habitTracking.resetHabitTrackingStorageSessionStateForTests();
        expect(await habitTracking.getTrackedHabitsForSync()).toEqual({ ids: ['meditate'], syncTimes: {} });
    });
    it('does not let a stale cold load overwrite a newer write cache', async () => {
        const habitTracking = require('./habitTrackingStorage');
        globalThis.__KAIRO_CHAOS__ = {
            enabled: true,
            seed: 11,
            minDelayMs: 25,
            maxDelayMs: 25,
            failOps: ['getItem'],
        };
        const coldLoad = habitTracking.getTrackedHabitIds();
        await habitTracking.setTrackedHabitIds([]);
        await coldLoad;
        expect(await habitTracking.getTrackedHabitIds()).toEqual([]);
    });
});

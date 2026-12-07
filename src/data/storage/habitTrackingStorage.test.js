const STORAGE_KEY = 'kairo.trackedHabits';
describe('habitTrackingStorage resilience', () => {
    beforeEach(async () => {
        globalThis.__KAIRO_CHAOS__ = undefined;
        jest.resetModules();
        const mod = require('@react-native-async-storage/async-storage');
        await (mod?.default ?? mod).clear();
    });
    it('corrupt JSON falls back to catalog defaults (non-empty ordered list)', async () => {
        const { getTrackedHabitIds } = require('./habitTrackingStorage');
        const mod = require('@react-native-async-storage/async-storage');
        const AsyncStorage = mod?.default ?? mod;
        await AsyncStorage.setItem(STORAGE_KEY, 'not-json');
        const ids = await getTrackedHabitIds();
        expect(Array.isArray(ids)).toBe(true);
        expect(ids.length).toBeGreaterThan(0);
        const keys = await AsyncStorage.getAllKeys();
        expect(keys.some((k) => k.startsWith(`${STORAGE_KEY}.corrupt.`))).toBe(true);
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
    it('setHabitTracked writes nothing when the habit is already so', async () => {
        const habitTracking = require('./habitTrackingStorage');
        await habitTracking.setTrackedHabitIds(['workout']);
        const generation = habitTracking.getHabitTrackingCacheGeneration();
        expect(await habitTracking.setHabitTracked('workout', true)).toEqual(['workout']);
        expect(await habitTracking.setHabitTracked('read_book', false)).toEqual(['workout']);
        expect(habitTracking.getHabitTrackingCacheGeneration()).toBe(generation);
        await habitTracking.setHabitTracked('read_book', true);
        expect(habitTracking.getHabitTrackingCacheGeneration()).toBe(generation + 1);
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

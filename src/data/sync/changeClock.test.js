/**
 * Audit row 86: a change's time orders it after every change the phone has stamped or seen, whatever
 * the phone's clock reads.
 */
import AsyncStorage from '@react-native-async-storage/async-storage';
import { CHANGE_CLOCK_KEY, loadChangeClock, nextChangeTime, noteChangeTimesSeen, resetChangeClockForTests } from './changeClock';
import { ensureLocalPersistenceReady, resetPersistenceBootstrapForTests } from '../persistence/bootstrap';

const NOW = new Date(2026, 2, 4, 9, 0, 0).getTime();
/** Lets the clock's saves, which it doesn't await, land. */
const flush = () => new Promise((resolve) => setImmediate(resolve));

beforeEach(async () => {
    jest.useFakeTimers({ doNotFake: ['setImmediate', 'nextTick', 'queueMicrotask'] });
    jest.setSystemTime(NOW);
    await AsyncStorage.clear();
    resetChangeClockForTests();
});

afterEach(() => {
    jest.useRealTimers();
});

describe('changeClock', () => {
    it("takes the phone's clock when it is later than every change the phone has stamped or seen", async () => {
        await loadChangeClock();
        expect(nextChangeTime()).toBe(NOW);
        jest.setSystemTime(NOW + 5000);
        expect(nextChangeTime()).toBe(NOW + 5000);
    });

    it('gives two changes in the same millisecond different times, in the order they were made', async () => {
        await loadChangeClock();
        const first = nextChangeTime();
        const second = nextChangeTime();
        expect(second).toBe(first + 1);
    });

    it('orders a change after a time it saw, on a clock that runs behind that time', async () => {
        await loadChangeClock();
        const seen = NOW + 60 * 60 * 1000;
        noteChangeTimesSeen([NOW - 5000, seen, NOW]);
        expect(nextChangeTime()).toBe(seen + 1);
        // An older time seen later doesn't move it back.
        noteChangeTimesSeen([NOW - 1000]);
        expect(nextChangeTime()).toBe(seen + 2);
    });

    it('orders a change after the phone\'s own earlier change when its clock was set back since', async () => {
        await loadChangeClock();
        jest.setSystemTime(NOW + 24 * 60 * 60 * 1000);
        const ahead = nextChangeTime();
        jest.setSystemTime(NOW);
        expect(nextChangeTime()).toBe(ahead + 1);
    });

    it('takes a time as a number when the cloud sends it as text', async () => {
        await loadChangeClock();
        noteChangeTimesSeen([String(NOW + 9000)]);
        expect(nextChangeTime()).toBe(NOW + 9001);
    });

    it('ignores a seen value no clock gives: missing, not a whole number, not positive, or past 2200', async () => {
        await loadChangeClock();
        noteChangeTimesSeen([undefined, null, '', 'soon', NaN, Infinity, -5, 0, NOW + 0.5, Date.UTC(2200, 0, 1), Number.MAX_SAFE_INTEGER + 2]);
        expect(nextChangeTime()).toBe(NOW);
    });

    it('takes the latest real time among values it ignores', async () => {
        await loadChangeClock();
        noteChangeTimesSeen([Date.UTC(2200, 0, 1), NOW + 7000, 'soon', NOW + 3000]);
        expect(nextChangeTime()).toBe(NOW + 7001);
    });

    it('saves once for many times seen', async () => {
        await loadChangeClock();
        await flush();
        // The AsyncStorage mock's functions are jest mocks already, so their calls are counted from here.
        const before = AsyncStorage.setItem.mock.calls.length;
        noteChangeTimesSeen(Array.from({ length: 500 }, (_, i) => NOW + i));
        await flush();
        expect(AsyncStorage.setItem.mock.calls.slice(before)).toEqual([[CHANGE_CLOCK_KEY, String(NOW + 499)]]);
    });

    it('keeps its latest time across launches', async () => {
        await loadChangeClock();
        noteChangeTimesSeen([NOW + 60 * 60 * 1000]);
        await flush();
        expect(await AsyncStorage.getItem(CHANGE_CLOCK_KEY)).toBe(String(NOW + 60 * 60 * 1000));
        resetChangeClockForTests();
        await loadChangeClock();
        expect(nextChangeTime()).toBe(NOW + 60 * 60 * 1000 + 1);
    });

    it("doesn't save over a later kept time before that time has loaded, and keeps the later of the two", async () => {
        await AsyncStorage.setItem(CHANGE_CLOCK_KEY, String(NOW + 90_000));
        noteChangeTimesSeen([NOW + 30_000]);
        await flush();
        expect(await AsyncStorage.getItem(CHANGE_CLOCK_KEY)).toBe(String(NOW + 90_000));
        await loadChangeClock();
        expect(nextChangeTime()).toBe(NOW + 90_001);
        await flush();
        expect(await AsyncStorage.getItem(CHANGE_CLOCK_KEY)).toBe(String(NOW + 90_001));
    });

    it('on a fresh launch, waits for the kept time to load before it saves', async () => {
        await AsyncStorage.setItem(CHANGE_CLOCK_KEY, String(NOW + 90_000));
        // A fresh copy of the module, as after a relaunch. It shares the AsyncStorage this file loaded
        // first, as a relaunch keeps the phone's storage: jest reuses a mock the main registry has loaded.
        let launched;
        jest.isolateModules(() => {
            launched = require('./changeClock');
        });
        launched.noteChangeTimesSeen([NOW + 30_000]);
        await flush();
        expect(await AsyncStorage.getItem(CHANGE_CLOCK_KEY)).toBe(String(NOW + 90_000));
    });

    it('saves a time seen before the load once the load finds a lower kept time', async () => {
        await AsyncStorage.setItem(CHANGE_CLOCK_KEY, String(NOW + 10_000));
        noteChangeTimesSeen([NOW + 30_000]);
        await loadChangeClock();
        await flush();
        expect(await AsyncStorage.getItem(CHANGE_CLOCK_KEY)).toBe(String(NOW + 30_000));
    });

    it('loads the kept time at launch, before any storage write', async () => {
        await AsyncStorage.setItem(CHANGE_CLOCK_KEY, String(NOW + 50_000));
        resetPersistenceBootstrapForTests();
        await ensureLocalPersistenceReady();
        expect(nextChangeTime()).toBe(NOW + 50_001);
    });

    it('starts from the clock when the kept time is unreadable', async () => {
        await AsyncStorage.setItem(CHANGE_CLOCK_KEY, 'not a time');
        await loadChangeClock();
        expect(nextChangeTime()).toBe(NOW);
    });

    it('keeps working when the kept time cannot be read', async () => {
        AsyncStorage.getItem.mockRejectedValueOnce(new Error('disk'));
        const warn = jest.spyOn(console, 'warn').mockImplementation(() => { });
        try {
            await loadChangeClock();
            expect(nextChangeTime()).toBe(NOW);
        }
        finally {
            warn.mockRestore();
        }
    });
});

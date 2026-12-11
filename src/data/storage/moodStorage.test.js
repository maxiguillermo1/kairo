const STORAGE_KEY = 'kairo.entries';
describe('moodStorage reliability edge cases', () => {
    beforeEach(async () => {
        globalThis.__KAIRO_CHAOS__ = undefined;
        jest.resetModules();
        const faultMod = require('./storageFaultInjection');
        faultMod.__resetAsyncStorageFaultInjectionForTests();
        const mod = require('@react-native-async-storage/async-storage');
        const AsyncStorage = mod?.default ?? mod;
        await AsyncStorage.clear();
    });
    it('corrupt entries JSON is quarantined/reset (no crash) (#12, #20)', async () => {
        const { getAllEntries } = require('./moodStorage');
        const mod = require('@react-native-async-storage/async-storage');
        const AsyncStorage = mod?.default ?? mod;
        await AsyncStorage.setItem(STORAGE_KEY, '{not json');
        const res = await getAllEntries();
        expect(res).toEqual({});
        const after = await AsyncStorage.getItem(STORAGE_KEY);
        expect(after).toBe(JSON.stringify({}));
    });
    it('setItem failure does not commit RAM caches (persist-first) (#10)', async () => {
        const { upsertEntry, getEntry, getAllEntries } = require('./moodStorage');
        const mod = require('@react-native-async-storage/async-storage');
        const AsyncStorage = mod?.default ?? mod;
        await AsyncStorage.clear();
        globalThis.__KAIRO_CHAOS__ = {
            enabled: true,
            seed: 1,
            failNextByKey: { setItem: { [STORAGE_KEY]: 1 } },
        };
        await expect(upsertEntry({ date: '2026-02-09', mood: 'A', note: '', createdAt: 1, updatedAt: 1 })).rejects.toBeTruthy();
        // Disable fault injection and confirm the entry does not appear.
        globalThis.__KAIRO_CHAOS__ = undefined;
        const e = await getEntry('2026-02-09');
        expect(e).toBeNull();
        const all = await getAllEntries();
        expect(all).toEqual({});
    });
    it('peekEntryFromSessionCache returns undefined before warm, then entry after prime', async () => {
        const { peekEntryFromSessionCache, primeEntriesSessionCache, upsertEntry } = require('./moodStorage');
        expect(peekEntryFromSessionCache('2026-02-09')).toBeUndefined();
        await upsertEntry({ date: '2026-02-09', mood: 'B', note: 'x', createdAt: 1, updatedAt: 1 });
        await primeEntriesSessionCache();
        const row = peekEntryFromSessionCache('2026-02-09');
        expect(row?.mood).toBe('B');
        expect(row?.note).toBe('x');
        expect(peekEntryFromSessionCache('2026-02-10')).toBeNull();
    });
    it('getItem failure returns safe defaults; no crash (#9)', async () => {
        const { getAllEntries } = require('./moodStorage');
        globalThis.__KAIRO_CHAOS__ = {
            enabled: true,
            seed: 1,
            failNextByKey: { getItem: { [STORAGE_KEY]: 1 } },
        };
        const res = await getAllEntries();
        expect(res).toEqual({});
    });
    it('removeItem failure during clear does not corrupt RAM caches (#11)', async () => {
        const { upsertEntry, getAllEntries, clearAllEntries } = require('./moodStorage');
        const mod = require('@react-native-async-storage/async-storage');
        const AsyncStorage = mod?.default ?? mod;
        await AsyncStorage.clear();
        await upsertEntry({ date: '2026-02-09', mood: 'A', note: '', createdAt: 1, updatedAt: 1 });
        const before = await getAllEntries();
        expect(Object.keys(before)).toHaveLength(1);
        globalThis.__KAIRO_CHAOS__ = { enabled: true, seed: 1, failNext: { removeItem: 1 } };
        await expect(clearAllEntries()).rejects.toBeTruthy();
        globalThis.__KAIRO_CHAOS__ = undefined;
        const after = await getAllEntries();
        expect(Object.keys(after)).toHaveLength(1);
        expect(after['2026-02-09']?.mood).toBe('A');
    });
    it('concurrent writes are serialized; no lost updates (#19)', async () => {
        const { upsertEntry, getAllEntries } = require('./moodStorage');
        const mod = require('@react-native-async-storage/async-storage');
        const AsyncStorage = mod?.default ?? mod;
        await AsyncStorage.clear();
        globalThis.__KAIRO_CHAOS__ = {
            enabled: true,
            seed: 7,
            // Deterministic, small delay to maximize interleaving pressure.
            minDelayMs: 10,
            maxDelayMs: 10,
            pFail: 0,
            failOps: ['setItem'],
        };
        await Promise.all([
            upsertEntry({ date: '2026-02-09', mood: 'A', note: '', createdAt: 1, updatedAt: 1 }),
            upsertEntry({ date: '2026-02-10', mood: 'B', note: '', createdAt: 1, updatedAt: 1 }),
        ]);
        globalThis.__KAIRO_CHAOS__ = undefined;
        const all = await getAllEntries();
        expect(all['2026-02-09']?.mood).toBe('A');
        expect(all['2026-02-10']?.mood).toBe('B');
    });
    it('large entries map round-trips after session cache reset (simulated relaunch)', async () => {
        const faultMod = require('./storageFaultInjection');
        globalThis.__KAIRO_CHAOS__ = undefined;
        faultMod.__resetAsyncStorageFaultInjectionForTests();
        const { setAllEntries, getAllEntries, getEntry, getEntriesSortedDesc, resetEntriesStorageSessionStateForTests } = require('./moodStorage');
        const mod = require('@react-native-async-storage/async-storage');
        const AsyncStorage = mod?.default ?? mod;
        await AsyncStorage.clear();
        const N = 600;
        const bulk = {};
        const t0 = 1700000000000;
        let y = 2019;
        let mo = 1;
        let d = 1;
        for (let i = 0; i < N; i++) {
            const key = `${y}-${String(mo).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
            bulk[key] = { date: key, mood: 'B', note: '', createdAt: t0 + i, updatedAt: t0 + i };
            d += 1;
            if (d > 28) {
                d = 1;
                mo += 1;
                if (mo > 12) {
                    mo = 1;
                    y += 1;
                }
            }
        }
        await setAllEntries(bulk);
        resetEntriesStorageSessionStateForTests();
        const all = await getAllEntries();
        expect(Object.keys(all)).toHaveLength(N);
        const probe = await getEntry('2019-01-01');
        expect(probe?.mood).toBe('B');
        const sorted = await getEntriesSortedDesc();
        expect(sorted.length).toBe(N);
        const expectedFirst = Object.keys(bulk).sort((a, b) => b.localeCompare(a))[0];
        expect(sorted[0]?.date).toBe(expectedFirst);
    });
    it('upsert same date twice keeps one row with last write winning (no duplicates)', async () => {
        const { upsertEntry, getEntry, getAllEntries } = require('./moodStorage');
        const mod = require('@react-native-async-storage/async-storage');
        const AsyncStorage = mod?.default ?? mod;
        await AsyncStorage.clear();
        await upsertEntry({ date: '2026-05-20', mood: 'A', note: 'first', createdAt: 1, updatedAt: 1 });
        await upsertEntry({ date: '2026-05-20', mood: 'C', note: 'second', createdAt: 1, updatedAt: 2 });
        const e = await getEntry('2026-05-20');
        expect(e?.mood).toBe('C');
        expect(e?.note).toBe('second');
        const all = await getAllEntries();
        expect(Object.keys(all)).toEqual(['2026-05-20']);
    });
    it('returns defensive copies so callers cannot mutate entry caches', async () => {
        const { upsertEntry, getEntry, getAllEntries, getAllEntriesWithMonthIndex, getEntriesSortedDesc, getMoodStats } = require('./moodStorage');
        await upsertEntry({ date: '2026-05-22', mood: 'A', note: 'stable', createdAt: 1, updatedAt: 1 });
        const all = await getAllEntries();
        all['2026-05-22'].note = 'mutated';
        delete all['2026-05-22'];
        const entry = await getEntry('2026-05-22');
        expect(entry?.note).toBe('stable');
        entry.note = 'changed again';
        const sorted = await getEntriesSortedDesc();
        sorted[0].note = 'changed in list';
        const indexed = await getAllEntriesWithMonthIndex();
        indexed.byMonthKey['2026-05']['2026-05-22'].note = 'changed in month index';
        delete indexed.byMonthKey['2026-05']['2026-05-22'];
        const stats = await getMoodStats();
        stats.moodCounts.A = 999;
        expect((await getEntry('2026-05-22'))?.note).toBe('stable');
        expect((await getMoodStats()).moodCounts.A).toBe(1);
    });
    it('keeps warmed derived caches correct across upsert and delete', async () => {
        const { upsertEntry, deleteEntry, getAllEntriesWithMonthIndex, getEntriesSortedDesc, getMoodStats, warmEntriesSessionCaches, } = require('./moodStorage');
        await upsertEntry({ date: '2026-05-01', mood: 'A', note: '', createdAt: 1, updatedAt: 1 });
        await upsertEntry({ date: '2026-06-01', mood: 'B', note: '', createdAt: 1, updatedAt: 1 });
        await warmEntriesSessionCaches();
        await upsertEntry({ date: '2026-05-02', mood: 'F', note: 'new', createdAt: 1, updatedAt: 2 });
        await deleteEntry('2026-06-01');
        const indexed = await getAllEntriesWithMonthIndex();
        expect(Object.keys(indexed.byMonthKey['2026-05'] ?? {}).sort()).toEqual(['2026-05-01', '2026-05-02']);
        expect(indexed.byMonthKey['2026-06']).toBeUndefined();
        expect((await getEntriesSortedDesc()).map((e) => e.date)).toEqual(['2026-05-02', '2026-05-01']);
        const stats = await getMoodStats();
        expect(stats.totalEntries).toBe(2);
        expect(stats.moodCounts.A).toBe(1);
        expect(stats.moodCounts.F).toBe(1);
        expect(stats.moodCounts.B).toBe(0);
    });
    it('peekJournalEntriesSortedDescFromSessionCache returns undefined before warm', async () => {
        const { peekJournalEntriesSortedDescFromSessionCache, primeEntriesSessionCache } = require('./moodStorage');
        expect(peekJournalEntriesSortedDescFromSessionCache()).toBeUndefined();
        await primeEntriesSessionCache();
        expect(peekJournalEntriesSortedDescFromSessionCache()).toEqual([]);
    });
    it('keeps journal sorted snapshot references stable until entries change', async () => {
        const { upsertEntry, getJournalEntriesSortedDescSnapshot } = require('./moodStorage');
        await upsertEntry({ date: '2026-05-01', mood: 'A', note: '', createdAt: 1, updatedAt: 1 });
        await upsertEntry({ date: '2026-05-02', mood: 'B', note: '', createdAt: 1, updatedAt: 1 });
        const first = await getJournalEntriesSortedDescSnapshot();
        const second = await getJournalEntriesSortedDescSnapshot();
        expect(second).toBe(first);
        expect(second.map((e) => e.date)).toEqual(['2026-05-02', '2026-05-01']);
        await upsertEntry({ date: '2026-05-03', mood: 'C', note: '', createdAt: 1, updatedAt: 2 });
        const third = await getJournalEntriesSortedDescSnapshot();
        expect(third).not.toBe(first);
        expect(third[0]?.date).toBe('2026-05-03');
    });
    it('keeps calendar snapshot month references stable until affected months change', async () => {
        const { upsertEntry, getCalendarEntriesByMonthIndexSnapshot } = require('./moodStorage');
        await upsertEntry({ date: '2026-05-01', mood: 'A', note: '', createdAt: 1, updatedAt: 1 });
        await upsertEntry({ date: '2026-06-01', mood: 'B', note: '', createdAt: 1, updatedAt: 1 });
        const first = await getCalendarEntriesByMonthIndexSnapshot();
        const second = await getCalendarEntriesByMonthIndexSnapshot();
        expect(second).toBe(first);
        expect(second['2026-05']).toBe(first['2026-05']);
        await upsertEntry({ date: '2026-05-02', mood: 'F', note: '', createdAt: 1, updatedAt: 2 });
        const third = await getCalendarEntriesByMonthIndexSnapshot();
        expect(third).not.toBe(first);
        expect(third['2026-05']).not.toBe(first['2026-05']);
        expect(third['2026-06']).toBe(first['2026-06']);
    });
    it('rapid sequential upserts same date serialize; final mood wins', async () => {
        const { upsertEntry, getEntry } = require('./moodStorage');
        const mod = require('@react-native-async-storage/async-storage');
        const AsyncStorage = mod?.default ?? mod;
        await AsyncStorage.clear();
        await upsertEntry({ date: '2026-05-21', mood: 'A', note: '', createdAt: 1, updatedAt: 1 });
        await upsertEntry({ date: '2026-05-21', mood: 'F', note: '', createdAt: 1, updatedAt: 2 });
        const e = await getEntry('2026-05-21');
        expect(e?.mood).toBe('F');
        const raw = await AsyncStorage.getItem('kairo.entries');
        expect(Object.keys(JSON.parse(raw))).toHaveLength(1);
    });
    // Decision 20 (row 53): a day's note keeps its own time, which a save moves only when it changes
    // the note's text, so a grade saved over a note this phone never received leaves that note alone.
    it("a save moves the note's time only when it changes the note, and resolves to the saved entry", async () => {
        const { upsertEntry, getEntry } = require('./moodStorage');
        const at = (ms) => jest.spyOn(Date, 'now').mockReturnValue(ms);
        try {
            at(1000);
            expect(await upsertEntry({ date: '2026-02-01', mood: 'B', note: '' })).toMatchObject({ updatedAt: 1000, noteAt: 0 });
            at(2000);
            expect(await upsertEntry({ date: '2026-02-01', mood: 'B', note: 'slept well' })).toMatchObject({ updatedAt: 2000, noteAt: 2000 });
            at(3000);
            expect(await upsertEntry({ date: '2026-02-01', mood: 'C', note: 'slept well' })).toMatchObject({ mood: 'C', updatedAt: 3000, noteAt: 2000 });
            at(4000);
            expect(await upsertEntry({ date: '2026-02-01', mood: 'C', note: '' })).toMatchObject({ note: '', noteAt: 4000 });
            expect(await getEntry('2026-02-01')).toMatchObject({ updatedAt: 4000, noteAt: 4000 });
        }
        finally {
            jest.restoreAllMocks();
        }
    });
    // Row 54: an editor passes the text it opened with. If the person didn't change it, the note the
    // phone holds now stays, even when a sync brought a newer one while the editor was open.
    it('a save that keeps the text its editor opened with keeps the note the phone holds now', async () => {
        const { upsertEntry, mergeAllEntriesForSync } = require('./moodStorage');
        const at = (ms) => jest.spyOn(Date, 'now').mockReturnValue(ms);
        try {
            at(1000);
            await upsertEntry({ date: '2026-02-02', mood: 'B', note: 'first' });
            // A pull brings the other phone's newer note while an editor still shows "first".
            await mergeAllEntriesForSync((local) => ({ ...local, '2026-02-02': { ...local['2026-02-02'], note: 'second', noteAt: 1500, updatedAt: 1500 } }));
            at(2000);
            expect(await upsertEntry({ date: '2026-02-02', mood: 'C', note: 'first', baseNote: 'first' })).toMatchObject({ mood: 'C', note: 'second', noteAt: 1500, updatedAt: 2000 });
            at(3000);
            expect(await upsertEntry({ date: '2026-02-02', mood: 'C', note: 'third', baseNote: 'first' })).toMatchObject({ note: 'third', noteAt: 3000 });
            expect(await upsertEntry({ date: '2026-02-02', mood: 'C', note: 'third', baseNote: 'third' })).not.toHaveProperty('baseNote');
        }
        finally {
            jest.restoreAllMocks();
        }
    });
    // Row 64: Save tapped with nothing changed writes nothing, so an untouched day can't come out newer
    // than a change another phone made.
    it('a save that changes neither the grade nor the note writes nothing', async () => {
        const { upsertEntry, getEntry } = require('./moodStorage');
        const at = (ms) => jest.spyOn(Date, 'now').mockReturnValue(ms);
        try {
            at(1000);
            await upsertEntry({ date: '2026-02-03', mood: 'B', note: 'kept' });
            at(2000);
            expect(await upsertEntry({ date: '2026-02-03', mood: 'B', note: 'kept', baseMood: 'B', baseNote: 'kept' })).toMatchObject({ mood: 'B', note: 'kept', updatedAt: 1000, noteAt: 1000 });
            expect(await upsertEntry({ date: '2026-02-03', mood: 'B', note: 'kept' })).toMatchObject({ updatedAt: 1000 });
            expect(await getEntry('2026-02-03')).toMatchObject({ updatedAt: 1000, noteAt: 1000 });
        }
        finally {
            jest.restoreAllMocks();
        }
    });
    // Row 64: an editor passes the grade it opened with. If the person didn't change it, the grade the
    // phone holds now stays, even when a sync brought a newer one while the editor was open.
    it('a save that keeps the grade its editor opened with keeps the grade the phone holds now', async () => {
        const { upsertEntry, mergeAllEntriesForSync, getEntry } = require('./moodStorage');
        const at = (ms) => jest.spyOn(Date, 'now').mockReturnValue(ms);
        try {
            at(1000);
            await upsertEntry({ date: '2026-02-04', mood: 'B', note: 'first' });
            // A pull brings the other phone's newer grade while an editor still shows B.
            await mergeAllEntriesForSync((local) => ({ ...local, '2026-02-04': { ...local['2026-02-04'], mood: 'D', updatedAt: 1500 } }));
            at(2000);
            expect(await upsertEntry({ date: '2026-02-04', mood: 'B', note: 'first', baseMood: 'B', baseNote: 'first' })).toMatchObject({ mood: 'D', note: 'first', updatedAt: 1500 });
            at(3000);
            expect(await upsertEntry({ date: '2026-02-04', mood: 'B', note: 'second', baseMood: 'B', baseNote: 'first' })).toMatchObject({ mood: 'D', note: 'second', noteAt: 3000 });
            at(4000);
            expect(await upsertEntry({ date: '2026-02-04', mood: 'A', note: 'second', baseMood: 'B', baseNote: 'second' })).toMatchObject({ mood: 'A', note: 'second', updatedAt: 4000, noteAt: 3000 });
            expect(await getEntry('2026-02-04')).toMatchObject({ mood: 'A', note: 'second' });
        }
        finally {
            jest.restoreAllMocks();
        }
    });
    // Row 75: a sync removed the day while an editor still showed it. A save that changes nothing from
    // what the editor opened with writes nothing, so the day stays deleted. A save that changes only the
    // note brings the day back with the grade the phone had when the pull removed it, at that grade's
    // time (row 88), so a newer grade the other phone's delete carried still wins once it syncs.
    it('a save on a day a sync removed while its editor was open changes only what the person changed', async () => {
        const { upsertEntry, mergeAllEntriesForSync, getEntry } = require('./moodStorage');
        const at = (ms) => jest.spyOn(Date, 'now').mockReturnValue(ms);
        try {
            at(1000);
            await upsertEntry({ date: '2026-02-06', mood: 'B', note: 'first' });
            // A pull brings the other phone's delete while an editor still shows B and "first".
            await mergeAllEntriesForSync((local) => Object.fromEntries(Object.entries(local).filter(([date]) => date !== '2026-02-06')));
            at(2000);
            expect(await upsertEntry({ date: '2026-02-06', mood: 'B', note: 'first', baseMood: 'B', baseNote: 'first' })).toBeNull();
            expect(await getEntry('2026-02-06')).toBeFalsy();
            at(3000);
            expect(await upsertEntry({ date: '2026-02-06', mood: 'B', note: 'second', baseMood: 'B', baseNote: 'first' })).toMatchObject({ mood: 'B', moodAt: 1000, note: 'second', noteAt: 3000, updatedAt: 3000 });
        }
        finally {
            jest.restoreAllMocks();
        }
    });
    // Row 80: an editor opened on an empty day passes a null base grade. The grade it saves is the
    // person's choice, so it takes the save's time even when a pull brought the same grade meanwhile. A
    // caller that passes no base compares with what the phone holds.
    it('a save from an editor opened on an empty day takes the time even when the phone holds that grade', async () => {
        const { upsertEntry, mergeAllEntriesForSync } = require('./moodStorage');
        const at = (ms) => jest.spyOn(Date, 'now').mockReturnValue(ms);
        try {
            at(1000);
            await mergeAllEntriesForSync((local) => ({ ...local, '2026-02-07': { date: '2026-02-07', mood: 'C', note: '', createdAt: 500, updatedAt: 500, moodAt: 500, noteAt: 0 } }));
            at(2000);
            expect(await upsertEntry({ date: '2026-02-07', mood: 'C', note: '', baseMood: null, baseNote: '' })).toMatchObject({ mood: 'C', moodAt: 2000, updatedAt: 2000 });
            at(3000);
            expect(await upsertEntry({ date: '2026-02-07', mood: 'C', note: '' })).toMatchObject({ moodAt: 2000, updatedAt: 2000 });
        }
        finally {
            jest.restoreAllMocks();
        }
    });
    // Row 71: the grade keeps its own time, which a save moves only when it changes the grade. A save
    // that changes only the note keeps the time of the grade the phone holds, so a newer grade another
    // phone chose still wins over it. The day's time moves on any change.
    it("a save moves the grade's time only when it changes the grade", async () => {
        const { upsertEntry, getEntry } = require('./moodStorage');
        const at = (ms) => jest.spyOn(Date, 'now').mockReturnValue(ms);
        try {
            at(1000);
            expect(await upsertEntry({ date: '2026-02-05', mood: 'B', note: '' })).toMatchObject({ updatedAt: 1000, moodAt: 1000 });
            at(2000);
            expect(await upsertEntry({ date: '2026-02-05', mood: 'B', note: 'slept well', baseMood: 'B', baseNote: '' })).toMatchObject({ mood: 'B', updatedAt: 2000, noteAt: 2000, moodAt: 1000 });
            at(3000);
            expect(await upsertEntry({ date: '2026-02-05', mood: 'C', note: 'slept well', baseMood: 'B', baseNote: 'slept well' })).toMatchObject({ mood: 'C', updatedAt: 3000, noteAt: 2000, moodAt: 3000 });
            expect(await getEntry('2026-02-05')).toMatchObject({ updatedAt: 3000, noteAt: 2000, moodAt: 3000 });
        }
        finally {
            jest.restoreAllMocks();
        }
    });
    // Row 71: a delete carries the grade it removed, with that grade's own time, so a later change from
    // another phone that brings the day back brings it with its newest grade.
    it('a delete hands sync the grade it removed, with its own time', async () => {
        const bridge = require('../sync/syncBridge');
        const notified = jest.spyOn(bridge, 'notifyMoodEntryDeleted');
        const { upsertEntry, deleteEntry } = require('./moodStorage');
        const at = (ms) => jest.spyOn(Date, 'now').mockReturnValue(ms);
        try {
            at(1000);
            await upsertEntry({ date: '2026-02-06', mood: 'B', note: '' });
            at(2000);
            await upsertEntry({ date: '2026-02-06', mood: 'B', note: 'later', baseMood: 'B', baseNote: '' });
            at(3000);
            await deleteEntry('2026-02-06');
            expect(notified).toHaveBeenCalledWith('2026-02-06', { mood: 'B', createdAt: 1000, moodAt: 1000 });
        }
        finally {
            jest.restoreAllMocks();
        }
    });
    // Row 39: a pull's merge reads the entries inside the write lock. One that starts while a save
    // is writing waits, then merges what the save left, instead of writing back what it read before.
    it('a sync merge that starts while a save is writing applies on top of it', async () => {
        const { upsertEntry, getEntry, mergeAllEntriesForSync } = require('./moodStorage');
        const backend = require('./moodEntriesBackend');
        await upsertEntry({ date: '2026-11-20', mood: 'B', note: '' });
        const realWrite = backend.persistMoodEntryRow;
        let release;
        const held = new Promise((resolve) => { release = resolve; });
        jest.spyOn(backend, 'persistMoodEntryRow').mockImplementationOnce(async (...args) => {
            await held;
            return realWrite(...args);
        });
        const save = upsertEntry({ date: '2026-11-20', mood: 'A', note: '' });
        await new Promise((resolve) => setImmediate(resolve));
        const merged = mergeAllEntriesForSync((entries) => ({
            ...entries,
            '2026-11-21': { date: '2026-11-21', mood: 'C', note: '', createdAt: 5, updatedAt: 5 },
        }));
        await new Promise((resolve) => setImmediate(resolve));
        release();
        await Promise.all([save, merged]);
        expect((await getEntry('2026-11-20'))?.mood).toBe('A');
        expect((await getEntry('2026-11-21'))?.mood).toBe('C');
    });
    it('upsertEntry throws on impossible calendar day (no partial write)', async () => {
        const { upsertEntry, getAllEntries } = require('./moodStorage');
        const mod = require('@react-native-async-storage/async-storage');
        const AsyncStorage = mod?.default ?? mod;
        await AsyncStorage.clear();
        await expect(upsertEntry({ date: '2026-02-30', mood: 'A', note: '', createdAt: 1, updatedAt: 1 })).rejects.toThrow(/Invalid ISO date key/);
        const all = await getAllEntries();
        expect(Object.keys(all)).toHaveLength(0);
    });
    it('upsertEntry throws on invalid mood (no partial write)', async () => {
        const { upsertEntry, getAllEntries } = require('./moodStorage');
        const mod = require('@react-native-async-storage/async-storage');
        const AsyncStorage = mod?.default ?? mod;
        await AsyncStorage.clear();
        await expect(upsertEntry({ date: '2026-02-09', mood: 'Z', note: '', createdAt: 1, updatedAt: 1 })).rejects.toThrow(/Invalid mood grade/);
        const all = await getAllEntries();
        expect(Object.keys(all)).toHaveLength(0);
    });
});

// Row 88: the person grades a day A, then C, deletes it, and saves a note from an editor opened while it
// showed A. The day comes back with C, the grade the delete kept, as the queue and the cloud bring it back
// (row 85), not with the editor's untouched A until a sync corrects it.
describe('a day a delete removed, brought back by a save', () => {
    beforeEach(async () => {
        jest.resetModules();
        const mod = require('@react-native-async-storage/async-storage');
        await (mod?.default ?? mod).clear();
    });
    const graded = async (mood) => {
        const storage = require('./moodStorage');
        await storage.upsertEntry({ date: '2026-03-01', mood, note: '' });
        return storage.getEntry('2026-03-01');
    };

    it('takes the grade its delete kept when the save leaves the grade as its editor opened', async () => {
        const storage = require('./moodStorage');
        await graded('A');
        const c = await graded('C');
        await storage.deleteEntry('2026-03-01');
        const back = await storage.upsertEntry({ date: '2026-03-01', mood: 'A', note: 'slept well', baseMood: 'A', baseNote: '' });
        expect(back).toMatchObject({ mood: 'C', note: 'slept well', moodAt: c.moodAt });
    });

    it('takes the grade the save chose when it changes the grade', async () => {
        const storage = require('./moodStorage');
        await graded('C');
        await storage.deleteEntry('2026-03-01');
        const back = await storage.upsertEntry({ date: '2026-03-01', mood: 'B', note: '', baseMood: 'A', baseNote: '' });
        expect(back.mood).toBe('B');
    });

    it('keeps the grade on disk across a relaunch, and forgets it once the day is back', async () => {
        const storage = require('./moodStorage');
        await graded('C');
        await storage.deleteEntry('2026-03-01');
        storage.resetEntriesStorageSessionStateForTests();
        const back = await storage.upsertEntry({ date: '2026-03-01', mood: 'A', note: 'one', baseMood: 'A', baseNote: '' });
        expect(back.mood).toBe('C');
        const mod = require('@react-native-async-storage/async-storage');
        expect(JSON.parse(await (mod?.default ?? mod).getItem(storage.REMOVED_GRADES_KEY))).toEqual({});
    });

    it('keeps the grade a pull removed the day with', async () => {
        const storage = require('./moodStorage');
        const c = await graded('C');
        await storage.mergeAllEntriesForSync(() => ({}));
        const back = await storage.upsertEntry({ date: '2026-03-01', mood: 'A', note: 'two', baseMood: 'A', baseNote: '' });
        expect(back).toMatchObject({ mood: 'C', moodAt: c.moodAt });
    });

    it('clears the kept grades with the rest of the entries', async () => {
        const storage = require('./moodStorage');
        await graded('C');
        await storage.deleteEntry('2026-03-01');
        await storage.clearAllEntries();
        const back = await storage.upsertEntry({ date: '2026-03-01', mood: 'A', note: 'three', baseMood: 'A', baseNote: '' });
        expect(back.mood).toBe('A');
    });
});

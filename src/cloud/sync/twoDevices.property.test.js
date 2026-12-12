/**
 * @fileoverview Ship bar gate 1: two phones on one account. Each device loads its own copy of the
 * storage and sync modules (`jest.isolateModules`), so its AsyncStorage, SQLite database, caches,
 * outbox and sync link are its own. Both talk to one in-memory Supabase. fast-check generates the
 * command sequences and shrinks any failure to the shortest one it can find.
 *
 * Timers are fake, so the bridge's debounced sync and the engine's retries never run on their own:
 * a device syncs only when a command says so. The clock moves 1 s before every command, so no two
 * writes share a time.
 */
const fc = require('fast-check');

/** The phone whose modules are loading, so each phone's client names it in the request log. */
let mockLoadingPhone = null;
jest.mock('../supabase/client', () => {
    const phone = mockLoadingPhone;
    return { isSupabaseConfigured: () => true, getSupabaseClient: () => mockCloud.clientFor(phone) };
});
/** Phones with a saved login. A phone made with `signedIn: false` has never been linked to the account. */
const mockSignedIn = new Set();
/** While set, decides when each read of a saved session finishes (row 36's quick changes). */
let mockSessionReadGate = null;
// Reading the saved session from storage, as the bridge does when no session is cached.
jest.mock('../auth/authService', () => {
    const phone = mockLoadingPhone;
    return {
        restoreAuthSession: jest.fn(async () => {
            const saved = mockSignedIn.has(phone) ? { user: { id: 'user-1' }, access_token: 't' } : null;
            return mockSessionReadGate ? mockSessionReadGate(saved, phone) : saved;
        }),
        // Row 87: a new token from the refresh token, which the fake cloud then takes again.
        refreshAuthSession: jest.fn(async () => (await mockCloud.clientFor(phone).auth.refreshSession()).data.session),
    };
});
jest.mock('../supabase/sessionStorage', () => {
    const phone = mockLoadingPhone;
    return {
        hasPersistedAuthSession: async () => mockSignedIn.has(phone),
        readPersistedAuthUserId: async () => (mockSignedIn.has(phone) ? 'user-1' : null),
    };
});
// The real one registers through a dynamic import that would load outside the phone's own modules.
// Each phone registers its applier when it loads (createDevice).
jest.mock('../../data/sync/cloudPullApplier', () => ({
    ...jest.requireActual('../../data/sync/cloudPullApplier'),
    registerKairoCloudPullApplier: async () => undefined,
}));

const mockCloud = require('./testing/fakePostgrest').createFakePostgrest();

// Failed requests are part of the properties, and sync logs each one; the tests check outcomes instead.
beforeAll(() => {
    jest.spyOn(console, 'warn').mockImplementation(() => { });
});
afterAll(() => {
    console.warn.mockRestore();
});

const USER = { id: 'user-1' };
const SESSION = { user: USER, access_token: 't' };
const DATES = ['2026-03-01', '2026-03-02', '2026-03-03'];
// Each property runs 300 cases. CI's weekly property soak runs them ten times as long, which reaches
// interleavings a run of 300 rarely draws (rows 48 and 49 were found at run 132 of 3,000).
const RUNS = Number(process.env.KAIRO_PROPERTY_RUNS) || 300;
const RUN_TIMEOUT = 120_000 * Math.max(1, RUNS / 300);
// Each run's command list holds up to 10 commands, the most fast-check's default size generates: a
// larger maxLength generates the same lists unless the array sets `size`.
// A failing property prints `{ seed, path }`. Choose that property with -t and set both to replay its case.
const REPLAY = process.env.KAIRO_PROPERTY_SEED
    ? { seed: Number(process.env.KAIRO_PROPERTY_SEED), path: process.env.KAIRO_PROPERTY_PATH, endOnFailure: true }
    : {};
const GRADES = ['A', 'B', 'C', 'D', 'F'];
const NOTES = ['', 'slept well', 'long day'];
const START = new Date(2026, 2, 4, 9, 0, 0).getTime();

let clock = START;
function tick() {
    clock += 1000;
    jest.setSystemTime(clock);
    return clock;
}

/** The bridge's enqueue chain is promises only, so one macrotask turn lets it finish. */
const settle = () => new Promise((resolve) => setImmediate(resolve));

/**
 * One phone: its own module registry, database and storage, signed in to the shared account. `kept`
 * is the database a relaunched phone opens again.
 */
function createDevice(name, { notesOn, signedIn = true, kept = null }) {
    let device;
    mockLoadingPhone = name;
    if (signedIn)
        mockSignedIn.add(name);
    else
        mockSignedIn.delete(name);
    jest.isolateModules(() => {
        const database = require('../../data/persistence/sqlite/database');
        const { createInMemoryKairoDatabase } = require('../../data/persistence/sqlite/testInMemoryDatabase');
        const sqlite = kept ?? createInMemoryKairoDatabase();
        database.__setKairoSqliteDatabaseForTests(sqlite);
        const asyncStorage = require('@react-native-async-storage/async-storage');
        const engine = require('./syncEngine');
        const { kairoCloudPullApplier } = require('../../data/sync/cloudPullApplier');
        // 'settings': the phone's own Sync journal notes switch decides, as in the app.
        engine.registerCloudPullApplier(notesOn === 'settings' ? kairoCloudPullApplier : { ...kairoCloudPullApplier, journalNotesEnabled: async () => notesOn });
        // Loaded here, not lazily: a require after this callback would come from outside the phone.
        const authCache = require('../auth/authSessionCache');
        const syncLink = require('./syncLink');
        const { runFreshSignInFlow } = require('../auth/freshSignInFlow');
        const { clearLocalUserDataOnLogout } = require('../../data/sync/cloudLogout');
        if (signedIn)
            authCache.setCachedAuthSession(SESSION);
        device = {
            /** What the app does when this phone's person signs in for the first time (AuthContext). */
            signIn: async () => {
                mockSignedIn.add(name);
                authCache.setCachedAuthSession(SESSION);
                await syncLink.setSyncLink({ state: 'linked', userId: USER.id });
                await runFreshSignInFlow(SESSION);
            },
            /** A rejected refresh (password change, revoked session): AuthContext keeps the data and outbox, and the phone waits. */
            revoke: async () => {
                const link = await syncLink.loadSyncLink();
                const next = syncLink.linkAfterSessionLost(link, false);
                if (next === link)
                    return;
                mockSignedIn.delete(name);
                authCache.clearCachedAuthSession();
                engine.pauseSync();
                await syncLink.setSyncLink(next);
            },
            /**
             * The same person signs in on a waiting phone: AuthContext reads the link it saved, links the
             * phone again and resumes sync. It reads it from storage, as a relaunched phone holds none in memory.
             */
            signInAgain: async () => {
                if ((await syncLink.loadSyncLink()).state !== 'needs_sign_in')
                    return;
                mockSignedIn.add(name);
                authCache.setCachedAuthSession(SESSION);
                await syncLink.setSyncLink({ state: 'linked', userId: USER.id });
                await engine.runSyncCycle(SESSION);
            },
            /** The access token expired offline: the phone stays linked, and the next session read comes from storage. */
            expireToken: () => authCache.clearCachedAuthSession(),
            /** What the app does when this phone's person signs out (AuthContext.signOutUser, then wipeDevice). */
            signOut: async () => {
                await syncLink.setSyncLink({ state: 'signing_out', userId: USER.id });
                mockSignedIn.delete(name);
                authCache.clearCachedAuthSession();
                await engine.onUserSignedOut();
                await clearLocalUserDataOnLogout();
                await syncLink.setSyncLink(syncLink.NEVER_LINKED);
            },
            name,
            notesOn,
            sqlite,
            asyncStorage: asyncStorage.default ?? asyncStorage,
            mood: require('../../data/storage/moodStorage'),
            habits: require('../../data/storage/habitSelectionsStorage'),
            tracked: require('../../data/storage/habitTrackingStorage'),
            goals: require('../../data/storage/goalsStorage'),
            reminders: require('../../data/storage/tasksStorage'),
            settings: require('../../data/storage/settingsStorage'),
            journalNotes: require('../../data/sync/journalNoteSync'),
            outbox: require('./syncOutbox'),
            bridge: require('../../data/sync/syncBridge'),
            syncLink,
            engine,
        };
    });
    mockLoadingPhone = null;
    return device;
}

/**
 * The phone's app is killed and opened again. What it kept on disk stays: its AsyncStorage and its
 * database. What it held in memory goes: caches, the loaded change clock and sync link, queued-change
 * notes and open screens. Called between commands, with nothing of the phone's still running.
 */
async function relaunchDevice(old) {
    const kept = await old.asyncStorage.multiGet(await old.asyncStorage.getAllKeys());
    const next = createDevice(old.name, { notesOn: old.notesOn, signedIn: mockSignedIn.has(old.name), kept: old.sqlite });
    await next.asyncStorage.multiSet(kept.filter(([, value]) => value != null));
    next.signInAfter = old.signInAfter;
    return next;
}

function createPhones({ notesOn = true } = {}) {
    return { A: createDevice('A', { notesOn }), B: createDevice('B', { notesOn }) };
}

/**
 * A third phone that signs in once the two have settled, as a new or restored phone would, so it holds
 * what the cloud holds. The two phones can agree while the cloud keeps an older change, which only a
 * new phone shows (gate 1: a user restores completely on a new phone).
 */
async function newPhone() {
    phones.C = createDevice('C', { notesOn: true, signedIn: false });
    await phones.C.signIn();
    await settle();
    return phones.C;
}

/**
 * How far each phone's clock reads from the real time, for a phone whose time was set by hand (row 86).
 * The phone syncs on that clock too. Empty unless a test sets it.
 */
const clockOffsets = new Map();

async function sync(device) {
    tick();
    const offset = clockOffsets.get(device.name) ?? 0;
    jest.setSystemTime(clock + offset);
    try {
        await device.engine.runSyncCycle(SESSION);
        await settle();
    }
    finally {
        jest.setSystemTime(clock);
    }
}

/** Enough rounds for every write to reach the other phone if sync is correct, with the network working. */
async function syncUntilQuiet(phones) {
    mockCloud.failReadOnce.clear();
    mockCloud.failWriteOnce.clear();
    // A phone still waiting for its person to sign in again gets signed in first (row 33).
    for (const name of ['A', 'B'])
        await phones[name].signInAgain();
    for (const name of ['A', 'B', 'A', 'B'])
        await sync(phones[name]);
}

/** The note a day's editor opens with on `device`: the note the phone holds. */
/** What an editor opened on that phone shows for the day: its grade, or null, and its note. */
async function editorOpens(device, date) {
    const held = await device.mood.getEntry(date);
    return { mood: held?.mood ?? null, note: held?.note ?? '' };
}

/**
 * A save on `device`, as an editor makes it: with the text it opened with (rows 53, 54). Returns its
 * time and whether the person changed the note; only then does the note take the save's time.
 */
async function save(device, date, mood, note) {
    const opened = await editorOpens(device, date);
    const at = tick();
    const saved = await device.mood.upsertEntry({ date, mood, note, baseMood: opened.mood, baseNote: opened.note });
    await settle();
    // Rows 54 and 64: a part the person left as the editor showed it is no change. The grade the day
    // is left with is theirs if they changed it, or the one the phone held.
    const gradeChanged = mood !== opened.mood;
    // The grade's time as the phone stamped it, which a phone whose clock was set wrong puts past its clock (row 86).
    return { at: gradeChanged ? saved.moodAt : at, gradeChanged, noteChanged: note !== opened.note, mood: gradeChanged ? mood : opened.mood };
}

/**
 * The time a save gave the grade it changed, as the phone stamped it: the clock, or a millisecond past a
 * change it stamped or pulled in the same one (row 86). `at` when the save left the grade alone.
 */
function stampedGradeTime(saved, gradeChanged, at) {
    return gradeChanged ? stampedTime(saved.moodAt, at) : at;
}

/** `time`, which a change made at `at` stamped: within the command's second, since every command ticks 1 s. */
function stampedTime(time, at) {
    expect(time).toBeGreaterThanOrEqual(at);
    expect(time).toBeLessThan(at + 1000);
    return time;
}

/** Grade and note by day, as a person would see them on that phone. */
async function phoneView(device) {
    const view = {};
    for (const [date, entry] of Object.entries(await device.mood.getAllEntries()))
        view[date] = { mood: entry.mood, note: entry.note ?? '' };
    return view;
}

function cloudView() {
    const view = {};
    for (const row of mockCloud.tables.mood_entries ?? []) {
        if (row.user_id === USER.id && !row.deleted_at)
            view[row.date] = { mood: row.mood, note: row.note ?? '' };
    }
    return view;
}

const gradesOnly = (view) => Object.fromEntries(Object.entries(view).map(([date, e]) => [date, e.mood]));

function teardown(phones) {
    for (const device of Object.values(phones)) {
        device.bridge.resetSyncBridgeForTests();
        device.engine.resetSyncEngineForTests();
    }
    jest.clearAllTimers();
    mockCloud.reset();
}

let phones;

beforeEach(() => {
    jest.useFakeTimers({ doNotFake: ['setImmediate', 'nextTick', 'queueMicrotask'] });
    clock = START;
    jest.setSystemTime(clock);
    clockOffsets.clear();
    mockCloud.reset();
});

afterEach(() => {
    if (phones)
        teardown(phones);
    phones = null;
    jest.useRealTimers();
});

describe('two phones, one account', () => {
    it('each phone keeps its own storage, and a saved day reaches the other phone through the cloud', async () => {
        phones = createPhones();
        await save(phones.A, '2026-03-01', 'B', 'slept well');
        expect(await phones.B.mood.getEntry('2026-03-01')).toBeNull();
        expect(await phones.A.outbox.peekOutbox()).toHaveLength(1);
        expect(await phones.B.outbox.peekOutbox()).toHaveLength(0);

        await syncUntilQuiet(phones);
        expect(await phoneView(phones.B)).toEqual({ '2026-03-01': { mood: 'B', note: 'slept well' } });
        expect(cloudView()).toEqual(await phoneView(phones.A));
    });

    it('two phones that change the same day offline end up agreeing on the later change', async () => {
        phones = createPhones();
        await save(phones.A, '2026-03-01', 'C', 'long day');
        await save(phones.B, '2026-03-01', 'A', 'slept well');
        await sync(phones.B);
        await sync(phones.A);
        await syncUntilQuiet(phones);

        const later = { '2026-03-01': { mood: 'A', note: 'slept well' } };
        expect({ A: await phoneView(phones.A), B: await phoneView(phones.B), cloud: cloudView() })
            .toEqual({ A: later, B: later, cloud: later });
    });

    // Row 43: A pulled before B's later change reached the cloud, so A uploads its older change
    // anyway. Without the server's keep-newer rule, that upload replaced B's change, and A and the
    // cloud kept the older one for good while B kept the later one.
    // A delete carries the time it was made, so one made before the other phone's save loses to it,
    // even when it uploads last.
    it('a delete made offline loses to a later save from the other phone, even when it uploads last', async () => {
        phones = createPhones();
        const day = '2026-03-01';
        await save(phones.A, day, 'B', '');
        await syncUntilQuiet(phones);
        tick();
        await phones.A.mood.deleteEntry(day);
        await settle();
        await save(phones.B, day, 'A', 'later');
        // A reads the cloud before B uploads its save, and uploads its delete after.
        let releaseA;
        const bSynced = new Promise((resolve) => (releaseA = resolve));
        mockCloud.setRequestGate(async (r) => {
            if (r.from === 'A' && r.op === 'upsert' && r.table === 'mood_entries')
                await bSynced;
        });
        tick();
        const aSyncing = phones.A.engine.runSyncCycle(SESSION);
        await settle();
        await sync(phones.B);
        releaseA();
        await aSyncing;
        mockCloud.setRequestGate(null);
        await syncUntilQuiet(phones);
        expect({ A: await phoneView(phones.A), B: await phoneView(phones.B) })
            .toEqual({ A: { [day]: { mood: 'A', note: 'later' } }, B: { [day]: { mood: 'A', note: 'later' } } });
    });

    // Rows 43 and 71: whether a day exists keeps its own newer value in the cloud. With a note on the
    // later save, the phone that holds it uploads it again (decision 20) and hides a cloud that took the
    // older delete; with none, only the cloud's rule keeps the day.
    it('a delete that uploads after the other phone synced a later save without a note leaves the day, in the cloud too', async () => {
        phones = createPhones();
        const day = '2026-03-01';
        await save(phones.A, day, 'B', '');
        await syncUntilQuiet(phones);
        tick();
        await phones.A.mood.deleteEntry(day);
        await settle();
        await save(phones.B, day, 'A', '');
        let releaseA;
        const bSynced = new Promise((resolve) => (releaseA = resolve));
        mockCloud.setRequestGate(async (r) => {
            if (r.from === 'A' && r.op === 'upsert' && r.table === 'mood_entries')
                await bSynced;
        });
        tick();
        const aSyncing = phones.A.engine.runSyncCycle(SESSION);
        await settle();
        await sync(phones.B);
        releaseA();
        await aSyncing;
        mockCloud.setRequestGate(null);
        await syncUntilQuiet(phones);
        const later = { [day]: { mood: 'A', note: '' } };
        expect({ A: await phoneView(phones.A), B: await phoneView(phones.B), cloud: cloudView() })
            .toEqual({ A: later, B: later, cloud: later });
    });

    it('row 43: an upload that lands after the other phone synced a later change of the same day leaves both with the later one', async () => {
        phones = createPhones();
        await save(phones.A, '2026-03-01', 'C', 'long day');
        await save(phones.B, '2026-03-01', 'A', 'slept well');
        let releaseA;
        const bSynced = new Promise((resolve) => (releaseA = resolve));
        // A has pulled, and its upload of the older change waits until B's sync is done.
        mockCloud.setRequestGate(async (r) => {
            if (r.from === 'A' && r.op === 'upsert' && r.table === 'mood_entries')
                await bSynced;
        });
        tick();
        const aSyncing = phones.A.engine.runSyncCycle(SESSION);
        await settle();
        await sync(phones.B);
        releaseA();
        await aSyncing;
        mockCloud.setRequestGate(null);
        await syncUntilQuiet(phones);

        const later = { '2026-03-01': { mood: 'A', note: 'slept well' } };
        expect({ A: await phoneView(phones.A), B: await phoneView(phones.B), cloud: cloudView() })
            .toEqual({ A: later, B: later, cloud: later });
    });
});

describe('one phone: a day deleted under an open editor', () => {
    // Row 88: the person grades a day A, then C, deletes it, and saves a note from an editor opened while
    // it showed A. The queue sends grade C, the newest any save chose (row 85), and the phone shows C at
    // once too, since the delete kept the grade it removed on the phone.
    it('shows the newest grade at once when an untouched editor brings the day back', async () => {
        phones = createPhones();
        await syncUntilQuiet(phones);
        await save(phones.B, '2026-03-01', 'A', '');
        const opened = await editorOpens(phones.B, '2026-03-01');
        await save(phones.B, '2026-03-01', 'C', '');
        tick();
        await phones.B.mood.deleteEntry('2026-03-01');
        await settle();
        tick();
        await phones.B.mood.upsertEntry({ date: '2026-03-01', mood: opened.mood, note: 'slept well', baseMood: opened.mood, baseNote: opened.note });
        await settle();
        expect((await phones.B.mood.getEntry('2026-03-01'))?.mood).toBe('C');
    });

    it('brings the day back with the newest grade on both phones once they sync', async () => {
        phones = createPhones();
        await syncUntilQuiet(phones);
        await save(phones.B, '2026-03-01', 'A', '');
        const opened = await editorOpens(phones.B, '2026-03-01');
        await save(phones.B, '2026-03-01', 'C', '');
        tick();
        await phones.B.mood.deleteEntry('2026-03-01');
        await settle();
        tick();
        await phones.B.mood.upsertEntry({ date: '2026-03-01', mood: opened.mood, note: 'slept well', baseMood: opened.mood, baseNote: opened.note });
        await settle();
        await syncUntilQuiet(phones);
        const day = { '2026-03-01': { mood: 'C', note: 'slept well' } };
        expect({ A: await phoneView(phones.A), B: await phoneView(phones.B), cloud: cloudView() }).toEqual({ A: day, B: day, cloud: day });
    });
});

describe('two phones, one account: an app killed and opened again', () => {
    // Every phone's app is killed and opened again sooner or later. What it queued before must still
    // reach the other phone, so the queue lives on disk, not only in memory.
    it('a change queued before the app was killed reaches the other phone after it opens again', async () => {
        phones = createPhones();
        // Both phones have synced, so a change goes to the queue rather than the first sync's upload.
        await syncUntilQuiet(phones);
        await save(phones.A, '2026-03-01', 'B', 'quiet day');
        expect(await phones.A.outbox.peekOutbox()).not.toEqual([]);
        phones.A = await relaunchDevice(phones.A);
        await syncUntilQuiet(phones);
        const saved = { '2026-03-01': { mood: 'B', note: 'quiet day' } };
        expect({ A: await phoneView(phones.A), B: await phoneView(phones.B), cloud: cloudView() })
            .toEqual({ A: saved, B: saved, cloud: saved });
    });
});

describe('two phones, one account: a check-off changed on both', () => {
    // Row 44: A's older clear reaches the cloud after B synced a later check. The keep-newer rule must
    // leave B's row, and A's next pull must bring the check back.
    it('a clear that lands after the other phone synced a later check leaves both with the check', async () => {
        phones = createPhones();
        const [habitId] = require('../../lib/constants/habitsCatalog').HABIT_IDS;
        const day = '2026-03-01';
        const toggle = async (phone) => {
            tick();
            await phone.habits.toggleHabitForDate(day, habitId);
            await settle();
        };
        await toggle(phones.A);
        await syncUntilQuiet(phones);
        await toggle(phones.A); // A clears it
        await toggle(phones.B); // B clears it, then checks it again later
        await toggle(phones.B);
        let releaseA;
        const bSynced = new Promise((resolve) => (releaseA = resolve));
        mockCloud.setRequestGate(async (r) => {
            if (r.from === 'A' && r.op === 'upsert' && r.table === 'habit_selections')
                await bSynced;
        });
        tick();
        const aSyncing = phones.A.engine.runSyncCycle(SESSION);
        await settle();
        await sync(phones.B);
        releaseA();
        await aSyncing;
        mockCloud.setRequestGate(null);
        await syncUntilQuiet(phones);

        const checked = async (phone) => (await phone.habits.getHabitSelectionsForDate(day)).includes(habitId);
        const live = (mockCloud.tables.habit_selections ?? []).filter((r) => r.date === day && r.habit_id === habitId && !r.deleted_at);
        expect({ A: await checked(phones.A), B: await checked(phones.B), cloud: live.length === 1 })
            .toEqual({ A: true, B: true, cloud: true });
    });
});

describe('two phones, one account: a screen loaded before a sync', () => {
    // Row 65: the Goals screen kept the list it loaded and saved a goal's new length from it. A sync runs
    // after every change, so the other phone's log could land in between, and the save dropped it on both
    // phones. Now a length change touches only the length, and no save can drop a logged day.
    it("row 65: a goal changed from a list loaded before the other phone's log arrived keeps that log", async () => {
        phones = createPhones();
        tick();
        await phones.A.goals.upsertGoal({ id: 'goal-run', type: 'habit', title: 'Run', progress: { currentValue: 0, targetValue: 1000, unit: '', frequency: 'daily' }, durationDays: null });
        await settle();
        await syncUntilQuiet(phones);
        const listed = await phones.A.goals.getGoalById('goal-run');
        tick();
        await phones.B.goals.addGoalProgress('goal-run', '2026-03-02', 2);
        await settle();
        await sync(phones.B);
        await sync(phones.A);
        // The screen changes the goal's length.
        tick();
        await phones.A.goals.setGoalLength(listed.id, 30);
        await settle();
        await syncUntilQuiet(phones);
        const logged = { 'goal-run': { title: 'Run', days: { '2026-03-02': 2 } } };
        expect({ A: await phoneGoals(phones.A), B: await phoneGoals(phones.B) }).toEqual({ A: logged, B: logged });
        expect((await phones.B.goals.getGoalById('goal-run')).durationDays).toBe(30);
        // Even a whole goal saved from that old copy keeps the day.
        tick();
        await phones.A.goals.upsertGoal({ ...listed, title: 'Run 5k' });
        await settle();
        await syncUntilQuiet(phones);
        const renamed = { 'goal-run': { title: 'Run 5k', days: { '2026-03-02': 2 } } };
        expect({ A: await phoneGoals(phones.A), B: await phoneGoals(phones.B) }).toEqual({ A: renamed, B: renamed });
    });

    // Row 72: a log moved the goal's time, so a log on B, which hadn't heard of A's change to the goal,
    // made B's older copy of the goal win, on both phones. A log now changes its day, not the goal.
    const newGoal = async (phone) => {
        tick();
        await phone.goals.createGoal({ type: 'habit', title: 'Run', progress: { currentValue: 0, targetValue: 1000, unit: '', frequency: 'daily' }, durationDays: 7 });
        await settle();
        return (await phone.goals.getGoals())[0].id;
    };
    const logOn = async (phone, id, date) => {
        tick();
        await phone.goals.addGoalProgress(id, date, 1);
        await settle();
    };
    it('row 72: a goal paused on one phone stays paused after the other phone logs a day on it', async () => {
        phones = createPhones();
        const id = await newGoal(phones.A);
        await syncUntilQuiet(phones);
        tick();
        await phones.A.goals.archiveGoal(id);
        await settle();
        await sync(phones.A);
        await logOn(phones.B, id, '2026-03-02');
        await syncUntilQuiet(phones);
        for (const phone of [phones.A, phones.B])
            expect(await phone.goals.getGoalById(id)).toMatchObject({ status: 'archived', history: [expect.objectContaining({ date: '2026-03-02', value: 1 })] });
    });
    it("row 72: a goal's new length stays after the other phone logs a day on it", async () => {
        phones = createPhones();
        const id = await newGoal(phones.A);
        await syncUntilQuiet(phones);
        tick();
        await phones.A.goals.setGoalLength(id, 30);
        await settle();
        await sync(phones.A);
        await logOn(phones.B, id, '2026-03-02');
        await syncUntilQuiet(phones);
        for (const phone of [phones.A, phones.B])
            expect(await phone.goals.getGoalById(id)).toMatchObject({ durationDays: 30, history: [expect.objectContaining({ date: '2026-03-02' })] });
    });
    // Row 77: a goal's status and its length kept one time between them, so a change to one on a phone
    // that missed the other phone's change to the other sent its older copy of that one, which won.
    it("row 77: a goal paused on one phone stays paused when the other phone, which missed it, changes the goal's length", async () => {
        phones = createPhones();
        const id = await newGoal(phones.A);
        await syncUntilQuiet(phones);
        tick();
        await phones.A.goals.archiveGoal(id);
        await settle();
        await sync(phones.A);
        tick();
        await phones.B.goals.setGoalLength(id, 30);
        await settle();
        await syncUntilQuiet(phones);
        for (const phone of [phones.A, phones.B])
            expect(await phone.goals.getGoalById(id)).toMatchObject({ status: 'archived', durationDays: 30 });
    });
    // Row 77: a change to a goal's length moved the time of all its fields, so B, which missed A's rename,
    // sent its older name as the newest. The goal's details keep their own time. Found by the goals
    // property in CI (seed 1513292172).
    it("row 77: a goal renamed on one phone keeps its name when the other phone, which missed it, changes its length", async () => {
        phones = createPhones();
        const id = await newGoal(phones.A);
        await syncUntilQuiet(phones);
        tick();
        await phones.A.goals.upsertGoal({ ...(await phones.A.goals.getGoalById(id)), title: 'Run 5k' });
        await settle();
        await sync(phones.A);
        tick();
        await phones.B.goals.setGoalLength(id, 30);
        await settle();
        await syncUntilQuiet(phones);
        for (const phone of [phones.A, phones.B])
            expect(await phone.goals.getGoalById(id)).toMatchObject({ title: 'Run 5k', durationDays: 30 });
    });
    it("row 77: a goal's new length stays when the other phone, which missed it, pauses the goal", async () => {
        phones = createPhones();
        const id = await newGoal(phones.A);
        await syncUntilQuiet(phones);
        tick();
        await phones.A.goals.setGoalLength(id, 30);
        await settle();
        await sync(phones.A);
        tick();
        await phones.B.goals.archiveGoal(id);
        await settle();
        await syncUntilQuiet(phones);
        for (const phone of [phones.A, phones.B])
            expect(await phone.goals.getGoalById(id)).toMatchObject({ status: 'archived', durationDays: 30 });
    });
    // Row 78: A's pause lands after a pull gave A a paused goal already, from B's earlier pause, and B
    // then uploads a resume it made before A's pause. The pause is the person's latest choice.
    it("row 78: a goal paused on a screen a pull got ahead of stays paused over the other phone's older resume", async () => {
        phones = createPhones();
        const id = await newGoal(phones.A);
        await syncUntilQuiet(phones);
        tick();
        await phones.B.goals.archiveGoal(id);
        await settle();
        await sync(phones.B);
        tick();
        await phones.B.goals.resumeGoal(id);
        await settle();
        await sync(phones.A);
        expect(await phones.A.goals.getGoalById(id)).toMatchObject({ status: 'archived' });
        // A's screen still shows the goal active, and the person pauses it.
        tick();
        await phones.A.goals.archiveGoal(id);
        await settle();
        await syncUntilQuiet(phones);
        for (const phone of [phones.A, phones.B])
            expect({ phone: phone.name, status: (await phone.goals.getGoalById(id)).status }).toEqual({ phone: phone.name, status: 'archived' });
    });
    it("row 78: a goal's length set on a screen a pull got ahead of stays over the other phone's older length", async () => {
        phones = createPhones();
        const id = await newGoal(phones.A);
        await syncUntilQuiet(phones);
        tick();
        await phones.B.goals.setGoalLength(id, 30);
        await settle();
        await sync(phones.B);
        tick();
        await phones.B.goals.setGoalLength(id, 7);
        await settle();
        await sync(phones.A);
        expect(await phones.A.goals.getGoalById(id)).toMatchObject({ durationDays: 30 });
        // A's screen still shows 7 days, and the person sets 30.
        tick();
        await phones.A.goals.setGoalLength(id, 30);
        await settle();
        await syncUntilQuiet(phones);
        for (const phone of [phones.A, phones.B])
            expect({ phone: phone.name, length: (await phone.goals.getGoalById(id)).durationDays }).toEqual({ phone: phone.name, length: 30 });
    });
    // Row 72: the goal's fields come from the side whose fields changed last, not whose activity did, so
    // the stored goal's fields time covers every part's time and a phone reading it keeps them all.
    it("row 72: a log on a phone that missed the other phone's new length keeps that length's time", async () => {
        phones = createPhones();
        const id = await newGoal(phones.A);
        await syncUntilQuiet(phones);
        const lengthAt = tick();
        await phones.A.goals.setGoalLength(id, 30);
        await settle();
        await sync(phones.A);
        await logOn(phones.B, id, '2026-03-02');
        await syncUntilQuiet(phones);
        for (const phone of [phones.A, phones.B])
            expect({ phone: phone.name, ...(await phone.goals.getGoalById(id)) }).toMatchObject({ phone: phone.name, durationDays: 30, lengthAt });
    });
    it('row 72: a day logged after the other phone changed and deleted the goal brings it back with that change', async () => {
        phones = createPhones();
        const id = await newGoal(phones.A);
        await syncUntilQuiet(phones);
        tick();
        await phones.A.goals.setGoalLength(id, 30);
        await settle();
        tick();
        await phones.A.goals.deleteGoal(id);
        await settle();
        await sync(phones.A);
        await logOn(phones.B, id, '2026-03-02');
        await syncUntilQuiet(phones);
        for (const phone of [phones.A, phones.B])
            expect(await phone.goals.getGoalById(id)).toMatchObject({ durationDays: 30, status: 'active', history: [expect.objectContaining({ date: '2026-03-02' })] });
    });

    // Row 66: the Habits screen and Today's strip flipped what the phone held, and the Habits screen
    // saved the whole tracked list it loaded. A pull doesn't refresh an open screen, so a tap there
    // undid the other phone's change, and the tap seemed to bounce back.
    it("row 66: a habit tapped on a screen loaded before the other phone's check-off arrived stays checked", async () => {
        phones = createPhones();
        const [habitId] = HABITS;
        const day = '2026-03-02';
        const shown = (await phones.B.habits.getHabitSelectionsForDate(day)).includes(habitId);
        tick();
        await phones.A.habits.setHabitChecked(day, habitId, true);
        await settle();
        await sync(phones.A);
        await sync(phones.B);
        // The person taps the unchecked habit on B's screen to check it.
        tick();
        await phones.B.habits.setHabitChecked(day, habitId, !shown);
        await settle();
        await syncUntilQuiet(phones);
        const checked = async (phone) => (await phone.habits.getHabitSelectionsForDate(day)).includes(habitId);
        const live = (mockCloud.tables.habit_selections ?? []).filter((r) => r.date === day && r.habit_id === habitId && !r.deleted_at);
        expect({ A: await checked(phones.A), B: await checked(phones.B), cloud: live.length === 1 })
            .toEqual({ A: true, B: true, cloud: true });
    });

    // Row 79: a write records its change time at once only while the phone's sync link is loaded, and
    // the pull's merge relies on that time. The app loads the link at launch; a test phone didn't, so its
    // first write, made during its first sync, was merged over. A cycle now loads the link first.
    it("row 79: a sync cycle loads the phone's sync link before it reads anything", async () => {
        phones = createPhones();
        expect(phones.A.syncLink.peekSyncLink()).toBeNull();
        const seen = [];
        mockCloud.setRequestGate((r) => {
            if (r.from === 'A')
                seen.push(phones.A.syncLink.peekSyncLink()?.state ?? 'not loaded');
            return Promise.resolve(r);
        });
        try {
            await phones.A.engine.runSyncCycle(SESSION);
        }
        finally {
            mockCloud.setRequestGate(null);
        }
        expect(seen.length).toBeGreaterThan(0);
        expect([...new Set(seen)]).toEqual(['linked']);
    });

    // Row 78: A's tap lands after a pull gave A that check-off already, from B's earlier change, and B
    // then uploads a change it made before A's tap. The tap is the person's latest choice, so it stays.
    it("row 78: a check-off tapped on a screen a pull got ahead of still wins over the other phone's older change", async () => {
        phones = createPhones();
        const [habitId] = HABITS;
        const day = '2026-03-02';
        tick();
        await phones.B.habits.setHabitChecked(day, habitId, true);
        await settle();
        await sync(phones.B);
        tick();
        await phones.B.habits.setHabitChecked(day, habitId, false);
        await settle();
        await sync(phones.A);
        expect(await phones.A.habits.getHabitSelectionsForDate(day)).toContain(habitId);
        // A's screen still shows the habit unchecked, and the person taps it to check it.
        tick();
        await phones.A.habits.setHabitChecked(day, habitId, true);
        await settle();
        await syncUntilQuiet(phones);
        const checked = async (phone) => (await phone.habits.getHabitSelectionsForDate(day)).includes(habitId);
        const live = (mockCloud.tables.habit_selections ?? []).filter((r) => r.date === day && r.habit_id === habitId && !r.deleted_at);
        expect({ A: await checked(phones.A), B: await checked(phones.B), cloud: live.length === 1 })
            .toEqual({ A: true, B: true, cloud: true });
    });

    it('row 66: a habit switched off on a screen loaded before the other phone tracked another keeps that one tracked', async () => {
        phones = createPhones();
        const [kept, switched] = HABITS;
        tick();
        await phones.A.tracked.setHabitTracked(kept, false);
        await settle();
        await syncUntilQuiet(phones);
        const shown = await phones.B.tracked.getTrackedHabitIds();
        expect(shown).not.toContain(kept);
        tick();
        await phones.A.tracked.setHabitTracked(kept, true);
        await settle();
        await sync(phones.A);
        await sync(phones.B);
        // The person switches the other habit off on B's screen.
        tick();
        await phones.B.tracked.setHabitTracked(switched, false);
        await settle();
        await syncUntilQuiet(phones);
        for (const phone of [phones.A, phones.B]) {
            const ids = await phone.tracked.getTrackedHabitIds();
            expect({ phone: phone.name, kept: ids.includes(kept), switched: ids.includes(switched) })
                .toEqual({ phone: phone.name, kept: true, switched: false });
        }
    });

    // Row 76: the tracked list synced as one row, the whole list as the phone held it, and the later
    // upload replaced the cloud's. A phone that switched a habit before it pulled the other phone's
    // switch sent its list without that switch, which undid it on both phones.
    // Row 76: A's switch lands after a pull gave A that state already, from B's earlier switch, and B
    // then uploads a switch it made before A's. A's switch is the person's latest choice, so it stays.
    // Found by the tracked-habits property (seed -1473008452).
    it("row 76: a switch to what a pull already gave the phone still wins over the other phone's older switch", async () => {
        phones = createPhones();
        const [habitId] = HABITS;
        tick();
        await phones.B.tracked.setHabitTracked(habitId, false);
        await settle();
        await sync(phones.B);
        tick();
        await phones.B.tracked.setHabitTracked(habitId, true);
        await settle();
        await sync(phones.A);
        expect(await phones.A.tracked.getTrackedHabitIds()).not.toContain(habitId);
        // A's screen still shows the habit on, and the person switches it off.
        tick();
        await phones.A.tracked.setHabitTracked(habitId, false);
        await settle();
        await syncUntilQuiet(phones);
        for (const phone of [phones.A, phones.B])
            expect({ phone: phone.name, tracked: (await phone.tracked.getTrackedHabitIds()).includes(habitId) }).toEqual({ phone: phone.name, tracked: false });
    });
    it("row 76: habits switched on two phones before either pulled the other's switch both stay switched", async () => {
        phones = createPhones();
        const [first, second] = HABITS;
        tick();
        await phones.A.tracked.setHabitTracked(first, false);
        await settle();
        await sync(phones.A);
        tick();
        await phones.B.tracked.setHabitTracked(second, false);
        await settle();
        await syncUntilQuiet(phones);
        for (const phone of [phones.A, phones.B]) {
            const ids = await phone.tracked.getTrackedHabitIds();
            expect({ phone: phone.name, first: ids.includes(first), second: ids.includes(second) })
                .toEqual({ phone: phone.name, first: false, second: false });
        }
    });
});

describe('two phones, one account: a reminder changed on both', () => {
    // Row 74: a reminder synced as one item with one time, so a change to one part of it on a phone that
    // missed the other phone's change to another part sent its older copy of that part. A reorder
    // rewrites every open reminder of the day, so it undid any of them marked done on the other phone.
    const twoReminders = async (day) => {
        tick();
        await phones.A.reminders.addTaskForDate(day, 'First');
        tick();
        await phones.A.reminders.addTaskForDate(day, 'Second');
        await settle();
        await syncUntilQuiet(phones);
        const items = await phones.A.reminders.getTasksForDate(day);
        return [items.find((i) => i.title === 'First'), items.find((i) => i.title === 'Second')];
    };
    const shown = async (phone, day, id) => (await phone.reminders.getTasksForDate(day)).find((i) => i.id === id);
    // Row 78: A's tap lands after a pull gave A that state already, from B's earlier change, and B then
    // uploads a change it made before A's tap. The tap is the person's latest choice, so it stays.
    it("row 78: a reminder marked done on a screen a pull got ahead of still wins over the other phone's older change", async () => {
        phones = createPhones();
        const day = '2026-03-01';
        const [first] = await twoReminders(day);
        tick();
        await phones.B.reminders.setTaskDoneForDate(day, first.id, true);
        await settle();
        await sync(phones.B);
        tick();
        await phones.B.reminders.setTaskDoneForDate(day, first.id, false);
        await settle();
        await sync(phones.A);
        expect(await shown(phones.A, day, first.id)).toMatchObject({ done: true });
        // A's screen still shows First open, and the person marks it done.
        tick();
        await phones.A.reminders.setTaskDoneForDate(day, first.id, true);
        await settle();
        await syncUntilQuiet(phones);
        for (const phone of [phones.A, phones.B])
            expect({ phone: phone.name, done: (await shown(phone, day, first.id))?.done }).toEqual({ phone: phone.name, done: true });
    });
    it("row 78: a reminder's time set on a screen a pull got ahead of still wins over the other phone's older change", async () => {
        phones = createPhones();
        const day = '2026-03-01';
        const [first] = await twoReminders(day);
        tick();
        await phones.B.reminders.setTaskReminderForDate(day, first.id, 540);
        await settle();
        await sync(phones.B);
        tick();
        await phones.B.reminders.setTaskReminderForDate(day, first.id, null);
        await settle();
        await sync(phones.A);
        expect(await shown(phones.A, day, first.id)).toMatchObject({ reminderMinutes: 540 });
        // A's screen still shows no time, and the person picks 9:00.
        tick();
        await phones.A.reminders.setTaskReminderForDate(day, first.id, 540);
        await settle();
        await syncUntilQuiet(phones);
        for (const phone of [phones.A, phones.B])
            expect({ phone: phone.name, minutes: (await shown(phone, day, first.id))?.reminderMinutes }).toEqual({ phone: phone.name, minutes: 540 });
    });
    it('row 74: a reminder marked done on one phone stays done when the other phone reorders the day', async () => {
        phones = createPhones();
        const day = '2026-03-01';
        const [first, second] = await twoReminders(day);
        tick();
        await phones.A.reminders.setTaskDoneForDate(day, first.id, true);
        await settle();
        await sync(phones.A);
        // B hasn't pulled: it drags Second above First, which B still shows open.
        tick();
        await phones.B.reminders.reorderOpenTasksForDate(day, [second.id, first.id]);
        await settle();
        await syncUntilQuiet(phones);
        for (const phone of [phones.A, phones.B])
            expect(await shown(phone, day, first.id)).toMatchObject({ done: true });
    });
    // Row 81: a reorder took the time only for the reminders it moved, so one that kept its place kept
    // the place the other phone's earlier reorder gave it, and the two orders interleaved.
    it("row 81: two phones that reorder the same day both end with the later reorder's order", async () => {
        phones = createPhones();
        const day = '2026-03-01';
        const [x, y] = await twoReminders(day);
        tick();
        await phones.A.reminders.addTaskForDate(day, 'Third');
        await settle();
        await syncUntilQuiet(phones);
        const z = (await phones.A.reminders.getTasksForDate(day)).find((i) => i.title === 'Third');
        tick();
        await phones.A.reminders.reorderOpenTasksForDate(day, [y.id, z.id, x.id]);
        await settle();
        // B hasn't pulled: it drags the day into the reverse order, which leaves y where it was.
        tick();
        await phones.B.reminders.reorderOpenTasksForDate(day, [z.id, y.id, x.id]);
        await settle();
        await syncUntilQuiet(phones);
        for (const phone of [phones.A, phones.B])
            expect({ phone: phone.name, order: (await phone.reminders.getTasksForDate(day)).map((i) => i.id) }).toEqual({ phone: phone.name, order: [z.id, y.id, x.id] });
    });
    it("row 74: a reorder on a phone that missed the other phone's delete doesn't bring the reminder back", async () => {
        phones = createPhones();
        const day = '2026-03-01';
        const [first, second] = await twoReminders(day);
        tick();
        await phones.A.reminders.deleteTaskForDate(day, first.id);
        await settle();
        await sync(phones.A);
        tick();
        await phones.B.reminders.reorderOpenTasksForDate(day, [second.id, first.id]);
        await settle();
        await syncUntilQuiet(phones);
        for (const phone of [phones.A, phones.B])
            expect((await phone.reminders.getTasksForDate(day)).map((i) => i.id)).toEqual([second.id]);
    });
    it('row 74: a time set after the other phone marked a reminder done and deleted it brings it back done', async () => {
        phones = createPhones();
        const day = '2026-03-01';
        const [first] = await twoReminders(day);
        tick();
        await phones.A.reminders.setTaskDoneForDate(day, first.id, true);
        await settle();
        tick();
        await phones.A.reminders.deleteTaskForDate(day, first.id);
        await settle();
        await sync(phones.A);
        tick();
        await phones.B.reminders.setTaskReminderForDate(day, first.id, 540);
        await settle();
        await syncUntilQuiet(phones);
        for (const phone of [phones.A, phones.B])
            expect(await shown(phone, day, first.id)).toMatchObject({ done: true, reminderMinutes: 540 });
    });
    it("row 74: a reminder's time set on one phone stays when the other phone marks it done", async () => {
        phones = createPhones();
        const day = '2026-03-01';
        const [first] = await twoReminders(day);
        tick();
        await phones.A.reminders.setTaskReminderForDate(day, first.id, 540);
        await settle();
        await sync(phones.A);
        tick();
        await phones.B.reminders.setTaskDoneForDate(day, first.id, true);
        await settle();
        await syncUntilQuiet(phones);
        for (const phone of [phones.A, phones.B])
            expect(await shown(phone, day, first.id)).toMatchObject({ done: true, reminderMinutes: 540 });
    });

    // Row 46: A's older change to a reminder reaches the cloud after B synced a later one. The
    // keep-newer rule must leave B's row, and A's next pull must bring B's change.
    // Row 45: the keep-newer rule orders two phones' changes to the same goal.
    it('a goal rename that lands after the other phone synced a later one leaves both with the later one', async () => {
        phones = createPhones();
        tick();
        await phones.A.goals.upsertGoal({ id: 'goal-run', type: 'habit', title: 'Run', progress: { currentValue: 0, targetValue: 1000, unit: '', frequency: 'daily' }, durationDays: null });
        await settle();
        await syncUntilQuiet(phones);
        const rename = async (phone, title) => {
            tick();
            await phone.goals.upsertGoal({ ...(await phone.goals.getGoalById('goal-run')), title });
            await settle();
        };
        await rename(phones.A, 'Run 5k');
        await rename(phones.B, 'Run 10k');
        let releaseA;
        const bSynced = new Promise((resolve) => (releaseA = resolve));
        mockCloud.setRequestGate(async (r) => {
            if (r.from === 'A' && r.op === 'upsert' && r.table === 'goals')
                await bSynced;
        });
        tick();
        const aSyncing = phones.A.engine.runSyncCycle(SESSION);
        await settle();
        await sync(phones.B);
        releaseA();
        await aSyncing;
        mockCloud.setRequestGate(null);
        await syncUntilQuiet(phones);
        const title = async (phone) => (await phone.goals.getGoalById('goal-run'))?.title;
        expect({ A: await title(phones.A), B: await title(phones.B) }).toEqual({ A: 'Run 10k', B: 'Run 10k' });
    });

    // Row 50: the keep-newer rule orders two phones' changes to the same setting.
    it('a setting change that lands after the other phone synced a later one leaves both with the later one', async () => {
        phones = { A: createDevice('A', { notesOn: 'settings' }), B: createDevice('B', { notesOn: 'settings' }) };
        const choose = async (phone, mode) => {
            tick();
            await phone.settings.setAppearancePreference(mode);
            await settle();
        };
        await choose(phones.A, 'light');
        await choose(phones.B, 'dark');
        let releaseA;
        const bSynced = new Promise((resolve) => (releaseA = resolve));
        mockCloud.setRequestGate(async (r) => {
            if (r.from === 'A' && r.op === 'upsert' && r.table === 'setting_items')
                await bSynced;
        });
        tick();
        const aSyncing = phones.A.engine.runSyncCycle(SESSION);
        await settle();
        await sync(phones.B);
        releaseA();
        await aSyncing;
        mockCloud.setRequestGate(null);
        await syncUntilQuiet(phones);
        const shown = async (phone) => (await phone.settings.getSettings()).appearance;
        expect({ A: await shown(phones.A), B: await shown(phones.B) }).toEqual({ A: 'dark', B: 'dark' });
    });

    it('an older change that lands after the other phone synced a later one leaves both with the later one', async () => {
        phones = createPhones();
        const day = '2026-03-01';
        tick();
        const [{ id }] = await phones.A.reminders.addTaskForDate(day, 'Pay rent');
        await settle();
        await syncUntilQuiet(phones);
        const setDone = async (phone, done) => {
            tick();
            await phone.reminders.setTaskDoneForDate(day, id, done);
            await settle();
        };
        await setDone(phones.A, true); // A marks it done
        await setDone(phones.B, true); // B marks it done, then open again later
        await setDone(phones.B, false);
        let releaseA;
        const bSynced = new Promise((resolve) => (releaseA = resolve));
        mockCloud.setRequestGate(async (r) => {
            if (r.from === 'A' && r.op === 'upsert' && r.table === 'reminder_items')
                await bSynced;
        });
        tick();
        const aSyncing = phones.A.engine.runSyncCycle(SESSION);
        await settle();
        await sync(phones.B);
        releaseA();
        await aSyncing;
        mockCloud.setRequestGate(null);
        await syncUntilQuiet(phones);

        const done = async (phone) => (await phone.reminders.getTasksForDate(day)).find((r) => r.id === id)?.done;
        const cloud = (mockCloud.tables.reminder_items ?? []).find((r) => r.id === id);
        expect({ A: await done(phones.A), B: await done(phones.B), cloud: cloud?.item_json?.done })
            .toEqual({ A: false, B: false, cloud: false });
    });
});

describe('two phones, one account: journal notes', () => {
    // DECISIONS.md § 20: Sync journal notes is one choice for the account, and a day's note keeps its
    // own time, so a phone can tell an old note from a new one whichever phone changed the grade.
    const day = '2026-03-01';
    const twoPhones = () => ({ A: createDevice('A', { notesOn: 'settings' }), B: createDevice('B', { notesOn: 'settings' }) });
    const switchNotes = async (phone, on) => {
        tick();
        await phone.journalNotes.setSyncJournalNotes(on);
        await settle();
    };
    const notesInCloud = () => (mockCloud.tables.mood_entries ?? []).filter((row) => row.note).map((row) => `${row.date} ${row.note}`);
    const notesOn = async (phone) => (await phone.settings.getSettings()).syncJournalNotes;

    // Row 47: settings synced as one blob, and the phone that uploaded last won. B's older copy still
    // had Sync journal notes on, so A turned it back on and uploaded a note A's person kept private.
    // Each setting now keeps the time it last changed, so an older copy can't undo a newer choice.
    it("row 47: the other phone's older settings do not turn note sync back on", async () => {
        phones = twoPhones();
        await switchNotes(phones.A, true);
        await syncUntilQuiet(phones);
        tick();
        await phones.B.settings.setAppearancePreference('dark');
        await settle();
        await switchNotes(phones.A, false);
        await sync(phones.A);
        await sync(phones.B);
        await sync(phones.A);
        await save(phones.A, day, 'B', 'private words');
        await syncUntilQuiet(phones);

        expect({ A: await notesOn(phones.A), B: await notesOn(phones.B), cloud: notesInCloud() }).toEqual({ A: false, B: false, cloud: [] });
        expect((await phones.A.settings.getSettings()).appearance).toBe('dark');
    });

    // Row 52, open: a phone that has not heard note sync was turned on uploads its mood change with an
    // empty note, which replaces the note the other phone shared, and that phone keeps the empty one.
    it("row 52: a phone that hasn't heard note sync is on does not erase the other phone's note", async () => {
        phones = twoPhones();
        await switchNotes(phones.A, true);
        await sync(phones.A);
        await save(phones.A, day, 'B', 'from A');
        await sync(phones.A);
        // B has not synced since: its switch still reads off, and it has never seen the day.
        await save(phones.B, day, 'C', '');
        await syncUntilQuiet(phones);
        const latest = { [day]: { mood: 'C', note: 'from A' } };
        expect({ A: await phoneView(phones.A), B: await phoneView(phones.B), cloud: notesInCloud() })
            .toEqual({ A: latest, B: latest, cloud: [`${day} from A`] });
    });

    // Row 51, open: with note sync off, a phone keeps its own note when it takes the other phone's newer
    // change of a day. Turning note sync on must not put that older note over the other phone's newer one.
    it("row 51: turning note sync on does not put an older note over the other phone's newer one", async () => {
        phones = twoPhones();
        await save(phones.B, day, 'C', 'mine');
        await syncUntilQuiet(phones);
        await save(phones.A, day, 'B', 'from A');
        await syncUntilQuiet(phones);
        await switchNotes(phones.A, true);
        await syncUntilQuiet(phones);
        const latest = { [day]: { mood: 'B', note: 'from A' } };
        expect({ A: await phoneView(phones.A), B: await phoneView(phones.B) }).toEqual({ A: latest, B: latest });
    });

    // Row 53, open: a day's save carries the whole entry, so a phone that never received a day's note
    // erases it by saving that day's grade: its empty note is the newer write.
    it("row 53: changing a day's grade on a phone that never got its note keeps the note", async () => {
        phones = twoPhones();
        await switchNotes(phones.A, true);
        await syncUntilQuiet(phones);
        await save(phones.A, day, 'B', 'from A');
        await sync(phones.A);
        // B has not pulled the day: it saves a grade with the empty note it shows.
        await save(phones.B, day, 'C', '');
        await syncUntilQuiet(phones);
        const latest = { [day]: { mood: 'C', note: 'from A' } };
        expect({ A: await phoneView(phones.A), B: await phoneView(phones.B), cloud: notesInCloud() })
            .toEqual({ A: latest, B: latest, cloud: [`${day} from A`] });
    });

    // D1, open since decision 19: turning note sync off removes the notes from the cloud, on every phone's
    // behalf, and every phone keeps the notes it has.
    it('turning note sync off removes every note from the cloud, and both phones keep theirs', async () => {
        phones = twoPhones();
        await switchNotes(phones.A, true);
        await save(phones.A, day, 'B', 'from A');
        await syncUntilQuiet(phones);
        await switchNotes(phones.B, false);
        await syncUntilQuiet(phones);
        const kept = { [day]: { mood: 'B', note: 'from A' } };
        expect({ A: await phoneView(phones.A), B: await phoneView(phones.B), cloud: notesInCloud(), AOn: await notesOn(phones.A) })
            .toEqual({ A: kept, B: kept, cloud: [], AOn: false });
    });

    it('a note written while note sync is off reaches the other phone once either phone turns it on', async () => {
        phones = twoPhones();
        await switchNotes(phones.A, true);
        await syncUntilQuiet(phones);
        await switchNotes(phones.A, false);
        await syncUntilQuiet(phones);
        await save(phones.B, day, 'C', 'only on B');
        await syncUntilQuiet(phones);
        await switchNotes(phones.A, true);
        await syncUntilQuiet(phones);
        const latest = { [day]: { mood: 'C', note: 'only on B' } };
        expect({ A: await phoneView(phones.A), B: await phoneView(phones.B), cloud: notesInCloud() })
            .toEqual({ A: latest, B: latest, cloud: [`${day} only on B`] });
    });

    it("a note the cloud lost when sync was turned off comes back from the other phone after its maker's copy is gone", async () => {
        phones = twoPhones();
        await switchNotes(phones.A, true);
        await save(phones.A, day, 'B', 'from A');
        await syncUntilQuiet(phones);
        await switchNotes(phones.A, false);
        await syncUntilQuiet(phones);
        await phones.A.signOut();
        await phones.A.signIn();
        await switchNotes(phones.B, true);
        await syncUntilQuiet(phones);
        const latest = { [day]: { mood: 'B', note: 'from A' } };
        expect({ A: await phoneView(phones.A), B: await phoneView(phones.B) }).toEqual({ A: latest, B: latest });
    });

    // Row 54: a save compared its note with the note the phone holds, not with the text its editor
    // opened with, so when a pull brought the other phone's newer note while the editor was open,
    // saving only the grade wrote the editor's older text over it. Saves now pass that text.
    it("row 54: a grade saved from an editor opened before the other phone's newer note arrived keeps that note", async () => {
        phones = twoPhones();
        await switchNotes(phones.A, true);
        await save(phones.A, day, 'B', 'first');
        await syncUntilQuiet(phones);
        // B opens the day: its editor starts from "first".
        const opened = (await phones.B.mood.getEntry(day)).note;
        await save(phones.A, day, 'B', 'second');
        await syncUntilQuiet(phones);
        // B now holds "second"; its open editor still shows "first", and the person changes the grade.
        tick();
        await phones.B.mood.upsertEntry({ date: day, mood: 'C', note: opened, baseNote: opened });
        await settle();
        await syncUntilQuiet(phones);
        const latest = { [day]: { mood: 'C', note: 'second' } };
        expect({ A: await phoneView(phones.A), B: await phoneView(phones.B), cloud: notesInCloud() })
            .toEqual({ A: latest, B: latest, cloud: [`${day} second`] });
    });

    // Row 64: an editor opened on B before A's newer grade arrived. B's person taps Save with nothing
    // changed. The save writes nothing, so A's grade stays everywhere.
    it("row 64: an untouched save from an editor opened before the other phone's newer grade arrived keeps that grade", async () => {
        phones = twoPhones();
        await switchNotes(phones.A, true);
        await save(phones.A, day, 'B', 'first');
        await syncUntilQuiet(phones);
        const opened = await phones.B.mood.getEntry(day);
        await save(phones.A, day, 'D', 'first');
        await syncUntilQuiet(phones);
        tick();
        await phones.B.mood.upsertEntry({ date: day, mood: opened.mood, note: opened.note, baseMood: opened.mood, baseNote: opened.note });
        await settle();
        await syncUntilQuiet(phones);
        const latest = { [day]: { mood: 'D', note: 'first' } };
        expect({ A: await phoneView(phones.A), B: await phoneView(phones.B), cloud: gradesOnly(cloudView()) })
            .toEqual({ A: latest, B: latest, cloud: { [day]: 'D' } });
    });

    // Row 64: the same editor, but the person changes only the note. The note is theirs, and the grade
    // stays the newer one A sent.
    it("row 64: a note saved from an editor opened before the other phone's newer grade arrived keeps that grade", async () => {
        phones = twoPhones();
        await switchNotes(phones.A, true);
        await save(phones.A, day, 'B', 'first');
        await syncUntilQuiet(phones);
        const opened = await phones.B.mood.getEntry(day);
        await save(phones.A, day, 'D', 'first');
        await syncUntilQuiet(phones);
        tick();
        await phones.B.mood.upsertEntry({ date: day, mood: opened.mood, note: 'from B', baseMood: opened.mood, baseNote: opened.note });
        await settle();
        await syncUntilQuiet(phones);
        const latest = { [day]: { mood: 'D', note: 'from B' } };
        expect({ A: await phoneView(phones.A), B: await phoneView(phones.B), cloud: notesInCloud() })
            .toEqual({ A: latest, B: latest, cloud: [`${day} from B`] });
    });

    // Row 71: a save that changed only the note sent the grade the phone held with the save's time. B
    // never got A's newer grade, so B's note made B's older grade win, on both phones and in the cloud.
    // The grade now keeps its own time, as the note does.
    it("row 71: a note saved on a phone that never got the other phone's newer grade keeps that grade", async () => {
        phones = twoPhones();
        await switchNotes(phones.A, true);
        await save(phones.A, day, 'B', 'first');
        await syncUntilQuiet(phones);
        await save(phones.A, day, 'D', 'first');
        await sync(phones.A);
        // B has not pulled A's new grade. Its editor opens on B and "first", and the person changes the note.
        await save(phones.B, day, 'B', 'from B');
        await syncUntilQuiet(phones);
        const latest = { [day]: { mood: 'D', note: 'from B' } };
        expect({ A: await phoneView(phones.A), B: await phoneView(phones.B), cloud: cloudView() })
            .toEqual({ A: latest, B: latest, cloud: latest });
    });

    // Row 71: A changes the grade, then deletes the day, before either reaches the cloud. B missed both
    // and writes a note. The note is the newest change, so the day comes back, with the newest grade
    // either phone chose for it: the delete carries the grade it removed.
    // Row 85: an editor opened before its phone deleted the day saves only a new note. The day comes
    // back with the newest grade the person chose before the delete, not an older one.
    for (const notesOn of [false, true]) {
        it(`row 85: a note saved from an editor opened before the delete keeps the grade chosen last (note sync ${notesOn ? 'on' : 'off'})`, async () => {
            phones = twoPhones();
            await switchNotes(phones.A, notesOn);
            await save(phones.A, day, 'B', 'slept well');
            await syncUntilQuiet(phones);
            await save(phones.B, day, 'F', 'slept well');
            const opened = await editorOpens(phones.B, day);
            tick();
            await phones.B.mood.deleteEntry(day);
            await settle();
            tick();
            await phones.B.mood.upsertEntry({ date: day, mood: 'F', note: 'long day', baseMood: opened.mood, baseNote: opened.note });
            await settle();
            await syncUntilQuiet(phones);
            const grades = (view) => Object.fromEntries(Object.entries(view).map(([date, d]) => [date, d.mood]));
            expect({ A: grades(await phoneView(phones.A)), B: grades(await phoneView(phones.B)), cloud: grades(cloudView()) })
                .toEqual({ A: { [day]: 'F' }, B: { [day]: 'F' }, cloud: { [day]: 'F' } });
        });
    }

    it('row 71: a note written after the other phone deleted the day brings it back with the newest grade', async () => {
        phones = twoPhones();
        await switchNotes(phones.A, true);
        await save(phones.A, day, 'B', 'first');
        await syncUntilQuiet(phones);
        await save(phones.A, day, 'D', 'first');
        tick();
        await phones.A.mood.deleteEntry(day);
        await settle();
        await sync(phones.A);
        await save(phones.B, day, 'B', 'from B');
        await syncUntilQuiet(phones);
        const latest = { [day]: { mood: 'D', note: 'from B' } };
        expect({ A: await phoneView(phones.A), B: await phoneView(phones.B), cloud: cloudView() })
            .toEqual({ A: latest, B: latest, cloud: latest });
    });

    // Row 71: the other order. B's note lands first, then A's delete, still queued with the grade it
    // removed. The note is the newest change, so the day stays, and A's grade is still the newest one.
    it("row 71: a delete queued before the other phone's note uploaded keeps its grade for the day", async () => {
        phones = twoPhones();
        await switchNotes(phones.A, true);
        await save(phones.A, day, 'B', 'first');
        await syncUntilQuiet(phones);
        await save(phones.A, day, 'D', 'first');
        tick();
        await phones.A.mood.deleteEntry(day);
        await settle();
        await save(phones.B, day, 'B', 'from B');
        await sync(phones.B);
        await syncUntilQuiet(phones);
        const latest = { [day]: { mood: 'D', note: 'from B' } };
        expect({ A: await phoneView(phones.A), B: await phoneView(phones.B), cloud: cloudView() })
            .toEqual({ A: latest, B: latest, cloud: latest });
    });

    // Row 75: B's editor opened on the day before A's delete arrived, and the sync that brought the
    // delete removed the day while the editor was open. Save with nothing changed is still no change, so
    // the day stays deleted. Found by the notes property in CI (seed 480481880).
    it("row 75: an untouched save from an editor opened before the other phone's delete arrived leaves the day deleted", async () => {
        phones = twoPhones();
        await switchNotes(phones.A, true);
        await save(phones.A, day, 'B', 'first');
        await syncUntilQuiet(phones);
        const opened = await phones.B.mood.getEntry(day);
        tick();
        await phones.A.mood.deleteEntry(day);
        await settle();
        await syncUntilQuiet(phones);
        expect(await phones.B.mood.getEntry(day)).toBeFalsy();
        tick();
        await phones.B.mood.upsertEntry({ date: day, mood: opened.mood, note: opened.note, baseMood: opened.mood, baseNote: opened.note });
        await settle();
        await syncUntilQuiet(phones);
        expect({ A: await phoneView(phones.A), B: await phoneView(phones.B), cloud: cloudView() })
            .toEqual({ A: {}, B: {}, cloud: {} });
    });

    // Row 75: the same editor, but A changed the grade before deleting, and B writes a note. The note is
    // newer than the delete, so the day comes back with it, and with A's grade, which the delete carried:
    // B left the grade as the editor showed it.
    it("row 75: a note saved from an editor opened before the other phone's grade and delete arrived brings the day back with that grade", async () => {
        phones = twoPhones();
        await switchNotes(phones.A, true);
        await save(phones.A, day, 'B', 'first');
        await syncUntilQuiet(phones);
        const opened = await phones.B.mood.getEntry(day);
        await save(phones.A, day, 'D', 'first');
        tick();
        await phones.A.mood.deleteEntry(day);
        await settle();
        await syncUntilQuiet(phones);
        expect(await phones.B.mood.getEntry(day)).toBeFalsy();
        tick();
        await phones.B.mood.upsertEntry({ date: day, mood: opened.mood, note: 'from B', baseMood: opened.mood, baseNote: opened.note });
        await settle();
        await syncUntilQuiet(phones);
        const latest = { [day]: { mood: 'D', note: 'from B' } };
        expect({ A: await phoneView(phones.A), B: await phoneView(phones.B), cloud: cloudView() })
            .toEqual({ A: latest, B: latest, cloud: latest });
    });

    // Row 80: A's editor opened on an empty day, and a pull brought B's grade while it was open. The
    // person picks that same grade and saves. It is their choice as of now, so it outlasts B's delete,
    // made before the save and uploaded after it. Found by the note-switching property (seed -462141446).
    it("row 80: a grade picked in an editor opened on an empty day stays when a pull brought the same grade", async () => {
        phones = twoPhones();
        await switchNotes(phones.A, true);
        await save(phones.B, day, 'C', '');
        await sync(phones.B);
        tick();
        await phones.B.mood.deleteEntry(day);
        await settle();
        const opened = await editorOpens(phones.A, day);
        expect(opened.mood).toBeNull();
        await sync(phones.A);
        expect(await phones.A.mood.getEntry(day)).toMatchObject({ mood: 'C' });
        tick();
        await phones.A.mood.upsertEntry({ date: day, mood: 'C', note: '', baseMood: opened.mood, baseNote: opened.note });
        await settle();
        await syncUntilQuiet(phones);
        const latest = { [day]: { mood: 'C', note: '' } };
        expect({ A: await phoneView(phones.A), B: await phoneView(phones.B), cloud: cloudView() })
            .toEqual({ A: latest, B: latest, cloud: latest });
    });

    // Row 51, in the database: an older note that lands after a newer one leaves the newer one, even
    // once the phone holding the newer one has signed out and can't upload it again.
    it("an older note uploaded after the other phone's newer one leaves the newer one in the cloud", async () => {
        phones = twoPhones();
        await switchNotes(phones.A, true);
        await syncUntilQuiet(phones);
        await save(phones.B, day, 'C', 'mine');
        // B reads before A uploads its later note, and B's upload lands after A's.
        let releaseB;
        const aUploaded = new Promise((resolve) => (releaseB = resolve));
        mockCloud.setRequestGate(async (r) => {
            if (r.from === 'B' && r.op === 'upsert' && r.table === 'mood_entries')
                await aUploaded;
        });
        tick();
        const bSyncing = phones.B.engine.runSyncCycle(SESSION);
        await settle();
        await save(phones.A, day, 'B', 'from A');
        await sync(phones.A);
        releaseB();
        await bSyncing;
        mockCloud.setRequestGate(null);
        await phones.A.signOut();
        await phones.A.signIn();
        await syncUntilQuiet(phones);
        const latest = { [day]: { mood: 'B', note: 'from A' } };
        expect({ A: await phoneView(phones.A), B: await phoneView(phones.B), cloud: notesInCloud() })
            .toEqual({ A: latest, B: latest, cloud: [`${day} from A`] });
    });

    // Decision 20: a removal can race with the switch being turned back on, so one phone never sees it
    // off. That phone still holds its notes with their times, and uploads any newer than the cloud's.
    it("a note another phone's removal took while this phone kept note sync on uploads again from it", async () => {
        phones = twoPhones();
        await switchNotes(phones.A, true);
        await syncUntilQuiet(phones);
        await switchNotes(phones.B, false);
        // B pulls, then its upload waits until A has uploaded a new note: B never reads it, and its
        // removal takes it from the cloud.
        let releaseB;
        const aUploaded = new Promise((resolve) => (releaseB = resolve));
        mockCloud.setRequestGate(async (r) => {
            if (r.from === 'B' && r.op === 'upsert' && r.table === 'setting_items')
                await aUploaded;
        });
        tick();
        const bSyncing = phones.B.engine.runSyncCycle(SESSION);
        await settle();
        await save(phones.A, day, 'B', 'from A');
        await sync(phones.A);
        releaseB();
        await bSyncing;
        mockCloud.setRequestGate(null);
        expect(notesInCloud()).toEqual([]);
        // B turns it back on before A hears it was off.
        await switchNotes(phones.B, true);
        await sync(phones.B);
        await syncUntilQuiet(phones);
        const latest = { [day]: { mood: 'B', note: 'from A' } };
        expect({ A: await phoneView(phones.A), B: await phoneView(phones.B), cloud: notesInCloud() })
            .toEqual({ A: latest, B: latest, cloud: [`${day} from A`] });
    });

    it('a phone that learns in a pull that note sync was turned off uploads none of its notes', async () => {
        phones = twoPhones();
        await switchNotes(phones.A, true);
        await syncUntilQuiet(phones);
        await switchNotes(phones.B, false);
        await sync(phones.B);
        const sent = [];
        mockCloud.setWriteObserver(({ table, rows, from }) => {
            if (table === 'mood_entries' && from === 'A')
                sent.push(...rows.filter((row) => row.note).map((row) => row.note));
        });
        try {
            await save(phones.A, day, 'B', 'written after');
            await syncUntilQuiet(phones);
        }
        finally {
            mockCloud.setWriteObserver(null);
        }
        expect({ sent, cloud: notesInCloud(), AOn: await notesOn(phones.A) }).toEqual({ sent: [], cloud: [], AOn: false });
    });
});

/**
 * Runs `action` on a phone whose clock reads `offset` ms from the real time, as a phone whose time
 * was set by hand does. The clock reads the real time again afterwards.
 */
async function withClockOffset(offset, action) {
    clock += offset;
    try {
        return await action();
    }
    finally {
        clock -= offset;
        jest.setSystemTime(clock);
    }
}

describe('two phones, one account: a phone clock set wrong', () => {
    // A change orders by the time the phone stamps on it. A phone whose clock runs behind stamped its
    // change before the change it had just pulled, so the next sync undid the person's latest choice.
    // B's clock runs behind for its syncs as well as its changes.
    const BEHIND = -60 * 60 * 1000;
    const day = DATES[0];
    beforeEach(() => {
        clockOffsets.set('B', BEHIND);
    });

    it("a grade picked on a phone whose clock runs an hour behind, after it got the other phone's grade, stays", async () => {
        phones = createPhones();
        await save(phones.A, day, 'C', '');
        await syncUntilQuiet(phones);
        // Two hours later A changes the day, so the day's first save can't stand in for the change's time.
        clock += 2 * 60 * 60 * 1000;
        await save(phones.A, day, 'B', 'slept well');
        await syncUntilQuiet(phones);
        expect(await phoneView(phones.B)).toEqual({ [day]: { mood: 'B', note: 'slept well' } });
        await withClockOffset(BEHIND, () => save(phones.B, day, 'D', 'long day'));
        await syncUntilQuiet(phones);
        const latest = { [day]: { mood: 'D', note: 'long day' } };
        expect({ A: await phoneView(phones.A), B: await phoneView(phones.B), cloud: cloudView() })
            .toEqual({ A: latest, B: latest, cloud: latest });
    });

    it("a day deleted on a phone whose clock runs behind, after it got the other phone's save, stays deleted", async () => {
        phones = createPhones();
        await save(phones.A, day, 'B', '');
        await syncUntilQuiet(phones);
        await withClockOffset(BEHIND, async () => {
            tick();
            await phones.B.mood.deleteEntry(day);
            await settle();
        });
        await syncUntilQuiet(phones);
        expect({ A: await phoneView(phones.A), B: await phoneView(phones.B), cloud: cloudView() })
            .toEqual({ A: {}, B: {}, cloud: {} });
    });

    it("Sync journal notes turned off on a phone whose clock runs behind, after it got the other phone's on, stays off", async () => {
        phones = { A: createDevice('A', { notesOn: 'settings' }), B: createDevice('B', { notesOn: 'settings' }) };
        tick();
        await phones.A.journalNotes.setSyncJournalNotes(true);
        await settle();
        await syncUntilQuiet(phones);
        expect((await phones.B.settings.getSettings()).syncJournalNotes).toBe(true);
        await withClockOffset(BEHIND, async () => {
            tick();
            await phones.B.journalNotes.setSyncJournalNotes(false);
            await settle();
        });
        await syncUntilQuiet(phones);
        await save(phones.B, day, 'B', 'private words');
        await syncUntilQuiet(phones);
        const notesInCloud = (mockCloud.tables.mood_entries ?? []).filter((row) => row.note).map((row) => row.note);
        expect({ A: (await phones.A.settings.getSettings()).syncJournalNotes, B: (await phones.B.settings.getSettings()).syncJournalNotes, cloud: notesInCloud })
            .toEqual({ A: false, B: false, cloud: [] });
    });

    it("a check-off cleared on a phone whose clock runs behind, after it got the other phone's check, stays cleared", async () => {
        phones = createPhones();
        const [habitId] = HABITS;
        tick();
        await phones.A.habits.setHabitChecked(day, habitId, true);
        await settle();
        await syncUntilQuiet(phones);
        expect(await phones.B.habits.getHabitSelectionsForDate(day)).toContain(habitId);
        await withClockOffset(BEHIND, async () => {
            tick();
            await phones.B.habits.setHabitChecked(day, habitId, false);
            await settle();
        });
        await syncUntilQuiet(phones);
        const checked = async (phone) => (await phone.habits.getHabitSelectionsForDate(day)).includes(habitId);
        expect({ A: await checked(phones.A), B: await checked(phones.B) }).toEqual({ A: false, B: false });
    });

    it("a goal paused on a phone whose clock runs behind, after it got the other phone's goal, stays paused", async () => {
        phones = createPhones();
        tick();
        await phones.A.goals.createGoal({ type: 'habit', title: 'Run', progress: { currentValue: 0, targetValue: 1000, unit: '', frequency: 'daily' }, durationDays: 7 });
        await settle();
        const id = (await phones.A.goals.getGoals())[0].id;
        await syncUntilQuiet(phones);
        await withClockOffset(BEHIND, async () => {
            tick();
            await phones.B.goals.archiveGoal(id);
            await settle();
        });
        await syncUntilQuiet(phones);
        for (const phone of [phones.A, phones.B])
            expect({ phone: phone.name, status: (await phone.goals.getGoalById(id))?.status }).toEqual({ phone: phone.name, status: 'archived' });
    });

    it("a reminder deleted on a phone whose clock runs behind, after it got the other phone's reminder, stays deleted", async () => {
        phones = createPhones();
        tick();
        await phones.A.reminders.addTaskForDate(day, 'Call the bank');
        await settle();
        await syncUntilQuiet(phones);
        const [item] = await phones.B.reminders.getTasksForDate(day);
        expect(item).toMatchObject({ title: 'Call the bank' });
        await withClockOffset(BEHIND, async () => {
            tick();
            await phones.B.reminders.deleteTaskForDate(day, item.id);
            await settle();
        });
        await syncUntilQuiet(phones);
        expect({ A: await phones.A.reminders.getTasksForDate(day), B: await phones.B.reminders.getTasksForDate(day) }).toEqual({ A: [], B: [] });
    });

    // Each kind of change on B, an hour behind, made after B got A's change of the same thing.
    const goal = { id: 'goal-run', type: 'habit', title: 'Run', progress: { currentValue: 0, targetValue: 1000, unit: '', frequency: 'daily' }, durationDays: null };
    const seedGoal = (phone) => phone.goals.upsertGoal(goal);
    const seedReminders = async (phone) => {
        await phone.reminders.addTaskForDate(day, 'First');
        tick();
        await phone.reminders.addTaskForDate(day, 'Second');
    };
    const rename = async (phone, title) => phone.goals.upsertGoal({ ...(await phone.goals.getGoalById(goal.id)), title });
    const item = async (phone, title) => (await phone.reminders.getTasksForDate(day)).find((i) => i.title === title);
    const order = async (phone, titles) => phone.reminders.reorderOpenTasksForDate(day, await Promise.all(titles.map(async (title) => (await item(phone, title)).id)));
    it.each([
        { what: 'a habit tracked again', seed: null, a: (p) => p.tracked.setHabitTracked(HABITS[0], false), b: (p) => p.tracked.setHabitTracked(HABITS[0], true), read: async (p) => (await p.tracked.getTrackedHabitIds()).includes(HABITS[0]), want: true },
        { what: "a goal's new name", seed: seedGoal, a: (p) => rename(p, 'Run 5k'), b: (p) => rename(p, 'Walk'), read: async (p) => (await p.goals.getGoalById(goal.id))?.title, want: 'Walk' },
        { what: 'a day logged on a goal', seed: seedGoal, a: (p) => p.goals.addGoalProgress(goal.id, day, 1), b: (p) => p.goals.addGoalProgress(goal.id, day, 3), read: async (p) => (await p.goals.getGoalById(goal.id))?.history.find((h) => h.date === day)?.value, want: 3 },
        { what: 'a goal deleted', seed: seedGoal, a: (p) => rename(p, 'Run 5k'), b: (p) => p.goals.deleteGoal(goal.id), read: async (p) => (await p.goals.getGoalById(goal.id))?.title ?? null, want: null },
        { what: 'a reminder marked open again', seed: seedReminders, a: async (p) => p.reminders.setTaskDoneForDate(day, (await item(p, 'First')).id, true), b: async (p) => p.reminders.setTaskDoneForDate(day, (await item(p, 'First')).id, false), read: async (p) => (await item(p, 'First'))?.done, want: false },
        { what: "a reminder's time", seed: seedReminders, a: async (p) => p.reminders.setTaskReminderForDate(day, (await item(p, 'First')).id, 540), b: async (p) => p.reminders.setTaskReminderForDate(day, (await item(p, 'First')).id, 1200), read: async (p) => (await item(p, 'First'))?.reminderMinutes, want: 1200 },
        { what: "the day's reminders put back in order", seed: seedReminders, a: (p) => order(p, ['Second', 'First']), b: (p) => order(p, ['First', 'Second']), read: async (p) => (await p.reminders.getTasksForDate(day)).map((i) => i.title), want: ['First', 'Second'] },
    ])("$what on a phone whose clock runs behind, after it got the other phone's change, stays", async ({ seed, a, b, read, want }) => {
        phones = createPhones();
        if (seed) {
            tick();
            await seed(phones.A);
            await settle();
        }
        await syncUntilQuiet(phones);
        tick();
        await a(phones.A);
        await settle();
        await syncUntilQuiet(phones);
        await withClockOffset(BEHIND, async () => {
            tick();
            await b(phones.B);
            await settle();
        });
        await syncUntilQuiet(phones);
        expect({ A: await read(phones.A), B: await read(phones.B) }).toEqual({ A: want, B: want });
    });

    // A pull lets goals from the cloud in only if the phone changed none since the pull began. A pull
    // that began at the clock's time, behind a change time the phone took in from a clock a day ahead,
    // found every later change of the phone's own newer and let no goal in again.
    it("a goal changed on the other phone still arrives after this phone took in a time from a clock a day ahead", async () => {
        phones = createPhones();
        clockOffsets.delete('B');
        tick();
        await seedGoal(phones.A);
        await settle();
        await syncUntilQuiet(phones);
        clockOffsets.set('A', 24 * 60 * 60 * 1000);
        await withClockOffset(clockOffsets.get('A'), async () => {
            tick();
            await rename(phones.A, 'Run 5k');
            await settle();
        });
        await syncUntilQuiet(phones);
        tick();
        await phones.B.goals.setGoalLength(goal.id, 30);
        await settle();
        await syncUntilQuiet(phones);
        // A's clock is set right, and A renames the goal again.
        clockOffsets.delete('A');
        tick();
        await rename(phones.A, 'Walk');
        await settle();
        await syncUntilQuiet(phones);
        for (const phone of [phones.A, phones.B])
            expect({ phone: phone.name, goal: await phone.goals.getGoalById(goal.id) }).toMatchObject({ phone: phone.name, goal: { title: 'Walk', durationDays: 30 } });
    });

    // Design §8: what a phone made before its first sign-in uploads as changed now, so it wins over the
    // account's. A phone whose clock runs behind gave it an earlier time than the account's change.
    it('a check-off made before the first sign-in, on a phone whose clock runs behind, wins over the account\'s earlier clear', async () => {
        phones = { A: createDevice('A', { notesOn: true }), B: createDevice('B', { notesOn: true, signedIn: false }) };
        const [habitId] = HABITS;
        await withClockOffset(BEHIND, async () => {
            tick();
            await phones.B.habits.setHabitChecked(day, habitId, true);
            await settle();
        });
        for (const checked of [true, false]) {
            tick();
            await phones.A.habits.setHabitChecked(day, habitId, checked);
            await settle();
        }
        tick();
        await phones.A.tracked.setHabitTracked(habitId, false);
        await settle();
        await syncUntilQuiet(phones);
        await withClockOffset(BEHIND, async () => {
            tick();
            await phones.B.signIn();
            await settle();
        });
        await syncUntilQuiet(phones);
        for (const phone of [phones.A, phones.B]) {
            expect({ phone: phone.name, checked: (await phone.habits.getHabitSelectionsForDate(day)).includes(habitId), tracked: (await phone.tracked.getTrackedHabitIds()).includes(habitId) })
                .toEqual({ phone: phone.name, checked: true, tracked: true });
        }
    });

    // Row 87: the auth client judges a token's expiry by the phone's clock, so B, an hour behind, keeps
    // sending a token the server has expired, and every sync failed until B's clock caught up.
    it('a phone whose access token the server expired gets a new one and keeps syncing', async () => {
        phones = createPhones();
        await syncUntilQuiet(phones);
        mockCloud.loginExpired.add('B');
        await withClockOffset(BEHIND, () => save(phones.B, day, 'D', 'long day'));
        await syncUntilQuiet(phones);
        expect(mockCloud.loginExpired.has('B')).toBe(false);
        const latest = { [day]: { mood: 'D', note: 'long day' } };
        expect({ A: await phoneView(phones.A), B: await phoneView(phones.B), cloud: cloudView() })
            .toEqual({ A: latest, B: latest, cloud: latest });
    });

    // The same phone: its clock ran a day ahead for one change, then was set right. Its later change
    // stamped an earlier time than its own earlier change, which the cloud kept, and the next pull
    // brought that back over the person's latest choice.
    it('a check-off cleared after a phone clock set a day ahead was set right stays cleared', async () => {
        phones = createPhones();
        const [habitId] = HABITS;
        clockOffsets.set('A', 24 * 60 * 60 * 1000);
        await withClockOffset(clockOffsets.get('A'), async () => {
            tick();
            await phones.A.habits.setHabitChecked(day, habitId, true);
            await settle();
        });
        await syncUntilQuiet(phones);
        // A's clock is set right.
        clockOffsets.delete('A');
        tick();
        await phones.A.habits.setHabitChecked(day, habitId, false);
        await settle();
        await syncUntilQuiet(phones);
        const checked = async (phone) => (await phone.habits.getHabitSelectionsForDate(day)).includes(habitId);
        expect({ A: await checked(phones.A), B: await checked(phones.B) }).toEqual({ A: false, B: false });
    });
});

const device = fc.constantFrom('A', 'B');
const date = fc.constantFrom(...DATES);
/** The next read or write of a table fails, as on a dropped connection. Each property mixes these in. */
const fault = fc.record({
    type: fc.constant('fault'),
    kind: fc.constantFrom('read', 'write'),
    table: fc.constantFrom('mood_entries', 'habit_selections', 'goals', 'goal_progress', 'reminder_items', 'setting_items'),
});
function applyFault(c) {
    if (c.type !== 'fault')
        return false;
    (c.kind === 'read' ? mockCloud.failReadOnce : mockCloud.failWriteOnce).add(c.table);
    return true;
}
/**
 * Account events, which each property mixes in (row 33). A revoked login: the phone keeps its data and
 * outbox and waits, and its person signs in again after `waitFor` of their later actions (or at the
 * end). Signing out and back in, which the person does only once Account says every change is
 * uploaded. None of them changes how any record should end.
 */
/**
 * What happens to a phone outside its screens: its login is revoked, its person signs out and in again,
 * or its app is killed and opened again.
 */
const account = fc.oneof(
    fc.record({ type: fc.constant('revoke'), device, waitFor: fc.nat(5) }),
    fc.record({ type: fc.constant('signOutAndIn'), device }),
    fc.record({ type: fc.constant('relaunch'), device }),
);
async function applyAccount(c) {
    for (const waiting of [phones.A, phones.B]) {
        if (waiting.signInAfter === 0)
            await waiting.signInAgain();
        if (waiting.signInAfter >= 0)
            waiting.signInAfter -= 1;
    }
    const phone = phones[c.device];
    if (c.type === 'revoke') {
        await phone.revoke();
        phone.signInAfter = c.waitFor;
    }
    else if (c.type === 'relaunch') {
        phones[c.device] = await relaunchDevice(phone);
    }
    else if (c.type !== 'signOutAndIn')
        return false;
    else if ((await phone.outbox.peekOutbox()).length === 0) {
        tick();
        await phone.signOut();
        tick();
        // A restore that fails partway is logged by AuthContext, and the next sync pulls the rest.
        await phone.signIn().catch(() => undefined);
    }
    await settle();
    return true;
}
const mood = fc.constantFrom(...GRADES);
const note = fc.constantFrom(...NOTES);
/**
 * What a person does: save a day, delete a day they can see, bring a phone online, save on a phone
 * while it syncs, or have both phones sync at once. The last two run under fast-check's scheduler,
 * which picks the order in which the cloud requests and the save land.
 */
const command = fc.oneof(
    fault,
    account,
    fc.record({ type: fc.constant('save'), device, date, mood, note }),
    fc.record({ type: fc.constant('delete'), device, date }),
    fc.record({ type: fc.constant('sync'), device }),
    fc.record({ type: fc.constant('saveWhileSyncing'), device, date, mood, note }),
    fc.record({ type: fc.constant('saveTwice'), device, date, mood, note, mood2: mood, note2: note }),
    fc.record({ type: fc.constant('syncBoth') }),
    fc.record({ type: fc.constant('saveUntouched'), device, date }),
    fc.record({ type: fc.constant('saveUntouchedWhileSyncing'), device, date }),
    fc.record({ type: fc.constant('saveNoteOnly'), device, date, note }),
    fc.record({ type: fc.constant('saveGradeOnly'), device, date, mood }),
    fc.record({ type: fc.constant('openEditor'), device, date }),
    fc.record({ type: fc.constant('saveEditor'), device, date, mood, note }),
);

/**
 * Row 36: two changes on one phone with no pause between them, right after its access token expired,
 * so the session has to be read from storage again. The scheduler decides when each read finishes.
 * Returns each change's time and result.
 */
async function quickTwice(phone, s, first, second) {
    phone.expireToken();
    mockSessionReadGate = (saved) => s.schedule(Promise.resolve(saved), `${phone.name} reads its session`);
    try {
        const at1 = tick();
        const result1 = await first();
        const at2 = tick();
        const result2 = await second();
        await settle();
        while (s.count() > 0) {
            await s.waitAll();
            await settle();
        }
        return [{ at: at1, result: result1 }, { at: at2, result: result2 }];
    }
    finally {
        mockSessionReadGate = null;
    }
}

/** Runs `work` with every cloud request handed to the scheduler, which decides their order. */
async function scheduled(s, work) {
    mockCloud.setRequestGate((r) => s.schedule(Promise.resolve(r), `${r.from} ${r.op} ${r.table}`));
    try {
        return await s.waitFor(work());
    }
    finally {
        mockCloud.setRequestGate(null);
    }
}

/** Runs the commands in order and returns the writes that happened, each with its time. */
async function runCommands(commands, s) {
    const writes = [];
    // Rows 54, 64, 75 and 80: an editor each phone has open on a day, with what it showed then. Syncs and
    // the other phone's changes can land while it stays open, as they can on Today or in the calendar.
    const editors = { A: new Map(), B: new Map() };
    // How many writes came before each phone's last sign-out. A write's time can run a few milliseconds
    // past the command's, so the count, not the clock, marks where a session starts.
    const session = { A: 0, B: 0 };
    for (const c of commands) {
        await checkOwnDays(writes, session);
        if (c.type === 'signOutAndIn')
            session[c.device] = writes.length;
        if (applyFault(c) || (await applyAccount(c))) {
            // A relaunch closes the phone's screens, and the editors on them.
            if (c.type === 'relaunch')
                editors[c.device].clear();
            continue;
        }
        const phone = phones[c.device];
        if (c.type === 'openEditor') {
            editors[c.device].set(c.date, await editorOpens(phone, c.date));
            continue;
        }
        if (c.type === 'saveEditor') {
            const opened = editors[c.device].get(c.date) ?? await editorOpens(phone, c.date);
            editors[c.device].delete(c.date);
            const gradeChanged = c.mood !== opened.mood;
            const noteChanged = c.note !== opened.note;
            const at = tick();
            const saved = await phone.mood.upsertEntry({ date: c.date, mood: c.mood, note: c.note, baseMood: opened.mood, baseNote: opened.note });
            await settle();
            if (gradeChanged || noteChanged) {
                // The save is the newest change anywhere, so the phone shows what it changed.
                const shown = await phone.mood.getEntry(c.date);
                expect(shown).toMatchObject({ ...(gradeChanged ? { mood: c.mood } : {}), ...(noteChanged ? { note: c.note } : {}) });
                writes.push({ type: 'save', device: c.device, date: c.date, note: c.note, at: stampedGradeTime(saved, gradeChanged, at), gradeChanged, noteChanged, mood: shown.mood });
            }
            continue;
        }
        if (c.type === 'sync') {
            await sync(phone);
        }
        else if (c.type === 'switchNotes') {
            tick();
            await phone.journalNotes.setSyncJournalNotes(c.on);
            await settle();
        }
        else if (c.type === 'syncBoth') {
            tick();
            await scheduled(s, () => Promise.all([phones.A.engine.runSyncCycle(SESSION), phones.B.engine.runSyncCycle(SESSION)]));
            await settle();
        }
        else if (c.type === 'saveWhileSyncing') {
            // The editor opens before the sync starts, and the save lands wherever the scheduler puts it,
            // so the sync can bring the other phone's newer note while it is open (row 54).
            const opened = await editorOpens(phone, c.date);
            const at = tick();
            let saved;
            await scheduled(s, () => Promise.all([
                phone.engine.runSyncCycle(SESSION),
                s.schedule(Promise.resolve(), `${c.device} saves ${c.date}`)
                    .then(async () => (saved = await phone.mood.upsertEntry({ date: c.date, mood: c.mood, note: c.note, baseMood: opened.mood, baseNote: opened.note }))),
            ]));
            await settle();
            const gradeChanged = c.mood !== opened.mood;
            const noteChanged = c.note !== opened.note;
            if (gradeChanged || noteChanged) {
                // Rows 8, 39 and 64: the save is the newest write anywhere, so the phone must still show
                // what it changed. A part it left alone shows what the phone held when the save landed,
                // which a sync may have brought while the editor was open.
                const shown = await phone.mood.getEntry(c.date);
                expect(shown).toMatchObject({ ...(gradeChanged ? { mood: c.mood } : {}), ...(noteChanged ? { note: c.note } : {}) });
                writes.push({ ...c, type: 'save', at: stampedGradeTime(saved, gradeChanged, at), gradeChanged, noteChanged, mood: shown.mood });
            }
        }
        else if (c.type === 'save') {
            const done = await save(phone, c.date, c.mood, c.note);
            if (done.gradeChanged || done.noteChanged)
                writes.push({ ...c, ...done });
        }
        else if (c.type === 'saveNoteOnly' || c.type === 'saveGradeOnly') {
            // Row 71: the person changes one part of a day the phone shows and leaves the other as the
            // editor opened it. Most journaling is a note added to a day already graded.
            const opened = await editorOpens(phone, c.date);
            if (opened.mood) {
                const change = c.type === 'saveNoteOnly' ? { mood: opened.mood, note: c.note } : { mood: c.mood, note: opened.note };
                const done = await save(phone, c.date, change.mood, change.note);
                if (done.gradeChanged || done.noteChanged)
                    writes.push({ type: 'save', device: c.device, date: c.date, note: change.note, ...done });
            }
        }
        else if (c.type === 'saveUntouched' || c.type === 'saveUntouchedWhileSyncing') {
            // Row 64: the editor opens on what this phone holds, and Save is tapped with nothing changed.
            // That changes nothing, so it is no write, and every day must still end as its changes left it.
            // In the second kind a sync runs while the editor is open and can bring the other phone's newer
            // grade or note.
            const opened = await phone.mood.getEntry(c.date);
            if (opened) {
                const untouched = { date: c.date, mood: opened.mood, note: opened.note ?? '', baseMood: opened.mood, baseNote: opened.note ?? '' };
                tick();
                if (c.type === 'saveUntouched')
                    await phone.mood.upsertEntry(untouched);
                else
                    await scheduled(s, () => Promise.all([
                        phone.engine.runSyncCycle(SESSION),
                        s.schedule(Promise.resolve(), `${c.device} saves ${c.date} untouched`).then(() => phone.mood.upsertEntry(untouched)),
                    ]));
                await settle();
            }
        }
        else if (c.type === 'saveTwice') {
            // One editor saves twice: the second save starts from the first one's text.
            const opened = await editorOpens(phone, c.date);
            const [first, second] = await quickTwice(phone, s, () => phone.mood.upsertEntry({ date: c.date, mood: c.mood, note: c.note, baseMood: opened.mood, baseNote: opened.note }), () => phone.mood.upsertEntry({ date: c.date, mood: c.mood2, note: c.note2, baseMood: c.mood, baseNote: c.note }));
            // Nothing else writes the day between the two, so each leaves the grade it changed, or the held one.
            let held = opened.mood;
            for (const change of [
                { mood: c.mood, note: c.note, at: stampedGradeTime(first.result, c.mood !== opened.mood, first.at), gradeChanged: c.mood !== opened.mood, noteChanged: c.note !== opened.note },
                { mood: c.mood2, note: c.note2, at: stampedGradeTime(second.result, c.mood2 !== c.mood, second.at), gradeChanged: c.mood2 !== c.mood, noteChanged: c.note2 !== c.note },
            ]) {
                if (!change.gradeChanged && !change.noteChanged)
                    continue;
                held = change.gradeChanged ? change.mood : held;
                writes.push({ type: 'save', device: c.device, date: c.date, ...change, mood: held });
            }
        }
        else if (await phone.mood.getEntry(c.date)) {
            const at = tick();
            await phone.mood.deleteEntry(c.date);
            await settle();
            writes.push({ ...c, at });
        }
    }
    await checkOwnDays(writes, session);
    return writes;
}

/**
 * Read your writes for days, part by part, until the phone signs out: the phone that made a day's newest
 * change shows it. A delete shows as no day. A grade, or a note, shows when that phone also made that
 * part's newest change; a delete clears the note. A pull that undoes one fails at once, even when a
 * later sync brings it back.
 */
async function checkOwnDays(writes, session) {
    const byDate = new Map();
    writes.forEach((w, index) => byDate.set(w.date, [...(byDate.get(w.date) ?? []), { ...w, index }]));
    for (const [date, ws] of byDate) {
        const last = ws[ws.length - 1];
        const phone = last.device;
        if (last.index < session[phone])
            continue;
        const held = await phones[phone].mood.getEntry(date);
        if (last.type === 'delete') {
            expect({ phone, date, held: held ?? null }).toEqual({ phone, date, held: null });
            continue;
        }
        const own = (w) => w?.device === phone && w.index >= session[phone];
        const grade = ws.findLast((w) => w.type !== 'delete' && w.gradeChanged);
        const note = ws.findLast((w) => w.type === 'delete' || w.noteChanged);
        const want = {
            ...(own(grade) ? { mood: grade.mood } : {}),
            ...(own(note) ? { note: note.type === 'delete' ? '' : note.note } : {}),
        };
        const shown = Object.fromEntries(Object.keys(want).map((part) => [part, held?.[part] ?? (part === 'note' ? '' : null)]));
        expect({ phone, date, ...shown }).toEqual({ phone, date, ...want });
    }
}

/**
 * Each day as its writes left it (decision 20, row 71): the grade of its last save that changed the
 * grade, and the note of its last save that changed the note. A delete removes the day and clears its
 * note as of the delete. A later save brings the day back, with the newest grade any save chose. Writes
 * come in time order.
 */
function lastChanges(writes) {
    const days = {};
    for (const w of writes) {
        const day = days[w.date] ?? { live: false, mood: null, note: '' };
        if (w.type === 'delete')
            days[w.date] = { ...day, live: false, note: '' };
        else
            days[w.date] = { live: true, mood: w.gradeChanged ? w.mood : day.mood, note: w.noteChanged ? w.note : day.note };
    }
    const view = {};
    for (const [date, day] of Object.entries(days)) {
        if (day.live)
            view[date] = { mood: day.mood, note: day.note };
    }
    return view;
}

/**
 * When each day's grade last changed, for the days that end live: the time of its last save that
 * changed the grade, whatever deletes came between (row 71). A grade with the right value and the
 * wrong time loses to an older one the next time the phones disagree.
 */
function gradeTimes(writes) {
    const days = {};
    for (const w of writes) {
        const day = days[w.date] ?? { live: false, at: null };
        days[w.date] = w.type === 'delete' ? { ...day, live: false } : { live: true, at: w.gradeChanged ? w.at : day.at };
    }
    return Object.fromEntries(Object.entries(days).filter(([, day]) => day.live).map(([date, day]) => [date, day.at]));
}

async function phoneGradeTimes(device) {
    return Object.fromEntries(Object.entries(await device.mood.getAllEntries()).map(([date, entry]) => [date, entry.moodAt]));
}

function cloudGradeTimes() {
    return Object.fromEntries((mockCloud.tables.mood_entries ?? []).filter((row) => row.user_id === USER.id && !row.deleted_at).map((row) => [row.date, row.mood_at_ms]));
}

/**
 * A run's commands, on all three dates or crowded onto the first. Conflicts between the phones happen
 * on a shared day, and one date makes every change land on the same one.
 */
function commandsInScope(arbitrary) {
    return fc.tuple(fc.array(arbitrary, { maxLength: 10 }), fc.constantFrom(1, DATES.length))
        .map(([commands, scope]) => commands.map((c) => (c.date ? { ...c, date: DATES[DATES.indexOf(c.date) % scope] } : c)));
}

/** One fresh pair of phones and an empty cloud per generated run. */
function property(notesOn, check) {
    return fc.asyncProperty(commandsInScope(command), fc.scheduler(), async (commands, s) => {
        clock = START;
        jest.setSystemTime(clock);
        phones = createPhones({ notesOn });
        // Row 37: tiny pages, so every read pages under every interleaving.
        mockCloud.limits.maxRows = 2;
        try {
            // The first day starts on both phones, so a run's first command can change a day the other
            // phone holds, which most conflicts need (row 71).
            const seeded = await save(phones.A, DATES[0], 'B', 'slept well');
            await syncUntilQuiet(phones);
            const writes = [{ type: 'save', device: 'A', date: DATES[0], note: 'slept well', ...seeded }, ...(await runCommands(commands, s))];
            await syncUntilQuiet(phones);
            await check(lastChanges(writes));
            const times = gradeTimes(writes);
            expect(await phoneGradeTimes(phones.A)).toEqual(times);
            expect(await phoneGradeTimes(phones.B)).toEqual(times);
            expect(cloudGradeTimes()).toEqual(times);
            expect(await phones.A.outbox.peekOutbox()).toEqual([]);
            expect(await phones.B.outbox.peekOutbox()).toEqual([]);
        }
        finally {
            teardown(phones);
            phones = null;
        }
    });
}

describe('two phones, one account: properties', () => {
    beforeAll(() => {
        jest.spyOn(console, 'log').mockImplementation(() => { });
    });
    afterAll(() => {
        console.log.mockRestore();
    });

    it('with notes syncing, every day ends as its last change left it, on both phones and in the cloud', async () => {
        await fc.assert(property(true, async (expected) => {
            expect(await phoneView(phones.A)).toEqual(expected);
            expect(await phoneView(phones.B)).toEqual(expected);
            expect(cloudView()).toEqual(expected);
        }), { numRuns: RUNS, ...REPLAY });
    }, RUN_TIMEOUT);

    // Decision 20 (rows 51, 52, 53): Sync journal notes is the account's choice, turned on or off from
    // either phone at any time. A note leaves a phone only while its switch reads on, and once note sync
    // is on and the phones settle, every day ends as its writes left it, notes included, on both phones
    // and in the cloud. Signing out is left out: a phone that signs out while note sync is off deletes
    // the notes only it holds, as the sign-out alert says.
    it('with note sync turned on and off from either phone, every day ends as its writes left it once it is on', async () => {
        const notesCommand = fc.oneof(
            fault,
            fc.record({ type: fc.constant('save'), device, date, mood, note }),
            fc.record({ type: fc.constant('delete'), device, date }),
            fc.record({ type: fc.constant('sync'), device }),
            fc.record({ type: fc.constant('saveWhileSyncing'), device, date, mood, note }),
            fc.record({ type: fc.constant('saveTwice'), device, date, mood, note, mood2: mood, note2: note }),
            fc.record({ type: fc.constant('syncBoth') }),
            fc.record({ type: fc.constant('switchNotes'), device, on: fc.boolean() }),
            fc.record({ type: fc.constant('saveUntouched'), device, date }),
            fc.record({ type: fc.constant('saveUntouchedWhileSyncing'), device, date }),
            fc.record({ type: fc.constant('saveNoteOnly'), device, date, note }),
            fc.record({ type: fc.constant('saveGradeOnly'), device, date, mood }),
        );
        await fc.assert(fc.asyncProperty(fc.array(notesCommand, { maxLength: 10 }), fc.constantFrom('A', 'B'), fc.scheduler(), async (commands, last, s) => {
            clock = START;
            jest.setSystemTime(clock);
            phones = { A: createDevice('A', { notesOn: 'settings' }), B: createDevice('B', { notesOn: 'settings' }) };
            mockCloud.limits.maxRows = 2;
            const sentWithSyncOff = [];
            mockCloud.setWriteObserver(({ table, rows, from }) => {
                if (table !== 'mood_entries' || phones[from].settings.peekSettingsCache()?.syncJournalNotes === true)
                    return;
                for (const row of rows) {
                    if (row.note && !row.deleted_at)
                        sentWithSyncOff.push({ from, date: row.date, note: row.note });
                }
            });
            try {
                const writes = await runCommands(commands, s);
                // The person turns note sync on from one phone, as a new choice: if that phone still
                // shows it on, they turn it off and on again.
                for (const on of (await notesOnPhone(phones[last])) ? [false, true] : [true]) {
                    tick();
                    await phones[last].journalNotes.setSyncJournalNotes(on);
                    await settle();
                }
                await syncUntilQuiet(phones);
                expect(sentWithSyncOff).toEqual([]);
                const expected = lastChanges(writes);
                expect(await phoneView(phones.A)).toEqual(expected);
                expect(await phoneView(phones.B)).toEqual(expected);
                expect(cloudView()).toEqual(expected);
            }
            finally {
                mockCloud.setWriteObserver(null);
                teardown(phones);
                phones = null;
            }
        }), { numRuns: RUNS, ...REPLAY });
    }, RUN_TIMEOUT);

    it('with notes not syncing, grades still converge and no note reaches the cloud', async () => {
        await fc.assert(property(false, async (expected) => {
            const grades = gradesOnly(expected);
            expect(gradesOnly(await phoneView(phones.A))).toEqual(grades);
            expect(gradesOnly(await phoneView(phones.B))).toEqual(grades);
            expect(gradesOnly(cloudView())).toEqual(grades);
            expect((mockCloud.tables.mood_entries ?? []).filter((row) => row.note)).toEqual([]);
        }), { numRuns: RUNS, ...REPLAY });
    }, RUN_TIMEOUT);
});

/** Turning Sync journal notes on or off, changing the appearance, saving a day with a note, and syncs. */
const settingsCommand = fc.oneof(
    fault,
    fc.record({ type: fc.constant('notes'), device, on: fc.boolean() }),
    fc.record({ type: fc.constant('appearance'), device, mode: fc.constantFrom('system', 'light', 'dark') }),
    fc.record({ type: fc.constant('save'), device, date, mood }),
    fc.record({ type: fc.constant('sync'), device }),
    fc.record({ type: fc.constant('syncBoth') }),
);

/** Runs the settings commands and returns every change of the notes choice and of the appearance. */
/**
 * Session guarantees (Terry et al., 1994) for shared settings: a phone shows its own change with that
 * change's time (read your writes), and the time it holds for a setting never goes back (monotonic
 * reads). A pull that takes an older value, or a change that keeps no time, breaks one of them even
 * when the phones agree at the end.
 */
async function checkSettingsSessions(seen, wrote) {
    for (const name of ['A', 'B']) {
        const { times } = await phones[name].settings.getSharedSettingsWithTimes();
        for (const [key, at] of Object.entries({ ...seen[name], ...(wrote?.device === name ? { [wrote.key]: wrote.at } : {}) }))
            expect({ phone: name, key, at: times[key] >= at }).toEqual({ phone: name, key, at: true });
        seen[name] = { ...times };
    }
}

async function runSettingsCommands(commands, s) {
    const choices = [];
    const appearances = [];
    const seen = { A: {}, B: {} };
    let n = 0;
    for (const c of commands) {
        if (applyFault(c))
            continue;
        const phone = phones[c.device];
        if (c.type === 'sync') {
            await sync(phone);
            await checkSettingsSessions(seen);
            continue;
        }
        if (c.type === 'syncBoth') {
            tick();
            await scheduled(s, () => Promise.all([phones.A.engine.runSyncCycle(SESSION), phones.B.engine.runSyncCycle(SESSION)]));
            await settle();
            await checkSettingsSessions(seen);
            continue;
        }
        const at = tick();
        let wrote = null;
        if (c.type === 'notes') {
            // Choosing what the phone already shows changes nothing, as for the appearance.
            if ((await phone.settings.getSettings()).syncJournalNotes !== c.on)
                choices.push({ on: c.on, at });
            await phone.journalNotes.setSyncJournalNotes(c.on);
        }
        else if (c.type === 'appearance') {
            // Choosing the appearance the phone already shows changes nothing, as the app intends.
            if ((await phone.settings.getSettings()).appearance !== c.mode) {
                appearances.push({ mode: c.mode, at });
                wrote = { device: c.device, key: 'appearance', at };
            }
            await phone.settings.setAppearancePreference(c.mode);
        }
        else {
            await phone.mood.upsertEntry({ date: c.date, mood: c.mood, note: `${c.device} note ${(n += 1)}` });
        }
        await settle();
        await checkSettingsSessions(seen, wrote);
    }
    return { choices, appearances };
}

/** One fresh pair of phones running the settings commands. */
function settingsProperty(check) {
    return fc.asyncProperty(fc.array(settingsCommand, { maxLength: 10 }), fc.scheduler(), async (commands, s) => {
        clock = START;
        jest.setSystemTime(clock);
        phones = { A: createDevice('A', { notesOn: 'settings' }), B: createDevice('B', { notesOn: 'settings' }) };
        mockCloud.limits.maxRows = 2;
        const leaks = [];
        mockCloud.setWriteObserver(({ table, rows, from }) => {
            if (table !== 'mood_entries')
                return;
            for (const row of rows) {
                if (row.note && phones[from].settings.peekSettingsCache()?.syncJournalNotes !== true)
                    leaks.push({ from, date: row.date, note: row.note });
            }
        });
        try {
            const result = await runSettingsCommands(commands, s);
            await syncUntilQuiet(phones);
            await check({ ...result, leaks });
        }
        finally {
            mockCloud.setWriteObserver(null);
            teardown(phones);
            phones = null;
        }
    });
}

const notesOnPhone = async (phone) => (await phone.settings.getSettings()).syncJournalNotes;

describe('two phones, one account: settings', () => {
    beforeAll(() => {
        jest.spyOn(console, 'log').mockImplementation(() => { });
    });
    afterAll(() => {
        console.log.mockRestore();
    });

    // Row 47: the other phone's older settings turned this phone's Sync journal notes back on. The note
    // choice is now the account's and keeps the time it changed (decision 20), so both phones end with
    // the last choice. A note reaches the cloud only from a phone whose switch reads on, and once the
    // last choice is off, the cloud holds no note.
    it('row 47: both phones end with the last note choice, and a note leaves only a phone whose switch is on', async () => {
        await fc.assert(settingsProperty(async ({ choices, leaks }) => {
            expect(leaks).toEqual([]);
            const on = choices.at(-1)?.on ?? false;
            expect({ A: await notesOnPhone(phones.A), B: await notesOnPhone(phones.B) }).toEqual({ A: on, B: on });
            if (!on)
                expect((mockCloud.tables.mood_entries ?? []).filter((row) => row.note)).toEqual([]);
            // Shared settings end the same on both phones.
            expect((await phones.A.settings.getSettings()).appearance).toBe((await phones.B.settings.getSettings()).appearance);
        }), { numRuns: RUNS, ...REPLAY });
    }, RUN_TIMEOUT);

    // Row 50: settings synced as one blob stamped with the upload time, so any settings write on a phone
    // that hadn't pulled the other's newer change uploaded its older copy over it. Each shared setting
    // now syncs as a record with the time it changed. Found by this property after 14 runs.
    it('row 50: a shared setting ends as its last change, on both phones', async () => {
        await fc.assert(settingsProperty(async ({ appearances }) => {
            const last = appearances.at(-1)?.mode ?? 'system';
            expect({ A: (await phones.A.settings.getSettings()).appearance, B: (await phones.B.settings.getSettings()).appearance }).toEqual({ A: last, B: last });
        }), { numRuns: RUNS, ...REPLAY });
    }, RUN_TIMEOUT);
});

const HABITS = require('../../lib/constants/habitsCatalog').HABIT_IDS.slice(0, 2);
const habit = fc.constantFrom(...HABITS);
/**
 * Checking a habit off or clearing it, the same with syncs, and a toggle made during a sync. Row 66:
 * a screen loads a day (`look`) and a tap there (`tap`) sends what it showed, flipped, however old
 * that is by the time of the tap.
 */
const habitCommand = fc.oneof(
    fault,
    account,
    fc.record({ type: fc.constant('toggle'), device, date, habit }),
    fc.record({ type: fc.constant('sync'), device }),
    fc.record({ type: fc.constant('toggleWhileSyncing'), device, date, habit }),
    fc.record({ type: fc.constant('syncBoth') }),
    fc.record({ type: fc.constant('look'), device, date }),
    fc.record({ type: fc.constant('tap'), device, date, habit }),
    fc.record({ type: fc.constant('set'), device, date, habit, checked: fc.boolean() }),
);

const checkOff = (day, id) => `${day} ${id}`;

async function phoneCheckOffs(phone) {
    const out = [];
    for (const [day, ids] of Object.entries(await phone.habits.getHabitSelectionsRecordSnapshot())) {
        for (const id of ids)
            out.push(checkOff(day, id));
    }
    return out.sort();
}

const cloudCheckOffs = () => (mockCloud.tables.habit_selections ?? [])
    .filter((row) => row.user_id === USER.id && !row.deleted_at)
    .map((row) => checkOff(row.date, row.habit_id))
    .sort();

/**
 * Runs the habit commands and returns each change with its time and whether it left the habit
 * checked. A tap flips what its screen showed, and is the person's choice as of now even when the
 * phone already holds that state from a pull the screen hadn't shown, so every tap counts (row 78).
 */
async function runHabitCommands(commands, s) {
    const toggles = [];
    const shown = { A: new Map(), B: new Map() };
    const look = async (device, day) => {
        shown[device].set(day, new Set(await phones[device].habits.getHabitSelectionsForDate(day)));
    };
    // A sign-out ends a phone's session: what it changed before belongs to the cloud from then on.
    const session = { A: 0, B: 0 };
    for (const c of commands) {
        await checkOwnCheckOffs(toggles, session);
        if (c.type === 'signOutAndIn')
            session[c.device] = clock;
        if (applyFault(c) || (await applyAccount(c)))
            continue;
        const phone = phones[c.device];
        if (c.type === 'look') {
            await look(c.device, c.date);
        }
        else if (c.type === 'tap') {
            if (!shown[c.device].has(c.date))
                await look(c.device, c.date);
            const want = !shown[c.device].get(c.date).has(c.habit);
            const at = tick();
            const { habitIdsForDate } = await phone.habits.setHabitChecked(c.date, c.habit, want);
            await settle();
            shown[c.device].set(c.date, new Set(habitIdsForDate));
            expect(habitIdsForDate.includes(c.habit)).toBe(want);
            toggles.push({ key: checkOff(c.date, c.habit), checked: want, at, device: c.device, date: c.date, habit: c.habit });
        }
        else if (c.type === 'set') {
            // A tap on a screen that showed the other state: the two phones can write opposite values
            // for one check-off without either having synced, which a keep-newer rule must order.
            const at = tick();
            await phone.habits.setHabitChecked(c.date, c.habit, c.checked);
            await settle();
            toggles.push({ key: checkOff(c.date, c.habit), checked: c.checked, at, device: c.device, date: c.date, habit: c.habit });
        }
        else if (c.type === 'sync') {
            await sync(phone);
        }
        else if (c.type === 'syncBoth') {
            tick();
            await scheduled(s, () => Promise.all([phones.A.engine.runSyncCycle(SESSION), phones.B.engine.runSyncCycle(SESSION)]));
            await settle();
        }
        else {
            const at = tick();
            let result;
            if (c.type === 'toggle') {
                result = await phone.habits.toggleHabitForDate(c.date, c.habit);
            }
            else {
                await scheduled(s, () => Promise.all([
                    phone.engine.runSyncCycle(SESSION),
                    s.schedule(Promise.resolve(), `${c.device} toggles ${c.habit} on ${c.date}`)
                        .then(async () => (result = await phone.habits.toggleHabitForDate(c.date, c.habit))),
                ]));
            }
            await settle();
            const checked = result.habitIdsForDate.includes(c.habit);
            toggles.push({ key: checkOff(c.date, c.habit), checked, at, device: c.device, date: c.date, habit: c.habit });
            // Row 8: the toggle is the newest change anywhere, so the phone must still show it.
            expect((await phone.habits.getHabitSelectionsForDate(c.date)).includes(c.habit)).toBe(checked);
        }
    }
    await checkOwnCheckOffs(toggles, session);
    return toggles;
}

/**
 * Read your writes (Terry et al., 1994), between every step and not only once the phones agree: the
 * phone that made the newest change to a check-off anywhere shows it, until the phone signs out. A pull
 * that undoes it breaks this even when a later sync brings it back.
 */
async function checkOwnCheckOffs(toggles, session) {
    const latest = new Map(toggles.map((t) => [t.key, t]));
    for (const t of latest.values()) {
        if (t.at <= session[t.device])
            continue;
        const checked = (await phones[t.device].habits.getHabitSelectionsForDate(t.date)).includes(t.habit);
        expect({ phone: t.device, checkOff: t.key, checked }).toEqual({ phone: t.device, checkOff: t.key, checked: t.checked });
    }
}

describe('two phones, one account: habit check-offs', () => {
    beforeAll(() => {
        jest.spyOn(console, 'log').mockImplementation(() => { });
    });
    afterAll(() => {
        console.log.mockRestore();
    });

    // Row 44: habits uploaded as a whole snapshot, and push added every check-off in it that the
    // cloud lacked, so a phone that pulled a check-off earlier re-added it after the other phone
    // cleared it. Check-offs now sync as changes with tombstones (SYNC_DESIGN.md §10).
    it('row 44: every check-off ends as its last toggle left it, on both phones and in the cloud', async () => {
        await fc.assert(fc.asyncProperty(fc.array(habitCommand, { maxLength: 10 }), fc.scheduler(), async (commands, s) => {
            clock = START;
            jest.setSystemTime(clock);
            phones = createPhones();
            // Row 37: tiny pages, so every read pages under every interleaving.
            mockCloud.limits.maxRows = 2;
            try {
                const toggles = await runHabitCommands(commands, s);
                await syncUntilQuiet(phones);
                const last = new Map(toggles.map((t) => [t.key, t.checked]));
                const expected = [...last].filter(([, checked]) => checked).map(([key]) => key).sort();
                expect(await phoneCheckOffs(phones.A)).toEqual(expected);
                expect(await phoneCheckOffs(phones.B)).toEqual(expected);
                expect(cloudCheckOffs()).toEqual(expected);
                expect(await phones.A.outbox.peekOutbox()).toEqual([]);
                expect(await phones.B.outbox.peekOutbox()).toEqual([]);
            }
            finally {
                teardown(phones);
                phones = null;
            }
        }), { numRuns: RUNS, ...REPLAY });
    }, RUN_TIMEOUT);
});

/** Row 76: switching a habit on or off, the same with syncs, and a switch made during a sync. */
const trackedCommand = fc.oneof(
    fault,
    account,
    fc.record({ type: fc.constant('switch'), device, habit, on: fc.boolean() }),
    fc.record({ type: fc.constant('sync'), device }),
    fc.record({ type: fc.constant('switchWhileSyncing'), device, habit, on: fc.boolean() }),
    fc.record({ type: fc.constant('syncBoth') }),
);

const trackedView = (ids) => Object.fromEntries(HABITS.map((id) => [id, ids.includes(id)]));

/**
 * Runs the tracked-habit commands and returns each switch with its time. A switch flips what the screen
 * shows, which is what the phone held when the command began; a command asking for that state is one
 * no screen can send, so it is skipped. During a sync the switch can land after a pull gave the phone
 * the state it asks for. It is still the person's latest choice, so it counts (row 76).
 */
async function runTrackedCommands(commands, s) {
    const switches = [];
    const session = { A: 0, B: 0 };
    for (const c of commands) {
        await checkOwnSwitches(switches, session);
        if (c.type === 'signOutAndIn')
            session[c.device] = clock;
        if (applyFault(c) || (await applyAccount(c)))
            continue;
        const phone = phones[c.device];
        if (c.type === 'sync') {
            await sync(phone);
        }
        else if (c.type === 'syncBoth') {
            tick();
            await scheduled(s, () => Promise.all([phones.A.engine.runSyncCycle(SESSION), phones.B.engine.runSyncCycle(SESSION)]));
            await settle();
        }
        else {
            const shown = (await phone.tracked.getTrackedHabitIds()).includes(c.habit);
            if (shown === c.on)
                continue;
            const at = tick();
            let ids;
            if (c.type === 'switch') {
                ids = await phone.tracked.setHabitTracked(c.habit, c.on);
            }
            else {
                await scheduled(s, () => Promise.all([
                    phone.engine.runSyncCycle(SESSION),
                    s.schedule(Promise.resolve(), `${c.device} switches ${c.habit} ${c.on ? 'on' : 'off'}`)
                        .then(async () => (ids = await phone.tracked.setHabitTracked(c.habit, c.on))),
                ]));
            }
            await settle();
            // The switch is the newest change anywhere, so the phone must still show it, after the sync
            // it landed in too.
            expect(ids.includes(c.habit)).toBe(c.on);
            expect((await phone.tracked.getTrackedHabitIds()).includes(c.habit)).toBe(c.on);
            switches.push({ habit: c.habit, on: c.on, at, device: c.device });
        }
    }
    await checkOwnSwitches(switches, session);
    return switches;
}

/** Read your writes, as for check-offs: the phone that made the newest switch of a habit shows it. */
async function checkOwnSwitches(switches, session) {
    const latest = new Map(switches.map((w) => [w.habit, w]));
    for (const w of latest.values()) {
        if (w.at <= session[w.device])
            continue;
        const on = (await phones[w.device].tracked.getTrackedHabitIds()).includes(w.habit);
        expect({ phone: w.device, habit: w.habit, on }).toEqual({ phone: w.device, habit: w.habit, on: w.on });
    }
}

describe('two phones, one account: tracked habits', () => {
    beforeAll(() => {
        jest.spyOn(console, 'log').mockImplementation(() => { });
    });
    afterAll(() => {
        console.log.mockRestore();
    });

    // Row 76: the tracked list synced as one row, and the later upload replaced the cloud's, so a phone
    // that switched a habit before it pulled the other phone's switch undid it. Each habit now keeps
    // the time of its last switch, on the phones and in the cloud (SYNC_DESIGN.md §25).
    it('row 76: every tracked habit ends as its last switch left it, on both phones and in the cloud', async () => {
        await fc.assert(fc.asyncProperty(fc.array(trackedCommand, { maxLength: 10 }), fc.scheduler(), async (commands, s) => {
            clock = START;
            jest.setSystemTime(clock);
            phones = createPhones();
            // Row 37: tiny pages, so every read pages under every interleaving.
            mockCloud.limits.maxRows = 2;
            try {
                const switches = await runTrackedCommands(commands, s);
                await syncUntilQuiet(phones);
                // A habit nobody switched stays tracked, as on a new phone.
                const expected = trackedView(HABITS);
                for (const { habit: id, on } of switches)
                    expected[id] = on;
                expect(trackedView(await phones.A.tracked.getTrackedHabitIds())).toEqual(expected);
                expect(trackedView(await phones.B.tracked.getTrackedHabitIds())).toEqual(expected);
                const row = (mockCloud.tables.tracked_habits ?? []).find((r) => r.user_id === USER.id);
                if (switches.length > 0)
                    expect(trackedView(row?.habit_ids ?? [])).toEqual(expected);
                expect(await phones.A.outbox.peekOutbox()).toEqual([]);
                expect(await phones.B.outbox.peekOutbox()).toEqual([]);
            }
            finally {
                teardown(phones);
                phones = null;
            }
        }), { numRuns: RUNS, ...REPLAY });
    }, RUN_TIMEOUT);
});

const GOAL_IDS = ['goal-run', 'goal-read'];
const goalId = fc.constantFrom(...GOAL_IDS);
/**
 * Naming a goal, logging a day, pausing, resuming and setting its length (row 77), deleting, and syncs.
 * goal-run starts on both phones (`seedGoal`), and the first name of goal-read creates it; the app gives
 * every new goal a fresh id, so an id is never created twice. A new goal never ends. A length of 1 or 2
 * days lets a log complete the goal, which changes its status.
 */
const goalCommand = fc.oneof(
    fault,
    account,
    fc.record({ type: fc.constant('name'), device, goalId, title: fc.constantFrom('Run', 'Run 5k', 'Read') }),
    fc.record({ type: fc.constant('log'), device, goalId, date, value: fc.constantFrom(1, 2, 3) }),
    fc.record({ type: fc.constant('deleteGoal'), device, goalId }),
    fc.record({ type: fc.constant('sync'), device }),
    fc.record({ type: fc.constant('logWhileSyncing'), device, goalId, date, value: fc.constantFrom(1, 2, 3) }),
    fc.record({ type: fc.constant('nameTwice'), device, goalId, title: fc.constantFrom('Run', 'Run 5k', 'Read'), title2: fc.constantFrom('Run', 'Run 5k', 'Read') }),
    fc.record({ type: fc.constant('syncBoth') }),
    fc.record({ type: fc.constant('pause'), device, goalId }),
    fc.record({ type: fc.constant('resume'), device, goalId }),
    fc.record({ type: fc.constant('setLength'), device, goalId, days: fc.constantFrom(1, 2, 7, 30, null) }),
);

/** The goal as named, or null when naming it is no change. */
async function nameGoal(phone, id, title, created) {
    const existing = await phone.goals.getGoalById(id);
    if (!existing && created.has(id))
        return null;
    // Row 77: keeping the title the phone shows is an editor's save with nothing changed, so no save.
    if (existing?.title === title)
        return null;
    created.add(id);
    return phone.goals.upsertGoal(existing
        ? { ...existing, title }
        : { id, type: 'habit', title, progress: { currentValue: 0, targetValue: 1000, unit: '', frequency: 'daily' }, durationDays: null });
}

/** What a phone shows: each goal's title and its logged value by day. */
async function phoneGoals(phone) {
    const out = {};
    for (const goal of await phone.goals.getGoals())
        out[goal.id] = { title: goal.title, days: Object.fromEntries(goal.history.map((h) => [h.date, h.value])) };
    return out;
}

/**
 * What a phone holds of each goal for the property: its title, logged days, status and length, and
 * when each part last changed. A part with the right value and the wrong time loses to an older change
 * the next time the phones disagree, so the property checks the time too (rows 72 and 77).
 */
async function phoneGoalStates(phone) {
    const out = {};
    for (const goal of await phone.goals.getGoals()) {
        out[goal.id] = {
            title: goal.title, days: Object.fromEntries(goal.history.map((h) => [h.date, h.value])), status: goal.status, length: goal.durationDays,
            statusAt: goal.statusAt, lengthAt: goal.lengthAt, detailsAt: goal.detailsAt,
        };
    }
    return out;
}

/**
 * Each goal as its changes left it (rows 72 and 77): any change after a delete brings it back, the
 * title is the one its last rename chose, the status and the length the ones their last change chose,
 * each with that change's time, and each day keeps its last logged value. A log changes its day, not
 * the goal's fields. A goal that was ever deleted is checked without its days: which come back with it
 * depends on which ones reached the cloud before the delete.
 */
function expectedGoals(events) {
    const out = {};
    const last = {};
    const titles = {};
    const days = {};
    const statuses = {};
    const lengths = {};
    const times = {};
    const deleted = new Set();
    for (const e of events) {
        last[e.goalId] = e;
        if (e.type === 'name') {
            titles[e.goalId] = e.title;
            statuses[e.goalId] ??= 'active';
            if (!(e.goalId in lengths))
                lengths[e.goalId] = null;
            // The name that makes a goal sets every part's time, and a rename only its details'.
            times[e.goalId] = { statusAt: e.at, lengthAt: e.at, ...times[e.goalId], detailsAt: e.at };
        }
        if (e.type === 'log')
            (days[e.goalId] ??= {})[e.date] = e.value;
        if (e.type === 'status') {
            statuses[e.goalId] = e.status;
            times[e.goalId].statusAt = e.at;
        }
        if (e.type === 'length') {
            lengths[e.goalId] = e.days;
            times[e.goalId].lengthAt = e.at;
        }
        if (e.type === 'deleteGoal')
            deleted.add(e.goalId);
    }
    for (const [id, e] of Object.entries(last)) {
        if (e.type !== 'deleteGoal')
            out[id] = { title: titles[id], days: deleted.has(id) ? expect.any(Object) : days[id] ?? {}, status: statuses[id], length: lengths[id], ...times[id] };
    }
    return out;
}

async function runGoalCommands(commands, s, created = new Set()) {
    const events = [];
    // How many events came before each phone's last sign-out, as for days.
    const session = { A: 0, B: 0 };
    for (const c of commands) {
        await checkOwnGoals(events, session);
        if (c.type === 'signOutAndIn')
            session[c.device] = events.length;
        if (applyFault(c) || (await applyAccount(c)))
            continue;
        const phone = phones[c.device];
        if (c.type === 'sync') {
            await sync(phone);
            continue;
        }
        if (c.type === 'syncBoth') {
            tick();
            await scheduled(s, () => Promise.all([phones.A.engine.runSyncCycle(SESSION), phones.B.engine.runSyncCycle(SESSION)]));
            await settle();
            continue;
        }
        if (c.type === 'nameTwice') {
            const names = await quickTwice(phone, s, () => nameGoal(phone, c.goalId, c.title, created), () => nameGoal(phone, c.goalId, c.title2, created));
            for (const [i, title] of [c.title, c.title2].entries()) {
                if (names[i].result)
                    events.push({ type: 'name', device: c.device, goalId: c.goalId, title, at: stampedTime(names[i].result.detailsAt, names[i].at) });
            }
            continue;
        }
        const at = tick();
        if (c.type === 'name') {
            const named = await nameGoal(phone, c.goalId, c.title, created);
            if (named)
                events.push({ ...c, at: stampedTime(named.detailsAt, at) });
        }
        else if (c.type === 'deleteGoal') {
            if (!(await phone.goals.getGoalById(c.goalId)))
                continue;
            await phone.goals.deleteGoal(c.goalId);
            events.push({ ...c, at });
        }
        else if (c.type === 'log') {
            const goal = await phone.goals.getGoalById(c.goalId);
            if (!goal)
                continue;
            const after = await phone.goals.addGoalProgress(c.goalId, c.date, c.value);
            // Logging the value the phone already shows changes nothing, as the app intends, and a
            // paused goal takes no log.
            const logs = goal.status === 'active' && goal.history.find((h) => h.date === c.date)?.value !== c.value;
            if (logs)
                events.push({ ...c, title: goal.title, at });
            // A log that brings the days logged to the goal's length completes it, which changes its status.
            const days = new Set([...goal.history.filter((h) => h.value > 0).map((h) => h.date), c.date]).size;
            const completes = logs && typeof goal.durationDays === 'number' && goal.durationDays > 0 && days >= goal.durationDays;
            expect({ status: after.status, completes }).toEqual({ status: completes ? 'completed' : goal.status, completes });
            if (completes)
                events.push({ type: 'status', device: c.device, goalId: c.goalId, status: 'completed', at: stampedTime(after.statusAt, at) });
        }
        else if (c.type === 'pause' || c.type === 'resume' || c.type === 'setLength') {
            // Row 77: a change to the goal's status or length, by id, as the Goals screen makes it.
            const goal = await phone.goals.getGoalById(c.goalId);
            if (!goal)
                continue;
            // The Goals screen offers Pause on an active goal and Resume on a paused one.
            if ((c.type === 'pause' && goal.status !== 'active') || (c.type === 'resume' && goal.status === 'active'))
                continue;
            if (c.type === 'pause')
                await phone.goals.archiveGoal(c.goalId);
            else if (c.type === 'resume')
                await phone.goals.resumeGoal(c.goalId);
            else
                await phone.goals.setGoalLength(c.goalId, c.days);
            const after = await phone.goals.getGoalById(c.goalId);
            if (after.status !== goal.status)
                events.push({ type: 'status', device: c.device, goalId: c.goalId, status: after.status, at: stampedTime(after.statusAt, at) });
            // A length set is the person's choice even when the goal already has it (row 78).
            if (c.type === 'setLength' || after.durationDays !== goal.durationDays)
                events.push({ type: 'length', device: c.device, goalId: c.goalId, days: after.durationDays, at: stampedTime(after.lengthAt, at) });
        }
        else {
            let logged = null;
            let completed = null;
            await scheduled(s, () => Promise.all([
                phone.engine.runSyncCycle(SESSION),
                s.schedule(Promise.resolve(), `${c.device} logs ${c.goalId} on ${c.date}`).then(async () => {
                    const goal = await phone.goals.getGoalById(c.goalId);
                    const shown = goal?.history.find((h) => h.date === c.date)?.value;
                    // A pause a pull brought before the log took the lock leaves the day as it was.
                    const result = goal ? await phone.goals.addGoalProgress(c.goalId, c.date, c.value) : null;
                    if (result?.history.find((h) => h.date === c.date)?.value === c.value && shown !== c.value)
                        logged = goal.title;
                    // A pull can land before the log takes the lock, so the status time tells whether this log
                    // completed the goal: a completion pulled from the other phone has an earlier command's time.
                    completed = result?.status === 'completed' && result.statusAt >= at ? result.statusAt : null;
                }),
            ]));
            if (completed !== null)
                events.push({ type: 'status', device: c.device, goalId: c.goalId, status: 'completed', at: stampedTime(completed, at) });
            if (logged !== null) {
                events.push({ ...c, type: 'log', title: logged, at });
                // Row 39 for goals: the log is the newest change anywhere, so the phone must still show it.
                expect((await phone.goals.getGoalById(c.goalId))?.history.find((h) => h.date === c.date)?.value).toBe(c.value);
            }
        }
        await settle();
    }
    await checkOwnGoals(events, session);
    return events;
}

/**
 * Read your writes for goals, part by part, as for days: the phone that made a goal's newest change
 * shows the goal, or none after a delete, with the name, status, length or day's value it chose when it
 * also made that part's newest change. A goal ever deleted is checked without its days, as at the end.
 */
async function checkOwnGoals(events, session) {
    const byId = new Map();
    events.forEach((e, index) => byId.set(e.goalId, [...(byId.get(e.goalId) ?? []), { ...e, index }]));
    for (const [goalId, es] of byId) {
        const last = es[es.length - 1];
        const phone = last.device;
        if (last.index < session[phone])
            continue;
        const held = (await phoneGoalStates(phones[phone]))[goalId] ?? null;
        if (last.type === 'deleteGoal') {
            expect({ phone, goalId, held }).toEqual({ phone, goalId, held: null });
            continue;
        }
        const own = (e) => e?.device === phone && e.index >= session[phone];
        const want = { live: true };
        const name = es.findLast((e) => e.type === 'name');
        if (own(name))
            want.title = name.title;
        const status = es.findLast((e) => e.type === 'status');
        if (own(status))
            want.status = status.status;
        const length = es.findLast((e) => e.type === 'length');
        if (own(length))
            want.length = length.days;
        if (!es.some((e) => e.type === 'deleteGoal')) {
            for (const date of new Set(es.filter((e) => e.type === 'log').map((e) => e.date))) {
                const log = es.findLast((e) => e.type === 'log' && e.date === date);
                if (own(log))
                    want[`day ${date}`] = log.value;
            }
        }
        const shown = Object.fromEntries(Object.keys(want).map((part) => [part,
            part === 'live' ? held !== null : part.startsWith('day ') ? held?.days[part.slice(4)] ?? null : held?.[part] ?? null]));
        expect({ phone, goalId, ...shown }).toEqual({ phone, goalId, ...want });
    }
}

/**
 * Starts goal-run on both phones, lasting `length` days or never ending. A part changed on one phone
 * while the other logs a day (row 72) needs a goal both phones hold, which a run of random commands
 * seldom builds. A short length lets a log complete it. With the seed, the part times checked and
 * lengths of 1 and 2 days, CI's measurement caught K2 to K5 and O6 with the properties alone in runs
 * 48578730761 and 48601242137, and all but K5 in run 48625419692. An earlier local count of the
 * property without them came from a script that could read a previous run's result, so it isn't relied on.
 */
async function seedGoal(length) {
    const created = new Set();
    const named = tick();
    const events = [{ type: 'name', device: 'A', goalId: GOAL_IDS[0], title: 'Run', at: stampedTime((await nameGoal(phones.A, GOAL_IDS[0], 'Run', created)).detailsAt, named) }];
    if (length !== null) {
        const at = tick();
        const lengthened = await phones.A.goals.setGoalLength(GOAL_IDS[0], length);
        events.push({ type: 'length', device: 'A', goalId: GOAL_IDS[0], days: length, at: stampedTime(lengthened.lengthAt, at) });
    }
    await settle();
    await syncUntilQuiet(phones);
    return { created, events };
}

describe('two phones, one account: goals', () => {
    beforeAll(() => {
        jest.spyOn(console, 'log').mockImplementation(() => { });
    });
    afterAll(() => {
        console.log.mockRestore();
    });

    // Row 45: the phone that synced last overwrote a later change made on the other phone, and a
    // hard-deleted goal could be uploaded back. The keep-newer rule and tombstones now cover goals.
    it('row 45: every goal ends as its last change left it, on both phones', async () => {
        await fc.assert(fc.asyncProperty(fc.array(goalCommand, { maxLength: 10 }), fc.constantFrom(1, 2, null), fc.scheduler(), async (commands, seedLength, s) => {
            clock = START;
            jest.setSystemTime(clock);
            phones = createPhones();
            // Row 37: tiny pages, so every read pages under every interleaving.
            mockCloud.limits.maxRows = 2;
            try {
                const seed = await seedGoal(seedLength);
                const events = [...seed.events, ...(await runGoalCommands(commands, s, seed.created))];
                await syncUntilQuiet(phones);
                const expected = expectedGoals(events);
                expect(await phoneGoalStates(phones.A)).toEqual(expected);
                expect(await phoneGoalStates(phones.B)).toEqual(expected);
                expect(await phones.A.outbox.peekOutbox()).toEqual([]);
                expect(await phones.B.outbox.peekOutbox()).toEqual([]);
                expect(await phoneGoalStates(await newPhone())).toEqual(expected);
            }
            finally {
                teardown(phones);
                phones = null;
            }
        }), { numRuns: RUNS, ...REPLAY });
    }, RUN_TIMEOUT);
});

/** Adding a reminder, marking the k-th one done or not, deleting it, adding during a sync, and syncs. */
const reminderCommand = fc.oneof(
    fault,
    account,
    fc.record({ type: fc.constant('add'), device, date }),
    fc.record({ type: fc.constant('toggleDone'), device, date, k: fc.nat(3) }),
    fc.record({ type: fc.constant('deleteReminder'), device, date, k: fc.nat(3) }),
    fc.record({ type: fc.constant('sync'), device }),
    fc.record({ type: fc.constant('addWhileSyncing'), device, date }),
    fc.record({ type: fc.constant('syncBoth') }),
    fc.record({ type: fc.constant('setTime'), device, date, k: fc.nat(3), minutes: fc.constantFrom(null, 540, 1200) }),
    fc.record({ type: fc.constant('reorder'), device, date, arrangement: fc.constantFrom('reverse', 'firstToLast', 'swapFirstTwo') }),
    fc.record({ type: fc.constant('look'), device, date }),
    fc.record({ type: fc.constant('tapDone'), device, date, k: fc.nat(3) }),
);

const reminderView = async (phone) => {
    const out = {};
    for (const day of DATES) {
        const items = (await phone.reminders.getTasksForDate(day)).map((item) => `${item.id} ${item.done ? 'done' : 'open'} ${item.reminderMinutes ?? '-'}`).sort();
        if (items.length > 0)
            out[day] = items;
    }
    return out;
};

/**
 * Each reminder as its changes left it (rows 46 and 74): done as last marked, with the time last set,
 * present unless a delete came after its last such change. A reorder changes only the order, which
 * this view leaves out and the property checks on its own (row 81), and doesn't bring a deleted
 * reminder back.
 */
function expectedReminders(events) {
    const byId = new Map();
    for (const e of events.filter((change) => change.type !== 'reorder')) {
        const r = byId.get(e.id) ?? { date: e.date, live: false, done: false, minutes: null };
        if (e.type === 'add')
            Object.assign(r, { live: true, done: false, minutes: null });
        else if (e.type === 'toggleDone')
            Object.assign(r, { live: true, done: e.done });
        else if (e.type === 'setTime')
            Object.assign(r, { live: true, minutes: e.minutes });
        else if (e.type === 'deleteReminder')
            r.live = false;
        byId.set(e.id, r);
    }
    const out = {};
    for (const [id, r] of byId) {
        if (r.live)
            (out[r.date] ??= []).push(`${id} ${r.done ? 'done' : 'open'} ${r.minutes ?? '-'}`);
    }
    for (const items of Object.values(out))
        items.sort();
    return out;
}

/** How a reorder command arranges the open reminders it sees: each leaves a different one in place. */
const ARRANGEMENTS = {
    reverse: (ids) => [...ids].reverse(),
    firstToLast: ([first, ...rest]) => [...rest, first],
    swapFirstTwo: ([first, second, ...rest]) => [second, first, ...rest],
};

/** Row 81: both phones start with three reminders on the first day, so their reorders can disagree. */
async function seedReminderDay() {
    const events = [];
    for (const title of ['Seeded 1', 'Seeded 2', 'Seeded 3']) {
        const at = tick();
        const items = await phones.A.reminders.addTaskForDate(DATES[0], title);
        events.push({ type: 'add', id: items.find((i) => i.title === title).id, date: DATES[0], done: false, at, device: 'A' });
    }
    await settle();
    await syncUntilQuiet(phones);
    return events;
}

async function runReminderCommands(commands, s) {
    const events = await seedReminderDay();
    let n = 0;
    // Row 78: what each phone's Reminders screen shows, as of its last look; a pull doesn't redraw it.
    const screens = { A: new Map(), B: new Map() };
    // How many events came before each phone's last sign-out, as for days.
    const session = { A: 0, B: 0 };
    for (const c of commands) {
        await checkOwnReminders(events, session);
        if (c.type === 'signOutAndIn')
            session[c.device] = events.length;
        if (applyFault(c) || (await applyAccount(c)))
            continue;
        const phone = phones[c.device];
        if (c.type === 'look') {
            screens[c.device].set(c.date, await phone.reminders.getTasksForDate(c.date));
            continue;
        }
        if (c.type === 'tapDone') {
            // The person taps a reminder as its screen shows it, which a pull may have changed since.
            const shown = screens[c.device].get(c.date) ?? await phone.reminders.getTasksForDate(c.date);
            if (shown.length === 0)
                continue;
            const item = shown[c.k % shown.length];
            const at = tick();
            const after = await phone.reminders.setTaskDoneForDate(c.date, item.id, !item.done);
            await settle();
            screens[c.device].set(c.date, after);
            // A reminder a pull removed takes no tap.
            if (after.some((i) => i.id === item.id))
                events.push({ type: 'toggleDone', id: item.id, date: c.date, done: !item.done, at, device: c.device });
            continue;
        }
        if (c.type === 'sync') {
            await sync(phone);
            continue;
        }
        if (c.type === 'syncBoth') {
            tick();
            await scheduled(s, () => Promise.all([phones.A.engine.runSyncCycle(SESSION), phones.B.engine.runSyncCycle(SESSION)]));
            await settle();
            continue;
        }
        const at = tick();
        if (c.type === 'add' || c.type === 'addWhileSyncing') {
            const title = `Reminder ${(n += 1)}`;
            let items;
            const add = async () => (items = await phone.reminders.addTaskForDate(c.date, title));
            if (c.type === 'add')
                await add();
            else
                await scheduled(s, () => Promise.all([phone.engine.runSyncCycle(SESSION), s.schedule(Promise.resolve(), `${c.device} adds on ${c.date}`).then(add)]));
            const item = items.find((i) => i.title === title);
            events.push({ type: 'add', id: item.id, date: c.date, done: false, at, device: c.device });
            if (c.type === 'addWhileSyncing') {
                await settle();
                // The add is the newest change anywhere, so the phone must still show it.
                expect((await phone.reminders.getTasksForDate(c.date)).some((i) => i.id === item.id)).toBe(true);
            }
        }
        else {
            const items = await phone.reminders.getTasksForDate(c.date);
            if (items.length === 0)
                continue;
            if (c.type === 'reorder') {
                // Row 74: the person drags the open reminders into a new order.
                const open = items.filter((i) => !i.done);
                if (open.length > 1) {
                    const ids = ARRANGEMENTS[c.arrangement](open.map((i) => i.id));
                    await phone.reminders.reorderOpenTasksForDate(c.date, ids);
                    events.push({ type: 'reorder', date: c.date, ids, at, device: c.device });
                }
                await settle();
                continue;
            }
            const item = items[c.k % items.length];
            if (c.type === 'setTime') {
                if (item.reminderMinutes !== c.minutes) {
                    await phone.reminders.setTaskReminderForDate(c.date, item.id, c.minutes);
                    events.push({ type: 'setTime', id: item.id, date: c.date, minutes: c.minutes, at, device: c.device });
                }
            }
            else if (c.type === 'toggleDone') {
                await phone.reminders.setTaskDoneForDate(c.date, item.id, !item.done);
                events.push({ type: 'toggleDone', id: item.id, date: c.date, done: !item.done, at, device: c.device });
            }
            else {
                await phone.reminders.deleteTaskForDate(c.date, item.id);
                events.push({ type: 'deleteReminder', id: item.id, date: c.date, at, device: c.device });
            }
        }
        await settle();
    }
    await checkOwnReminders(events, session);
    return events;
}

/**
 * Read your writes for reminders, part by part, as for days: the phone that made a reminder's newest
 * change shows it, gone after a delete, and done or not, or with the time of day, as it chose when it
 * also made that part's newest change. A reorder changes neither.
 */
async function checkOwnReminders(events, session) {
    const byId = new Map();
    events.forEach((e, index) => {
        if (e.type !== 'reorder')
            byId.set(e.id, [...(byId.get(e.id) ?? []), { ...e, index }]);
    });
    for (const [id, es] of byId) {
        const last = es[es.length - 1];
        const phone = last.device;
        if (last.index < session[phone])
            continue;
        const held = (await phones[phone].reminders.getTasksForDate(last.date)).find((i) => i.id === id) ?? null;
        if (last.type === 'deleteReminder') {
            expect({ phone, id, held }).toEqual({ phone, id, held: null });
            continue;
        }
        const own = (e) => e?.device === phone && e.index >= session[phone];
        const done = es.findLast((e) => e.type === 'add' || e.type === 'toggleDone');
        const time = es.findLast((e) => e.type === 'add' || e.type === 'setTime');
        const want = {
            live: true,
            ...(own(done) ? { done: done.type === 'toggleDone' && done.done } : {}),
            ...(own(time) ? { minutes: time.type === 'setTime' ? time.minutes : null } : {}),
        };
        const shown = {
            live: held !== null,
            ...('done' in want ? { done: held?.done === true } : {}),
            ...('minutes' in want ? { minutes: held?.reminderMinutes ?? null } : {}),
        };
        expect({ phone, id, ...shown }).toEqual({ phone, id, ...want });
    }
}

/** Each day's last reorder, which every open reminder it arranged takes its place from (row 81). */
function lastReorders(events) {
    const last = new Map();
    for (const e of events) {
        if (e.type === 'reorder' && !(last.get(e.date)?.at > e.at))
            last.set(e.date, e);
    }
    return [...last.values()];
}

describe('two phones, one account: reminders', () => {
    beforeAll(() => {
        jest.spyOn(console, 'log').mockImplementation(() => { });
    });
    afterAll(() => {
        console.log.mockRestore();
    });

    // Row 46: a reminder day uploaded as one snapshot stamped with the upload time, so the phone that
    // synced last replaced the other phone's reminders. Reminders now sync as items (SYNC_DESIGN.md §12).
    it('row 46: every reminder ends as its last change left it, on both phones', async () => {
        await fc.assert(fc.asyncProperty(fc.array(reminderCommand, { maxLength: 10 }), fc.scheduler(), async (commands, s) => {
            clock = START;
            jest.setSystemTime(clock);
            phones = createPhones();
            // Row 37: tiny pages, so every read pages under every interleaving.
            mockCloud.limits.maxRows = 2;
            try {
                const events = await runReminderCommands(commands, s);
                await syncUntilQuiet(phones);
                const expected = expectedReminders(events);
                expect(await reminderView(phones.A)).toEqual(expected);
                expect(await reminderView(phones.B)).toEqual(expected);
                expect(await phones.A.outbox.peekOutbox()).toEqual([]);
                expect(await phones.B.outbox.peekOutbox()).toEqual([]);
                expect(await reminderView(await newPhone())).toEqual(expected);
                // Row 81: the reminders a day's last reorder arranged keep the order it gave them.
                for (const { date, ids } of lastReorders(events)) {
                    for (const phone of [phones.A, phones.B, phones.C]) {
                        const order = (await phone.reminders.getTasksForDate(date)).map((i) => i.id).filter((id) => ids.includes(id));
                        expect({ phone: phone.name, date, order }).toEqual({ phone: phone.name, date, order: ids.filter((id) => order.includes(id)) });
                    }
                }
            }
            finally {
                teardown(phones);
                phones = null;
            }
        }), { numRuns: RUNS, ...REPLAY });
    }, RUN_TIMEOUT);
});

/**
 * Row 41: a first sign-in keeps what the phone made before it and what the account already has.
 * Phone A is signed in and syncs; phone B makes things while never linked, then signs in once.
 */
const beforeSignIn = fc.oneof(
    fault,
    fc.record({ type: fc.constant('save'), device, date, mood, note }),
    fc.record({ type: fc.constant('delete'), device: fc.constant('A'), date }),
    fc.record({ type: fc.constant('toggle'), device, date, habit }),
    fc.record({ type: fc.constant('add'), device, date }),
    fc.record({ type: fc.constant('newGoal'), device }),
    // Row 76: the account's list may have a habit switched off that B checked off before signing in.
    fc.record({ type: fc.constant('track'), device: fc.constant('A'), habit, on: fc.boolean() }),
    fc.record({ type: fc.constant('sync'), device: fc.constant('A') }),
);

/** Rows 48 and 84: one change on phone B while its first sign-in runs, landing where the scheduler puts it. */
const duringSignIn = fc.oneof(
    fc.record({ type: fc.constant('save'), date, mood }),
    fc.record({ type: fc.constant('toggle'), date, habit }),
    fc.record({ type: fc.constant('add'), date }),
    fc.record({ type: fc.constant('deleteReminder'), date, k: fc.nat(3) }),
    fc.record({ type: fc.constant('doneReminder'), date, k: fc.nat(3) }),
    fc.record({ type: fc.constant('logGoal'), date, k: fc.nat(3) }),
    fc.record({ type: fc.constant('deleteGoal'), k: fc.nat(3) }),
);
/**
 * Where that change lands. 'request': with one of the sign-in's requests, wherever the scheduler puts
 * it. 'merge': while the sign-in adds back what the phone made, after the check-offs and before the
 * goals and reminders, where no request is in flight. The restore has uploaded by then, so only the
 * sign-in's own upload can carry the change (design §8: what the phone made goes "as it holds them now").
 */
const signInChange = fc.record({ change: duringSignIn, at: fc.constantFrom('request', 'merge') });

/** Makes the change on phone B and returns what it left: it is the newest change anywhere. */
async function changeDuringSignIn(c) {
    tick();
    if (c.type === 'save') {
        const opened = await editorOpens(phones.B, c.date);
        await phones.B.mood.upsertEntry({ date: c.date, mood: c.mood, note: opened.note, baseMood: opened.mood, baseNote: opened.note });
        return { ...c, gradeChanged: c.mood !== opened.mood };
    }
    if (c.type === 'toggle') {
        const { habitIdsForDate } = await phones.B.habits.toggleHabitForDate(c.date, c.habit);
        return { ...c, checked: habitIdsForDate.includes(c.habit) };
    }
    if (c.type === 'add') {
        const items = await phones.B.reminders.addTaskForDate(c.date, 'Added during sign-in');
        return { ...c, id: items.find((item) => item.title === 'Added during sign-in').id };
    }
    if (c.type === 'deleteReminder' || c.type === 'doneReminder') {
        const items = await phones.B.reminders.getTasksForDate(c.date);
        if (items.length === 0)
            return null;
        const { id } = items[c.k % items.length];
        if (c.type === 'deleteReminder')
            await phones.B.reminders.deleteTaskForDate(c.date, id);
        else
            await phones.B.reminders.setTaskDoneForDate(c.date, id, true);
        return { ...c, id };
    }
    const goals = await phones.B.goals.getGoals();
    if (goals.length === 0)
        return null;
    const { id } = goals[c.k % goals.length];
    if (c.type === 'deleteGoal')
        await phones.B.goals.deleteGoal(id);
    else
        await phones.B.goals.addGoalProgress(id, c.date, 1);
    return { ...c, id };
}

/** Phone B shows the change made during its sign-in once the sign-in ends: it reads its own write. */
async function expectChangeShown(c) {
    const b = phones.B;
    const shown = {
        save: async () => (c.gradeChanged ? (await b.mood.getEntry(c.date))?.mood === c.mood : true),
        toggle: async () => (await phoneCheckOffs(b)).includes(checkOff(c.date, c.habit)) === c.checked,
        add: async () => (await b.reminders.getTasksForDate(c.date)).some((item) => item.id === c.id),
        deleteReminder: async () => !(await b.reminders.getTasksForDate(c.date)).some((item) => item.id === c.id),
        doneReminder: async () => (await b.reminders.getTasksForDate(c.date)).find((item) => item.id === c.id)?.done === true,
        logGoal: async () => (await b.goals.getGoalById(c.id))?.history.some((h) => h.date === c.date) === true,
        deleteGoal: async () => (await b.goals.getGoalById(c.id)) === null,
    }[c.type];
    expect({ change: c.type, shown: await shown() }).toEqual({ change: c.type, shown: true });
}

/** Each day's grade with the time it last changed, and the time of the day's last change (row 71). */
async function moodsWithTimes(phone) {
    const out = {};
    for (const [day, e] of Object.entries(await phone.mood.getAllEntries()))
        out[day] = { mood: e.mood, at: e.updatedAt, moodAt: e.moodAt };
    return out;
}

describe('two phones, one account: first sign-in', () => {
    beforeAll(() => {
        jest.spyOn(console, 'log').mockImplementation(() => { });
    });
    afterAll(() => {
        console.log.mockRestore();
    });

    // Row 48: a first sign-in uploaded every check-off and reminder the phone held as a change made at
    // sign-in, including the account's own it had just pulled, which undid a change another phone made
    // earlier and hadn't uploaded yet. Now only the phone's own upload. Found by the sign-in property.
    it('row 48: signing in does not undo a change the other phone has not uploaded yet', async () => {
        phones = { A: createDevice('A', { notesOn: true }), B: createDevice('B', { notesOn: true, signedIn: false }) };
        const [habitId] = HABITS;
        const day = '2026-03-01';
        tick();
        await phones.A.habits.toggleHabitForDate(day, habitId); // A checks it and syncs
        await settle();
        await sync(phones.A);
        tick();
        await phones.B.goals.upsertGoal({ id: 'B-goal', type: 'habit', title: 'Read', progress: { currentValue: 0, targetValue: 10, unit: '', frequency: 'daily' }, durationDays: null });
        await settle();
        tick();
        await phones.A.habits.toggleHabitForDate(day, habitId); // A clears it, not uploaded yet
        await settle();
        tick();
        await phones.B.signIn();
        await settle();
        await syncUntilQuiet(phones);
        expect({ A: await phoneCheckOffs(phones.A), B: await phoneCheckOffs(phones.B) }).toEqual({ A: [], B: [] });
    });

    it('row 48: signing in does not bring back a reminder the other phone deleted and has not uploaded yet', async () => {
        phones = { A: createDevice('A', { notesOn: true }), B: createDevice('B', { notesOn: true, signedIn: false }) };
        const day = '2026-03-01';
        tick();
        const [item] = await phones.A.reminders.addTaskForDate(day, 'Call the bank'); // A adds it and syncs
        await settle();
        await sync(phones.A);
        tick();
        // B holds something of its own, so its sign-in uploads (one that holds nothing uploads nothing).
        await phones.B.goals.upsertGoal({ id: 'B-goal', type: 'habit', title: 'Read', progress: { currentValue: 0, targetValue: 10, unit: '', frequency: 'daily' }, durationDays: null });
        await settle();
        tick();
        await phones.A.reminders.deleteTaskForDate(day, item.id); // A deletes it, not uploaded yet
        await settle();
        tick();
        await phones.B.signIn();
        await settle();
        await syncUntilQuiet(phones);
        expect({ A: await reminderView(phones.A), B: await reminderView(phones.B) }).toEqual({ A: {}, B: {} });
    });

    // Row 49: a phone noted when it changed each check-off, even while signed out, and the pull treated
    // those times like changes it would upload. A change made while signed out never uploads, so after
    // signing in the phone kept its own state over the other phone's for good. Now only queued changes
    // are noted (syncBridge). Found by the sign-in property at run 132 of 3,000.
    it('row 49: a check-off cleared while signed out does not hold back the other phone\'s', async () => {
        phones = { A: createDevice('A', { notesOn: true }), B: createDevice('B', { notesOn: true, signedIn: false }) };
        const [habitId] = HABITS;
        const day = '2026-03-02';
        tick();
        await phones.B.habits.toggleHabitForDate(day, habitId); // B checks it while signed out
        await settle();
        tick();
        await phones.A.habits.toggleHabitForDate(day, habitId); // A checks it, not uploaded yet
        await settle();
        tick();
        await phones.B.habits.toggleHabitForDate(day, habitId); // B clears its own
        await settle();
        tick();
        await phones.B.signIn();
        await settle();
        await syncUntilQuiet(phones);
        const checked = [checkOff(day, habitId)];
        expect({ A: await phoneCheckOffs(phones.A), B: await phoneCheckOffs(phones.B) }).toEqual({ A: checked, B: checked });
    });

    // Row 89: a first sign-in switched on only the habits the account's list lacked when it pulled. A
    // switch-off the other phone had made and not uploaded yet arrived later and won, since nothing on
    // this phone said the habit was switched on at sign-in. Found by the sign-in property once the
    // other phone could switch habits.
    it('row 89: a habit checked off before signing in stays tracked over a switch-off the other phone has not uploaded yet', async () => {
        phones = { A: createDevice('A', { notesOn: true }), B: createDevice('B', { notesOn: true, signedIn: false }) };
        const [habitId] = HABITS;
        tick();
        await phones.B.habits.setHabitChecked('2026-03-01', habitId, true); // B checks it off while signed out
        await settle();
        tick();
        await phones.A.tracked.setHabitTracked(habitId, false); // A switches it off, not uploaded yet
        await settle();
        tick();
        await phones.B.signIn();
        await settle();
        await syncUntilQuiet(phones);
        for (const phone of [phones.A, phones.B])
            expect({ phone: phone.name, tracked: (await phone.tracked.getTrackedHabitIds()).includes(habitId) }).toEqual({ phone: phone.name, tracked: true });
    });

    // The other side of row 89: a switch-off made after the sign-in is the newer choice, and it holds.
    it('row 89: a habit switched off on the other phone after the sign-in stays off', async () => {
        phones = { A: createDevice('A', { notesOn: true }), B: createDevice('B', { notesOn: true, signedIn: false }) };
        const [habitId] = HABITS;
        tick();
        await phones.B.habits.setHabitChecked('2026-03-01', habitId, true);
        await settle();
        tick();
        await phones.B.signIn();
        await settle();
        tick();
        await phones.A.tracked.setHabitTracked(habitId, false);
        await settle();
        await syncUntilQuiet(phones);
        for (const phone of [phones.A, phones.B])
            expect({ phone: phone.name, tracked: (await phone.tracked.getTrackedHabitIds()).includes(habitId) }).toEqual({ phone: phone.name, tracked: false });
    });

    /**
     * Row 84: phone B signs in for the first time, and `change` runs on it as the sign-in's pull starts
     * reading the account, as a tap made while the sign-in is still working would.
     */
    async function signInWhile(change, { thenSync = true } = {}) {
        let changed = false;
        mockCloud.setRequestGate(async (r) => {
            if (!changed && r.from === 'B' && r.op === 'select') {
                changed = true;
                tick();
                await change();
                // Time goes on: the rest of the sign-in runs after the change.
                tick();
            }
        });
        try {
            tick();
            await phones.B.signIn();
        }
        finally {
            mockCloud.setRequestGate(null);
        }
        await settle();
        if (thenSync)
            await syncUntilQuiet(phones);
    }

    // Row 84: a first sign-in reads what the phone made, pulls the account, then adds back what it read.
    // A change made in between is the newest anywhere, and the phone must keep it.
    it('row 84: a check-off cleared while the first sign-in runs stays cleared', async () => {
        phones = { A: createDevice('A', { notesOn: true }), B: createDevice('B', { notesOn: true, signedIn: false }) };
        const [habitId] = HABITS;
        const day = '2026-03-02';
        tick();
        await phones.B.habits.setHabitChecked(day, habitId, true);
        await settle();
        await signInWhile(() => phones.B.habits.setHabitChecked(day, habitId, false));
        expect({ A: await phoneCheckOffs(phones.A), B: await phoneCheckOffs(phones.B) }).toEqual({ A: [], B: [] });
    });

    it('row 84: a check-off made while the first sign-in runs stays', async () => {
        phones = { A: createDevice('A', { notesOn: true }), B: createDevice('B', { notesOn: true, signedIn: false }) };
        const [first, second] = HABITS;
        const day = '2026-03-02';
        tick();
        await phones.B.habits.setHabitChecked(day, first, true);
        await settle();
        await signInWhile(() => phones.B.habits.setHabitChecked(day, second, true));
        const checked = [checkOff(day, first), checkOff(day, second)].sort();
        expect({ A: await phoneCheckOffs(phones.A), B: await phoneCheckOffs(phones.B) }).toEqual({ A: checked, B: checked });
    });

    it('row 84: a reminder added while the first sign-in runs stays', async () => {
        phones = { A: createDevice('A', { notesOn: true }), B: createDevice('B', { notesOn: true, signedIn: false }) };
        const day = '2026-03-02';
        tick();
        await phones.B.reminders.addTaskForDate(day, 'Before');
        await settle();
        await signInWhile(() => phones.B.reminders.addTaskForDate(day, 'During'));
        for (const phone of [phones.A, phones.B])
            expect({ phone: phone.name, titles: (await phone.reminders.getTasksForDate(day)).map((item) => item.title).sort() }).toEqual({ phone: phone.name, titles: ['Before', 'During'] });
    });

    it('row 84: a day logged on a goal while the first sign-in runs stays', async () => {
        phones = { A: createDevice('A', { notesOn: true }), B: createDevice('B', { notesOn: true, signedIn: false }) };
        tick();
        const goal = await phones.B.goals.createGoal({ type: 'habit', title: 'Run', progress: { currentValue: 0, targetValue: 1000, unit: '', frequency: 'daily' }, durationDays: null });
        await settle();
        await signInWhile(() => phones.B.goals.addGoalProgress(goal.id, '2026-03-02', 1));
        for (const phone of [phones.A, phones.B])
            expect({ phone: phone.name, days: (await phone.goals.getGoalById(goal.id))?.history.map((h) => h.date) }).toEqual({ phone: phone.name, days: ['2026-03-02'] });
    });

    it('row 84: a reminder deleted while the first sign-in runs stays deleted', async () => {
        phones = { A: createDevice('A', { notesOn: true }), B: createDevice('B', { notesOn: true, signedIn: false }) };
        const day = '2026-03-02';
        tick();
        const [made] = await phones.B.reminders.addTaskForDate(day, 'Before');
        await settle();
        await signInWhile(() => phones.B.reminders.deleteTaskForDate(day, made.id));
        for (const phone of [phones.A, phones.B])
            expect({ phone: phone.name, titles: (await phone.reminders.getTasksForDate(day)).map((item) => item.title) }).toEqual({ phone: phone.name, titles: [] });
    });

    it('row 84: a reminder marked done while the first sign-in runs stays, done', async () => {
        phones = { A: createDevice('A', { notesOn: true }), B: createDevice('B', { notesOn: true, signedIn: false }) };
        const day = '2026-03-02';
        tick();
        const [made] = await phones.B.reminders.addTaskForDate(day, 'Before');
        await settle();
        await signInWhile(() => phones.B.reminders.setTaskDoneForDate(day, made.id, true), { thenSync: false });
        expect((await phones.B.reminders.getTasksForDate(day)).map((item) => `${item.title} ${item.done}`)).toEqual(['Before true']);
        await syncUntilQuiet(phones);
        for (const phone of [phones.A, phones.B])
            expect({ phone: phone.name, items: (await phone.reminders.getTasksForDate(day)).map((item) => `${item.title} ${item.done}`) }).toEqual({ phone: phone.name, items: ['Before true'] });
    });

    it('row 84: a day logged on a goal while the first sign-in runs is there when it ends', async () => {
        phones = { A: createDevice('A', { notesOn: true }), B: createDevice('B', { notesOn: true, signedIn: false }) };
        tick();
        const goal = await phones.B.goals.createGoal({ type: 'habit', title: 'Run', progress: { currentValue: 0, targetValue: 1000, unit: '', frequency: 'daily' }, durationDays: null });
        await settle();
        await signInWhile(() => phones.B.goals.addGoalProgress(goal.id, '2026-03-02', 1), { thenSync: false });
        expect((await phones.B.goals.getGoalById(goal.id))?.history.map((h) => h.date)).toEqual(['2026-03-02']);
    });

    // Row 84: the merge added back a reminder deleted while the sign-in ran, until the next pull.
    it('row 84: a reminder deleted while the first sign-in runs is gone when it ends', async () => {
        phones = { A: createDevice('A', { notesOn: true }), B: createDevice('B', { notesOn: true, signedIn: false }) };
        const day = '2026-03-02';
        tick();
        const [made] = await phones.B.reminders.addTaskForDate(day, 'Before');
        await settle();
        await signInWhile(() => phones.B.reminders.deleteTaskForDate(day, made.id), { thenSync: false });
        expect((await phones.B.reminders.getTasksForDate(day)).map((item) => item.title)).toEqual([]);
    });

    it('row 84: a goal deleted while the first sign-in runs is gone when it ends', async () => {
        phones = { A: createDevice('A', { notesOn: true }), B: createDevice('B', { notesOn: true, signedIn: false }) };
        tick();
        const goal = await phones.B.goals.createGoal({ type: 'habit', title: 'Run', progress: { currentValue: 0, targetValue: 1000, unit: '', frequency: 'daily' }, durationDays: null });
        await settle();
        await signInWhile(() => phones.B.goals.deleteGoal(goal.id), { thenSync: false });
        expect((await phones.B.goals.getGoals()).map((g) => g.title)).toEqual([]);
    });

    it('row 84: a goal deleted while the first sign-in runs stays deleted', async () => {
        phones = { A: createDevice('A', { notesOn: true }), B: createDevice('B', { notesOn: true, signedIn: false }) };
        tick();
        const goal = await phones.B.goals.createGoal({ type: 'habit', title: 'Run', progress: { currentValue: 0, targetValue: 1000, unit: '', frequency: 'daily' }, durationDays: null });
        await settle();
        await signInWhile(() => phones.B.goals.deleteGoal(goal.id));
        for (const phone of [phones.A, phones.B])
            expect({ phone: phone.name, goals: (await phone.goals.getGoals()).map((g) => g.title) }).toEqual({ phone: phone.name, goals: [] });
    });

    // Row 84: the merge read the goals, merged the check-offs, then wrote the goals it had read, so a
    // change made in between was lost.
    it('row 84: a day logged on a goal while the first sign-in merges stays', async () => {
        phones = { A: createDevice('A', { notesOn: true }), B: createDevice('B', { notesOn: true, signedIn: false }) };
        const [habitId] = HABITS;
        tick();
        await phones.B.habits.setHabitChecked('2026-03-01', habitId, true);
        const goal = await phones.B.goals.createGoal({ type: 'habit', title: 'Run', progress: { currentValue: 0, targetValue: 1000, unit: '', frequency: 'daily' }, durationDays: null });
        await settle();
        const mergeCheckOffs = phones.B.habits.mergeHabitSelectionsForSync;
        jest.spyOn(phones.B.habits, 'mergeHabitSelectionsForSync').mockImplementation(async (merge) => {
            await mergeCheckOffs(merge);
            tick();
            await phones.B.goals.addGoalProgress(goal.id, '2026-03-02', 1);
        });
        tick();
        await phones.B.signIn();
        phones.B.habits.mergeHabitSelectionsForSync.mockRestore();
        await settle();
        await syncUntilQuiet(phones);
        for (const phone of [phones.A, phones.B])
            expect({ phone: phone.name, days: (await phone.goals.getGoalById(goal.id))?.history.map((h) => h.date) }).toEqual({ phone: phone.name, days: ['2026-03-02'] });
    });

    it('row 84: a mood saved while the first sign-in runs stays', async () => {
        phones = { A: createDevice('A', { notesOn: true }), B: createDevice('B', { notesOn: true, signedIn: false }) };
        const day = '2026-03-02';
        await save(phones.B, day, 'B', '');
        await signInWhile(() => phones.B.mood.upsertEntry({ date: day, mood: 'D', note: '', baseMood: 'B', baseNote: '' }));
        for (const phone of [phones.A, phones.B])
            expect({ phone: phone.name, mood: (await phone.mood.getEntry(day))?.mood }).toEqual({ phone: phone.name, mood: 'D' });
    });

    /** Holds the phone's outbox writes until `release()`: its changes are made but not yet queued. */
    function holdQueueing(phone) {
        let release;
        const held = new Promise((resolve) => {
            release = resolve;
        });
        const enqueue = phone.outbox.enqueueSyncOperation;
        const spy = jest.spyOn(phone.outbox, 'enqueueSyncOperation').mockImplementation(async (op) => {
            await held;
            return enqueue(op);
        });
        return async () => {
            release();
            spy.mockRestore();
            await settle();
        };
    }

    // Rows 44, 46 and 49: a change counts as queued from the moment it is made, through the times the
    // bridge notes, because its outbox write can land after a pull has read the outbox.
    it('a check-off cleared while its upload is still being queued stays cleared through a pull', async () => {
        phones = createPhones();
        const [habitId] = HABITS;
        const day = '2026-03-01';
        tick();
        await phones.B.habits.toggleHabitForDate(day, habitId);
        await settle();
        await sync(phones.B);
        await sync(phones.A);
        // B clears and checks it again, so A's next pull, which reads from its cursor, reads the row.
        for (let i = 0; i < 2; i += 1) {
            tick();
            await phones.B.habits.toggleHabitForDate(day, habitId);
            await settle();
        }
        await sync(phones.B);
        const release = holdQueueing(phones.A);
        tick();
        await phones.A.habits.toggleHabitForDate(day, habitId);
        await settle();
        await sync(phones.A); // reads the cloud's older check and an outbox without A's clear
        expect(await phoneCheckOffs(phones.A)).toEqual([]);
        await release();
        await syncUntilQuiet(phones);
        expect({ A: await phoneCheckOffs(phones.A), B: await phoneCheckOffs(phones.B) }).toEqual({ A: [], B: [] });
    });

    it('a reminder deleted while its upload is still being queued stays deleted through a pull', async () => {
        phones = createPhones();
        const day = '2026-03-01';
        tick();
        const [item] = await phones.B.reminders.addTaskForDate(day, 'Call the bank');
        await settle();
        await sync(phones.B);
        await sync(phones.A);
        // B marks it done, so A's next pull, which reads from its cursor, reads the row.
        tick();
        await phones.B.reminders.setTaskDoneForDate(day, item.id, true);
        await settle();
        await sync(phones.B);
        const release = holdQueueing(phones.A);
        tick();
        await phones.A.reminders.deleteTaskForDate(day, item.id);
        await settle();
        await sync(phones.A); // reads the cloud's live reminder and an outbox without A's delete
        expect(await reminderView(phones.A)).toEqual({});
        await release();
        await syncUntilQuiet(phones);
        expect({ A: await reminderView(phones.A), B: await reminderView(phones.B) }).toEqual({ A: {}, B: {} });
    });

    // A sign-out wipes the phone, and the wipe forgets the noted times: they were about data the phone
    // no longer holds, and they would hold back the account's own rows when its person signs back in.
    it("a phone that signs out and back in gets the account's check-offs and reminders back", async () => {
        phones = { A: createDevice('A', { notesOn: true }), B: createDevice('B', { notesOn: true, signedIn: false }) };
        const [habitId] = HABITS;
        const day = '2026-03-01';
        tick();
        await phones.A.habits.toggleHabitForDate(day, habitId);
        const [item] = await phones.A.reminders.addTaskForDate(day, 'Call the bank');
        await settle();
        await sync(phones.A);
        tick();
        await phones.A.signOut();
        expect({ checkOffs: await phoneCheckOffs(phones.A), reminders: await reminderView(phones.A) }).toEqual({ checkOffs: [], reminders: {} });
        tick();
        await phones.A.signIn();
        await settle();
        expect({ checkOffs: await phoneCheckOffs(phones.A), reminders: await reminderView(phones.A) })
            .toEqual({ checkOffs: [checkOff(day, habitId)], reminders: { [day]: [`${item.id} open -`] } });
    });

    // Gate 8: the wipe at sign-out clears the download cursors with the rows they had passed, so the
    // first pull after signing back in reads everything, not only what changed since the last pull.
    it('gate 8: a phone that signs out after its downloads caught up gets everything back', async () => {
        phones = { A: createDevice('A', { notesOn: true }), B: createDevice('B', { notesOn: true, signedIn: false }) };
        const [habitId] = HABITS;
        const day = '2026-03-01';
        tick();
        await phones.A.habits.toggleHabitForDate(day, habitId);
        await phones.A.mood.upsertEntry({ date: day, mood: 'B', note: '' });
        await settle();
        await sync(phones.A);
        await sync(phones.A);
        tick();
        await phones.A.signOut();
        tick();
        await phones.A.signIn();
        await settle();
        expect({ checkOffs: await phoneCheckOffs(phones.A), mood: (await phones.A.mood.getEntry(day))?.mood ?? null })
            .toEqual({ checkOffs: [checkOff(day, habitId)], mood: 'B' });
    });

    // Gate 8: a pull saves its cursors only after it has merged what it read, so a pull that fails
    // partway leaves them where they were and the next pull reads the same changes again.
    it("gate 8: a change a failed pull didn't merge is downloaded by the next pull", async () => {
        phones = createPhones();
        await syncUntilQuiet(phones);
        const day = '2026-03-02';
        tick();
        await phones.B.mood.upsertEntry({ date: day, mood: 'A', note: '' });
        await settle();
        await sync(phones.B);
        mockCloud.failReadOnce.add('habit_selections');
        await sync(phones.A);
        expect(await phones.A.mood.getEntry(day)).toBeNull();
        await sync(phones.A);
        expect((await phones.A.mood.getEntry(day))?.mood).toBe('A');
    });

    // Gate 8: a pull reads only rows changed at or after the last pull's watermark, the oldest write
    // still in progress. So a change whose upload commits after a later change's is read next time.
    it('gate 8: a change whose upload commits after a later one is still downloaded', async () => {
        phones = createPhones();
        await syncUntilQuiet(phones);
        await save(phones.A, '2026-03-01', 'A', 'from A');
        let releaseA;
        const held = new Promise((resolve) => (releaseA = resolve));
        mockCloud.setRequestGate(async (r) => {
            if (r.from === 'A' && r.op === 'upsert' && r.table === 'mood_entries')
                await held;
        });
        tick();
        const aSyncing = phones.A.engine.runSyncCycle(SESSION);
        await settle();
        await save(phones.B, '2026-03-02', 'B', 'from B');
        await sync(phones.B); // B's change commits while A's is still in progress
        await sync(phones.B); // B reads its own change, which is newer than A's
        releaseA();
        await aSyncing;
        mockCloud.setRequestGate(null);
        await sync(phones.B);
        expect(await phoneView(phones.B)).toEqual({ '2026-03-01': { mood: 'A', note: 'from A' }, '2026-03-02': { mood: 'B', note: 'from B' } });
    });

    // Gate 8: the watermark is read before the rows. Read after them, a change committed in between
    // would sit below the next pull's start and never be downloaded.
    it('gate 8: a change committed while the other phone is mid-pull is still downloaded', async () => {
        phones = createPhones();
        await syncUntilQuiet(phones);
        let atWatermark;
        const bReachedWatermark = new Promise((resolve) => (atWatermark = resolve));
        let releaseB;
        const held = new Promise((resolve) => (releaseB = resolve));
        mockCloud.setRequestGate(async (r) => {
            if (r.from === 'B' && r.op === 'rpc') {
                atWatermark();
                await held;
            }
        });
        tick();
        const bSyncing = phones.B.engine.runSyncCycle(SESSION);
        await bReachedWatermark;
        await save(phones.A, '2026-03-01', 'A', 'from A');
        await sync(phones.A);
        releaseB();
        await bSyncing;
        mockCloud.setRequestGate(null);
        await sync(phones.B);
        expect(await phoneView(phones.B)).toEqual({ '2026-03-01': { mood: 'A', note: 'from A' } });
    });

    // A pull applies every note it reads, whatever the switch says (decision 20), so turning note sync
    // on reads nothing again. The uploads it queues change no row the cloud already has.
    it('gate 8: a sync with nothing new downloads nothing, before or after turning note sync on', async () => {
        phones = { A: createDevice('A', { notesOn: 'settings' }), B: createDevice('B', { notesOn: 'settings' }) };
        await save(phones.A, '2026-03-01', 'A', '');
        await syncUntilQuiet(phones);
        const served = () => mockCloud.rowsServed.mood_entries ?? 0;
        let before = served();
        await sync(phones.B);
        expect(served() - before).toBe(0);
        tick();
        await phones.B.journalNotes.setSyncJournalNotes(true);
        await settle();
        before = served();
        await sync(phones.B);
        await sync(phones.B);
        expect(served() - before).toBe(0);
    });

    it('row 41: signing in keeps every mood, check-off, goal and reminder either phone holds', async () => {
        await fc.assert(fc.asyncProperty(fc.array(beforeSignIn, { maxLength: 10 }), fc.option(signInChange, { nil: null }), fc.constantFrom(0, 0, MINUTE, HOUR, DAY), fc.scheduler(), async (commands, generated, behind, s) => {
            // Row 86: B's clock may read behind while it signs in. A phone can only order its changes after
            // what it has seen, so then the account holds all of A's first, and a change B makes lands
            // once the sign-in has pulled.
            const during = behind > 0 && generated?.at === 'request' ? null : generated;
            clock = START;
            jest.setSystemTime(clock);
            phones = { A: createDevice('A', { notesOn: true }), B: createDevice('B', { notesOn: true, signedIn: false }) };
            // Row 37: tiny pages, so every read pages under every interleaving.
            mockCloud.limits.maxRows = 2;
            try {
                // Row 71: per day, A's last change of any kind, its last grade change, and its last delete.
                const aDays = {};
                const aToggles = new Map();
                let n = 0;
                for (const c of commands) {
                    if (applyFault(c))
                        continue;
                    const phone = phones[c.device];
                    if (c.type === 'sync') {
                        await sync(phone);
                        continue;
                    }
                    const at = tick();
                    if (c.type === 'save') {
                        const held = await phone.mood.getEntry(c.date);
                        await phone.mood.upsertEntry({ date: c.date, mood: c.mood, note: c.note });
                        if (c.device === 'A') {
                            const d = (aDays[c.date] ??= {});
                            if (!held || held.mood !== c.mood || (held.note ?? '') !== c.note)
                                d.keep = at;
                            if (!held || held.mood !== c.mood)
                                d.grade = { mood: c.mood, at };
                        }
                    }
                    else if (c.type === 'delete') {
                        if (await phone.mood.getEntry(c.date)) {
                            await phone.mood.deleteEntry(c.date);
                            (aDays[c.date] ??= {}).deleted = at;
                        }
                    }
                    else if (c.type === 'toggle') {
                        const { habitIdsForDate } = await phone.habits.toggleHabitForDate(c.date, c.habit);
                        if (c.device === 'A')
                            aToggles.set(checkOff(c.date, c.habit), habitIdsForDate.includes(c.habit));
                    }
                    else if (c.type === 'add') {
                        await phone.reminders.addTaskForDate(c.date, `Reminder ${(n += 1)}`);
                    }
                    else if (c.type === 'track') {
                        await phone.tracked.setHabitTracked(c.habit, c.on);
                    }
                    else {
                        await phone.goals.upsertGoal({ id: `${c.device}-goal-${(n += 1)}`, type: 'habit', title: `Goal ${n}`, progress: { currentValue: 0, targetValue: 1000, unit: '', frequency: 'daily' }, durationDays: null });
                    }
                    await settle();
                }
                // The change needs something of B's to act on, and the merge runs only when B made something.
                if (during) {
                    const { type, date: day } = during.change;
                    const needsReminder = type === 'deleteReminder' || type === 'doneReminder';
                    const needsGoal = type === 'logGoal' || type === 'deleteGoal';
                    tick();
                    if (needsGoal && (await phones.B.goals.getGoals()).length === 0)
                        await phones.B.goals.upsertGoal({ id: `B-goal-${(n += 1)}`, type: 'habit', title: `Goal ${n}`, progress: { currentValue: 0, targetValue: 1000, unit: '', frequency: 'daily' }, durationDays: null });
                    else if (needsReminder && (await phones.B.reminders.getTasksForDate(day)).length === 0)
                        await phones.B.reminders.addTaskForDate(day, `Reminder ${(n += 1)}`);
                    else if (during.at === 'merge' && !needsGoal && !needsReminder && Object.keys(await reminderView(phones.B)).length === 0)
                        await phones.B.reminders.addTaskForDate(DATES[0], `Reminder ${(n += 1)}`);
                    await settle();
                }
                // Row 7: a phone that was never signed in queues nothing, so none of its notes can leave it early.
                expect(await phones.B.outbox.peekOutbox()).toEqual([]);
                // What each side holds when B signs in: B's own things, and A's last word on each record.
                const bMoods = await moodsWithTimes(phones.B);
                const bCheckOffs = await phoneCheckOffs(phones.B);
                const bReminders = await reminderView(phones.B);
                const aReminders = await reminderView(phones.A);
                const goalIds = async (phone) => (await phone.goals.getGoals()).map((g) => g.id);
                const expectedGoalIds = [...new Set([...(await goalIds(phones.A)), ...(await goalIds(phones.B))])].sort();
                mockCloud.failReadOnce.clear();
                mockCloud.failWriteOnce.clear();
                if (behind > 0) {
                    await sync(phones.A);
                    await sync(phones.A);
                }
                // Row 86: the newest check-off change the account holds as B starts to sign in.
                const accountNewest = Math.max(0, ...(mockCloud.tables.habit_selections ?? []).map((row) => row.updated_at_ms));
                tick();
                let changed = null;
                const mergeCheckOffs = phones.B.habits.mergeHabitSelectionsForSync;
                if (during?.at === 'merge') {
                    // Only the sign-in's own merge goes through this export; a pull holds its own reference.
                    jest.spyOn(phones.B.habits, 'mergeHabitSelectionsForSync').mockImplementation(async (merge) => {
                        await mergeCheckOffs(merge);
                        changed = await changeDuringSignIn(during.change);
                        tick();
                    });
                }
                // Design §8: of check-offs and reminders, only the ones the phone made go up at sign-in.
                const uploaded = { habit_selections: [], reminder_items: [] };
                mockCloud.setWriteObserver(({ table, rows, from }) => {
                    if (from === 'B' && uploaded[table])
                        uploaded[table].push(...rows);
                });
                try {
                    await withClockOffset(-behind, () => scheduled(s, () => Promise.all([
                        phones.B.signIn(),
                        ...(during?.at === 'request' ? [s.schedule(Promise.resolve(), 'B changes during its sign-in').then(async () => { changed = await changeDuringSignIn(during.change); })] : []),
                    ])));
                }
                finally {
                    mockCloud.setWriteObserver(null);
                    if (during?.at === 'merge')
                        phones.B.habits.mergeHabitSelectionsForSync.mockRestore();
                }
                await settle();
                if (changed)
                    await expectChangeShown(changed);
                const ownCheckOffs = new Set([...bCheckOffs, ...(changed?.type === 'toggle' ? [checkOff(changed.date, changed.habit)] : [])]);
                const ownReminders = new Set([...Object.values(bReminders).flat().map((item) => item.split(' ')[0]), ...(changed?.id && /Reminder|add/.test(changed.type) ? [changed.id] : [])]);
                expect({ notOwnCheckOffs: uploaded.habit_selections.map((row) => checkOff(row.date, row.habit_id)).filter((key) => !ownCheckOffs.has(key)) }).toEqual({ notOwnCheckOffs: [] });
                expect({ notOwnReminders: uploaded.reminder_items.map((row) => row.id).filter((id) => !ownReminders.has(id)) }).toEqual({ notOwnReminders: [] });
                // Rows 48 and 86: they go up as changes made now, later than all the account held, whatever B's clock reads.
                expect({ behind, notNewest: uploaded.habit_selections.filter((row) => !(row.updated_at_ms > accountNewest)).map((row) => checkOff(row.date, row.habit_id)) }).toEqual({ behind, notNewest: [] });
                await syncUntilQuiet(phones);

                // Row 71: a day stays if its last change on either side is later than A's delete, and keeps the
                // grade of the last grade change on either side; A's delete keeps the grade it removed.
                const expectedMoods = {};
                for (const day of DATES) {
                    const a = aDays[day];
                    const b = bMoods[day];
                    const keeps = [a?.keep, b?.at].filter((t) => t !== undefined);
                    if (keeps.length === 0 || Math.max(...keeps) < (a?.deleted ?? -Infinity))
                        continue;
                    const grades = [a?.grade, b && { mood: b.mood, at: b.moodAt }].filter(Boolean);
                    expectedMoods[day] = grades.reduce((x, y) => (y.at > x.at ? y : x)).mood;
                }
                const expectedCheckOffs = [...new Set([...bCheckOffs, ...[...aToggles].filter(([, on]) => on).map(([key]) => key)])].sort();
                const expectedReminders = {};
                for (const view of [aReminders, bReminders]) {
                    for (const [day, items] of Object.entries(view))
                        expectedReminders[day] = [...(expectedReminders[day] ?? []), ...items].sort();
                }
                // The change made during the sign-in is the newest of all, so it decides its record.
                if (changed?.type === 'save' && changed.gradeChanged)
                    expectedMoods[changed.date] = changed.mood;
                if (changed?.type === 'toggle') {
                    const key = checkOff(changed.date, changed.habit);
                    expectedCheckOffs.splice(0, expectedCheckOffs.length, ...[...expectedCheckOffs.filter((k) => k !== key), ...(changed.checked ? [key] : [])].sort());
                }
                if (changed?.type === 'add')
                    expectedReminders[changed.date] = [...(expectedReminders[changed.date] ?? []), `${changed.id} open -`].sort();
                if (changed?.type === 'deleteReminder') {
                    expectedReminders[changed.date] = (expectedReminders[changed.date] ?? []).filter((item) => !item.startsWith(`${changed.id} `));
                    if (expectedReminders[changed.date].length === 0)
                        delete expectedReminders[changed.date];
                }
                if (changed?.type === 'doneReminder')
                    expectedReminders[changed.date] = expectedReminders[changed.date].map((item) => (item.startsWith(`${changed.id} `) ? `${changed.id} done -` : item)).sort();
                // A goal deleted during the sign-in is gone; one made on A while B wasn't looking stays.
                const goalIdsAfter = changed?.type === 'deleteGoal' ? expectedGoalIds.filter((id) => id !== changed.id) : expectedGoalIds;
                // Row 76: a habit B had checked off before signing in stays tracked, over the account's older switch.
                const checkedOnB = [...new Set(bCheckOffs.map((key) => key.split(' ')[1]))].sort();
                for (const phone of [phones.A, phones.B]) {
                    const tracked = await phone.tracked.getTrackedHabitIds();
                    expect({ phone: phone.name, tracked: checkedOnB.filter((id) => tracked.includes(id)) }).toEqual({ phone: phone.name, tracked: checkedOnB });
                    expect(gradesOnly(await phoneView(phone))).toEqual(expectedMoods);
                    expect(await phoneCheckOffs(phone)).toEqual(expectedCheckOffs);
                    expect(await reminderView(phone)).toEqual(expectedReminders);
                    expect((await goalIds(phone)).sort()).toEqual(goalIdsAfter);
                    if (changed?.type === 'logGoal')
                        expect({ phone: phone.name, logged: (await phone.goals.getGoalById(changed.id))?.history.some((h) => h.date === changed.date) }).toEqual({ phone: phone.name, logged: true });
                    expect(await phone.outbox.peekOutbox()).toEqual([]);
                }
            }
            finally {
                teardown(phones);
                phones = null;
            }
        }), { numRuns: Math.round((RUNS * 2) / 3), ...REPLAY });
    }, RUN_TIMEOUT);
});

const MINUTE = 60 * 1000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const CLOCK_REMINDERS = ['Call the bank', 'Water the plants'];
/**
 * Row 86: a change on a phone whose clock reads up to a day off, a different amount each time, so the
 * same phone can run ahead for one change and behind for the next. Each kind of change sync orders by
 * time: a day's grade and note, a deleted day, a check-off, a tracked habit, a goal's name, status and
 * length, a day logged on it, a deleted goal, a reminder's done state and time, the day's order, a
 * deleted reminder, and a shared setting.
 */
const clockChange = fc.record({
    device,
    offset: fc.constantFrom(-DAY, -HOUR, -MINUTE, -1000, 0, 1000, MINUTE, HOUR, DAY),
    change: fc.oneof(
        fc.record({ kind: fc.constant('save'), date, mood: fc.constantFrom(...GRADES), note: fc.constantFrom(...NOTES) }),
        fc.record({ kind: fc.constant('deleteDay'), date }),
        fc.record({ kind: fc.constant('check'), date, habit, checked: fc.boolean() }),
        fc.record({ kind: fc.constant('track'), habit, on: fc.boolean() }),
        fc.record({ kind: fc.constant('goalStatus'), pause: fc.boolean() }),
        fc.record({ kind: fc.constant('goalLength'), days: fc.constantFrom(7, 30, null) }),
        fc.record({ kind: fc.constant('goalName'), title: fc.constantFrom('Run', 'Run 5k', 'Walk') }),
        fc.record({ kind: fc.constant('goalLog'), date, value: fc.constantFrom(1, 2, 3) }),
        fc.record({ kind: fc.constant('goalDelete') }),
        fc.record({ kind: fc.constant('reorder') }),
        fc.record({ kind: fc.constant('reminderDone'), title: fc.constantFrom(...CLOCK_REMINDERS), done: fc.boolean() }),
        fc.record({ kind: fc.constant('reminderTime'), title: fc.constantFrom(...CLOCK_REMINDERS), minutes: fc.constantFrom(null, 540, 1200) }),
        fc.record({ kind: fc.constant('deleteReminder'), title: fc.constantFrom(...CLOCK_REMINDERS) }),
        fc.record({ kind: fc.constant('appearance'), mode: fc.constantFrom('light', 'dark', 'system') }),
        // Row 87: the server expires the phone's access token, which its clock says is still good.
        fc.record({ kind: fc.constant('tokenExpires') }),
    ),
});

/** A goal and a day of reminders, made on `phone` before the run's changes. */
async function seedClockRun(phone) {
    tick();
    await phone.goals.upsertGoal({ id: GOAL_IDS[0], type: 'habit', title: 'Run', progress: { currentValue: 0, targetValue: 1000, unit: '', frequency: 'daily' }, durationDays: null });
    for (const title of CLOCK_REMINDERS) {
        tick();
        await phone.reminders.addTaskForDate(DATES[0], title);
    }
    await settle();
}

/** One change, as its screen makes it: a goal is paused only while active and resumed only while not. */
async function applyClockChange(phone, c) {
    const reminder = async () => (await phone.reminders.getTasksForDate(DATES[0])).find((item) => item.title === c.title);
    const goal = () => phone.goals.getGoalById(GOAL_IDS[0]);
    if (c.kind === 'save') {
        const opened = await editorOpens(phone, c.date);
        await phone.mood.upsertEntry({ date: c.date, mood: c.mood, note: c.note, baseMood: opened.mood, baseNote: opened.note });
    }
    else if (c.kind === 'deleteDay' && (await phone.mood.getEntry(c.date)))
        await phone.mood.deleteEntry(c.date);
    else if (c.kind === 'check')
        await phone.habits.setHabitChecked(c.date, c.habit, c.checked);
    else if (c.kind === 'track')
        await phone.tracked.setHabitTracked(c.habit, c.on);
    else if (c.kind === 'goalStatus') {
        const status = (await goal())?.status;
        if (c.pause && status === 'active')
            await phone.goals.archiveGoal(GOAL_IDS[0]);
        else if (!c.pause && status && status !== 'active')
            await phone.goals.resumeGoal(GOAL_IDS[0]);
    }
    else if (c.kind === 'goalLength' && (await goal()))
        await phone.goals.setGoalLength(GOAL_IDS[0], c.days);
    else if (c.kind === 'goalName' && (await goal()) && (await goal()).title !== c.title)
        await phone.goals.upsertGoal({ ...(await goal()), title: c.title });
    else if (c.kind === 'goalLog' && (await goal()))
        await phone.goals.addGoalProgress(GOAL_IDS[0], c.date, c.value);
    else if (c.kind === 'goalDelete' && (await goal()))
        await phone.goals.deleteGoal(GOAL_IDS[0]);
    else if (c.kind === 'reorder') {
        const open = (await phone.reminders.getTasksForDate(DATES[0])).filter((item) => !item.done);
        await phone.reminders.reorderOpenTasksForDate(DATES[0], open.map((item) => item.id).reverse());
    }
    else if (c.kind === 'reminderDone' && (await reminder()))
        await phone.reminders.setTaskDoneForDate(DATES[0], (await reminder()).id, c.done);
    else if (c.kind === 'reminderTime' && (await reminder()))
        await phone.reminders.setTaskReminderForDate(DATES[0], (await reminder()).id, c.minutes);
    else if (c.kind === 'deleteReminder' && (await reminder()))
        await phone.reminders.deleteTaskForDate(DATES[0], (await reminder()).id);
    else if (c.kind === 'appearance')
        await phone.settings.setAppearancePreference(c.mode);
    else if (c.kind === 'tokenExpires' && phone.name !== 'R')
        mockCloud.loginExpired.add(phone.name);
    await settle();
}

/** What a person sees on `phone` of everything a clock change touches. Reminders by title: each phone makes its own ids. */
async function clockView(phone) {
    const goal = await phone.goals.getGoalById(GOAL_IDS[0]);
    return {
        moods: await phoneView(phone),
        checkOffs: await phoneCheckOffs(phone),
        tracked: [...(await phone.tracked.getTrackedHabitIds())].sort(),
        goal: goal && { title: goal.title, status: goal.status, length: goal.durationDays, days: Object.fromEntries(goal.history.map((h) => [h.date, h.value])) },
        // In the order the day shows them.
        reminders: (await phone.reminders.getTasksForDate(DATES[0])).map((item) => ({ title: item.title, done: item.done, minutes: item.reminderMinutes })),
        appearance: (await phone.settings.getSettings()).appearance,
    };
}

describe('two phones, one account: phone clocks set wrong', () => {
    // Row 86: each change is made on a phone that has synced everything before it, so it comes after
    // all of them, whatever the clocks read. The phones and a new one must then end as a single phone
    // would that made the same changes in the same order on a right clock.
    it('row 86: with clocks up to a day off, each change made after a full sync wins, as on one phone', async () => {
        // Half the runs put every change on one day and one habit, so two changes to the same thing, the
        // second on a clock behind the first, come up often. Measured on 2026-12-10, runs of 300 with the
        // bug put back: a save stamped from the phone's clock (CK11) was caught in 4 of 8 runs this way
        // and 1 of 5 without, a check-off (CK13) in 5 of 5 and 2 of 5, and a goal's delete (CK19), once
        // deletes were among the changes, in 3 of 3 against 0 of 5.
        const runs = fc.tuple(fc.array(clockChange, { maxLength: 10 }), fc.boolean()).map(([changes, crowd]) => (crowd
            ? changes.map((c) => ({ ...c, change: { ...c.change, ...(c.change.date ? { date: DATES[0] } : {}), ...(c.change.habit ? { habit: HABITS[0] } : {}) } }))
            : changes));
        await fc.assert(fc.asyncProperty(runs, async (changes) => {
            clock = START;
            jest.setSystemTime(clock);
            clockOffsets.clear();
            phones = createPhones();
            mockCloud.limits.maxRows = 2;
            try {
                await seedClockRun(phones.A);
                await syncUntilQuiet(phones);
                for (const { device: name, offset, change } of changes) {
                    // The phone's clock reads `offset` off from now on, for its syncs too.
                    clockOffsets.set(name, offset);
                    await withClockOffset(offset, async () => {
                        tick();
                        await applyClockChange(phones[name], change);
                    });
                    await syncUntilQuiet(phones);
                }
                clockOffsets.clear();
                const restored = await newPhone();
                phones.R = createDevice('R', { notesOn: true, signedIn: false });
                await seedClockRun(phones.R);
                for (const { change } of changes) {
                    tick();
                    await applyClockChange(phones.R, change);
                }
                const expected = await clockView(phones.R);
                expect({ A: await clockView(phones.A), B: await clockView(phones.B), C: await clockView(restored) })
                    .toEqual({ A: expected, B: expected, C: expected });
            }
            finally {
                teardown(phones);
                phones = null;
            }
        }), { numRuns: RUNS, ...REPLAY });
    }, RUN_TIMEOUT);
});

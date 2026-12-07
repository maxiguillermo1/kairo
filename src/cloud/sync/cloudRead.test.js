/**
 * @fileoverview selectAllRows and selectUserRow against the shared PostgREST fake (audit row 37).
 */
import { readSyncWatermark, rowsAfterFilter, selectAllRows, selectUserRow } from './cloudRead';
import { toLocalDayKey } from '../../lib/utils/date';
const { createFakePostgrest } = require('./testing/fakePostgrest');

const USER_ID = 'user-1';
const days = (count) => Array.from({ length: count }, (_, i) => toLocalDayKey(new Date(2016, 0, 1 + i)));
const moodRows = (count, userId = USER_ID) => days(count).map((date) => ({ user_id: userId, date, mood: 'B' }));
const habitKey = (row) => `${row.date}|${row.habit_id}`;

let cloud;
beforeEach(() => {
    cloud = createFakePostgrest();
});

const readMoods = () => selectAllRows(cloud.client, 'mood_entries', { userId: USER_ID, columns: 'date,mood', key: ['date'] });
const readHabits = () => selectAllRows(cloud.client, 'habit_selections', { userId: USER_ID, columns: 'date,habit_id', key: ['date', 'habit_id'] });

describe('selectAllRows', () => {
    it('reads every row when a table passes the server cap', async () => {
        cloud.tables.mood_entries = moodRows(2524);
        const rows = await readMoods();
        expect(rows.map((r) => r.date)).toEqual(days(2524));
        expect(cloud.reads.mood_entries).toBe(3);
    });

    it('reads every row when the server returns fewer rows than a page', async () => {
        cloud.limits.maxRows = 300;
        cloud.tables.mood_entries = moodRows(1000);
        expect(await readMoods()).toHaveLength(1000);
        expect(cloud.reads.mood_entries).toBe(4);
    });

    it('needs one request for a table that fits in a page, and for an empty one', async () => {
        cloud.tables.mood_entries = moodRows(10);
        expect(await readMoods()).toHaveLength(10);
        expect(cloud.reads.mood_entries).toBe(1);
        expect(await selectAllRows(cloud.client, 'goals', { userId: USER_ID, columns: 'id', key: ['id'] })).toEqual([]);
        expect(cloud.reads.goals).toBe(1);
    });

    it("reads only the user's rows", async () => {
        cloud.tables.mood_entries = [...moodRows(1500, 'someone-else'), ...moodRows(1200)];
        const rows = await readMoods();
        expect(rows).toHaveLength(1200);
        expect(cloud.reads.mood_entries).toBe(2);
    });

    it('pages a two-column key whose values hold characters PostgREST reserves', async () => {
        cloud.limits.maxRows = 7;
        const goalIds = ['a,b', 'c"d', 'e\\f', 'g(h).i:j', 'plain'];
        cloud.tables.goal_progress = goalIds.flatMap((goal_id) => days(30).map((date) => ({ user_id: USER_ID, goal_id, date, value: 1 })));
        const rows = await selectAllRows(cloud.client, 'goal_progress', { userId: USER_ID, columns: 'goal_id,date', key: ['goal_id', 'date'] });
        expect(new Set(rows.map((r) => `${r.goal_id}|${r.date}`)).size).toBe(150);
        expect(rows).toHaveLength(150);
    });

    it('does not skip a row when another device deletes one the read already passed', async () => {
        cloud.tables.habit_selections = days(2000).map((date) => ({ user_id: USER_ID, date, habit_id: 'workout' }));
        cloud.afterEachRead('habit_selections', (n) => {
            if (n === 1)
                cloud.tables.habit_selections.splice(0, 1);
        });
        const read = new Set((await readHabits()).map(habitKey));
        const unread = cloud.tables.habit_selections.filter((row) => !read.has(habitKey(row)));
        expect(unread).toEqual([]);
    });

    it('includes a row another device adds ahead of the read', async () => {
        cloud.tables.habit_selections = days(1500).map((date) => ({ user_id: USER_ID, date, habit_id: 'workout' }));
        cloud.afterEachRead('habit_selections', (n) => {
            if (n === 1)
                cloud.tables.habit_selections.push({ user_id: USER_ID, date: '2030-01-01', habit_id: 'meditate' });
        });
        const rows = await readHabits();
        expect(rows).toHaveLength(1501);
        expect(rows[rows.length - 1]).toEqual({ date: '2030-01-01', habit_id: 'meditate' });
    });

    it('throws the server error', async () => {
        cloud.tables.mood_entries = moodRows(5);
        cloud.failReadOnce.add('mood_entries');
        await expect(readMoods()).rejects.toThrow('read of mood_entries failed');
    });

    it('refuses a column list without the key, which would lose its place', async () => {
        await expect(selectAllRows(cloud.client, 'habit_selections', { userId: USER_ID, columns: 'habit_id', key: ['date', 'habit_id'] }))
            .rejects.toThrow('columns must include the key (date)');
    });
});

// Gate 8: a pull reads only the rows changed at or after the last pull's watermark.
describe('incremental reads', () => {
    it('reads only rows a write stamped at or after the watermark, across pages', async () => {
        cloud.limits.maxRows = 2;
        await cloud.client.from('mood_entries').upsert(moodRows(3), { onConflict: 'user_id,date' });
        const watermark = await readSyncWatermark(cloud.client);
        // A write that changes nothing is skipped, as the database's keep-newer trigger skips it.
        await cloud.client.from('mood_entries').upsert(moodRows(5).slice(1).map((row) => ({ ...row, mood: 'A' })), { onConflict: 'user_id,date' });
        const rows = await selectAllRows(cloud.client, 'mood_entries', { userId: USER_ID, columns: 'date,mood', key: ['date'], since: watermark });
        expect(rows.map((r) => r.date)).toEqual(days(5).slice(1));
    });
    it('gives the oldest write still in progress, so a write that commits late is not passed over', async () => {
        let release;
        cloud.setRequestGate(async (r) => {
            if (r.op === 'upsert')
                await new Promise((resolve) => (release = resolve));
        });
        const slow = cloud.client.from('mood_entries').upsert(moodRows(1), { onConflict: 'user_id,date' });
        await Promise.resolve();
        cloud.setRequestGate(null);
        await cloud.client.from('habit_selections').upsert([{ user_id: USER_ID, date: days(1)[0], habit_id: 'workout' }], { onConflict: 'user_id,date,habit_id' });
        const watermark = await readSyncWatermark(cloud.client);
        release();
        await slow;
        expect(await selectAllRows(cloud.client, 'mood_entries', { userId: USER_ID, columns: 'date,mood', key: ['date'], since: watermark })).toHaveLength(1);
    });
    it('has no watermark when the server has no such function, so the pull reads everything', async () => {
        expect(await readSyncWatermark({ rpc: async () => ({ data: null, error: new Error('Could not find the function') }) })).toBeNull();
    });
});

describe('rowsAfterFilter', () => {
    it('quotes each value and escapes quotes and backslashes', () => {
        expect(rowsAfterFilter(['date', 'habit_id'], { date: '2026-01-01', habit_id: 'a"b\\c' }))
            .toBe('date.gt."2026-01-01",and(date.eq."2026-01-01",habit_id.gt."a\\"b\\\\c")');
    });
});

describe('selectUserRow', () => {
    it("returns the user's row, or null without one", async () => {
        cloud.tables.app_settings = [{ user_id: 'someone-else', settings_json: { a: 1 } }];
        expect(await selectUserRow(cloud.client, 'app_settings', { userId: USER_ID, columns: 'settings_json' })).toBeNull();
        cloud.tables.app_settings.push({ user_id: USER_ID, settings_json: { a: 2 } });
        expect(await selectUserRow(cloud.client, 'app_settings', { userId: USER_ID, columns: 'settings_json' })).toEqual({ settings_json: { a: 2 } });
    });

    it('throws the server error', async () => {
        cloud.failReadOnce.add('app_settings');
        await expect(selectUserRow(cloud.client, 'app_settings', { userId: USER_ID, columns: 'settings_json' })).rejects.toThrow('read of app_settings failed');
    });
});

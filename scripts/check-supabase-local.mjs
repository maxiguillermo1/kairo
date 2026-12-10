#!/usr/bin/env node
/**
 * Runs Kairo's sync reads, the keep-newer rules and row-level security against a local Supabase:
 * audit rows 37, 43 and 51 to 53, and gates 1 and 4 in docs/engineering/SHIP_BAR.md. CI starts the stack with `supabase start` and
 * passes SUPABASE_URL, SUPABASE_ANON_KEY and SUPABASE_SERVICE_ROLE_KEY from `supabase status -o env`.
 *
 * It creates two users and about 18,000 rows, so it refuses any URL that isn't on this machine.
 */
import { createClient } from '@supabase/supabase-js';
import { readSyncWatermark, selectAllRows, selectUserRow } from '../src/cloud/sync/cloudRead.js';
import { MULTI_ROW_TABLES, SINGLE_ROW_TABLES } from '../src/cloud/sync/cloudTables.js';

const url = process.env.SUPABASE_URL?.trim();
const anonKey = process.env.SUPABASE_ANON_KEY?.trim();
const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY?.trim();

if (!url || !anonKey || !serviceKey) {
  console.error('✗ Set SUPABASE_URL, SUPABASE_ANON_KEY and SUPABASE_SERVICE_ROLE_KEY from `supabase status -o env`.');
  process.exit(1);
}
const { hostname } = new URL(url);
if (!['127.0.0.1', 'localhost', '[::1]'].includes(hostname)) {
  console.error(`✗ ${hostname} is not this machine. This check writes users and rows, so it only runs against a local Supabase.`);
  process.exit(1);
}

let failures = 0;
function check(ok, message, detail) {
  if (ok) console.log(`✓ ${message}`);
  else {
    failures += 1;
    console.error(`✗ ${message}${detail === undefined ? '' : ` (${detail})`}`);
  }
}

const options = { auth: { persistSession: false, autoRefreshToken: false } };
const admin = createClient(url, serviceKey, options);

/** `count` consecutive day keys from 2016-01-01, built in UTC so no time zone can shift them. */
function dayKeys(count) {
  const pad = (n) => String(n).padStart(2, '0');
  return Array.from({ length: count }, (_, i) => {
    const d = new Date(Date.UTC(2016, 0, 1 + i));
    return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`;
  });
}

async function signedInUser(label) {
  const email = `kairo-check-${label}-${Date.now()}@example.com`;
  const password = `Kairo-${label}-${Math.random().toString(36).slice(2)}-9`;
  const { data, error } = await admin.auth.admin.createUser({ email, password, email_confirm: true });
  if (error) throw new Error(`creating user ${label}: ${error.message}`);
  const client = createClient(url, anonKey, options);
  const { error: signInError } = await client.auth.signInWithPassword({ email, password });
  if (signInError) throw new Error(`signing in user ${label}: ${signInError.message}`);
  return { id: data.user.id, client };
}

/** Inserts as the service role, which bypasses row-level security, 500 rows a request. */
async function seed(table, rows) {
  for (let i = 0; i < rows.length; i += 500) {
    const { error } = await admin.from(table).insert(rows.slice(i, i + 500));
    if (error) throw new Error(`seeding ${table}: ${error.message}`);
  }
}

const HABITS = ['workout', 'read_book', 'meditate'];
// Goal ids with every character PostgREST reserves in a filter, plus a quote, a backslash and a space.
const GOAL_IDS = ['goal-plain', 'a,b', 'c"d', 'e\\f', 'g(h).i:j', 'k l'];

async function seedHistory(userId) {
  const days = dayKeys(3650);
  await seed('mood_entries', days.map((date, i) => ({
    user_id: userId, date, mood: 'B', note: '', created_at_ms: i + 1, updated_at_ms: i + 1,
  })));
  await seed('habit_selections', days.flatMap((date) => HABITS.map((habit_id) => ({ user_id: userId, date, habit_id, updated_at_ms: 1 }))));
  await seed('goals', GOAL_IDS.map((id) => ({ user_id: userId, id, payload_json: { id, type: 'habit', title: id }, updated_at_ms: 1 })));
  await seed('goal_progress', GOAL_IDS.flatMap((goal_id) => days.slice(0, 400).map((date, i) => ({
    user_id: userId, goal_id, date, value: 1, note: '', created_at_ms: i + 1, updated_at_ms: i + 1,
  }))));
  await seed('reminder_items', days.slice(0, 1200).map((date, i) => ({ user_id: userId, id: `r${i}`, date, item_json: { id: `r${i}`, title: 'Water plants', done: false, sortIndex: 0 }, updated_at_ms: 1 })));
  await seed('tracked_habits', [{ user_id: userId, habit_ids: HABITS, updated_at_ms: 1 }]);
  const settings = { appearance: 'dark', calendarMoodStyle: 'fill', moodGradeColorStyle: 'solid', habitsEnabled: true, todayGoalsEnabled: false, todayTodoEnabled: false, todayExtensionsOrder: ['habits', 'goals', 'todo'] };
  await seed('setting_items', Object.entries(settings).map(([key, value]) => ({ user_id: userId, key, value_json: value, updated_at_ms: 1 })));
  await seed('tasks_records', [{ user_id: userId, payload_json: { version: 1, tasksById: {} }, updated_at_ms: 1 }]);
  await seed('insights_reflection_timing', [{ user_id: userId, payload_json: {}, updated_at_ms: 1 }]);
  return { mood_entries: 3650, habit_selections: 10950, goals: 6, goal_progress: 2400, reminder_items: 1200, setting_items: 7 };
}

const keyOf = (key) => (row) => key.map((column) => row[column]).join('\u0000');

async function main() {
  console.log(`Kairo sync against a local Supabase (${url})\n`);
  const users = [];
  try {
    const a = await signedInUser('a');
    users.push(a);
    const b = await signedInUser('b');
    users.push(b);
    const expected = await seedHistory(a.id);
    await seed('mood_entries', dayKeys(5).map((date) => ({ user_id: b.id, date, mood: 'C', note: '', created_at_ms: 1, updated_at_ms: 1 })));

    console.log('Row 37: reads past the row cap');
    const { data: capped, error: cappedError } = await a.client.from('mood_entries').select('date').eq('user_id', a.id);
    check(!cappedError && capped.length === 1000, 'a bare select stops at 1,000 of 3,650 rows, the bug the paged reads fix', cappedError?.message ?? `${capped?.length} rows`);
    for (const [table, spec] of Object.entries(MULTI_ROW_TABLES)) {
      const rows = await selectAllRows(a.client, table, { userId: a.id, ...spec });
      const unique = new Set(rows.map(keyOf(spec.key))).size;
      check(rows.length === expected[table] && unique === rows.length, `pull reads every ${table} row`, `${rows.length} rows, ${unique} unique, expected ${expected[table]}`);
    }
    const progress = await selectAllRows(a.client, 'goal_progress', { userId: a.id, ...MULTI_ROW_TABLES.goal_progress, pageSize: 7 });
    check(new Set(progress.map(keyOf(['goal_id', 'date']))).size === 2400, 'seven-row pages cross goal ids with , . : ( ) " \\ and a space', `${progress.length} rows`);
    for (const [table, columns] of Object.entries(SINGLE_ROW_TABLES)) {
      const row = await selectUserRow(a.client, table, { userId: a.id, columns });
      check(row !== null && columns.split(',').every((column) => column in row), `pull reads the ${table} row`, row ? Object.keys(row).join(',') : 'no row');
    }

    console.log('\nRow 43: the cloud keeps the newer change of a day');
    const day = { user_id: a.id, date: '2031-02-01', note: '', created_at_ms: 1, deleted_at: null };
    const upload = (mood, at) => a.client.from('mood_entries').upsert({ ...day, mood, mood_at_ms: at, updated_at_ms: at }, { onConflict: 'user_id,date' });
    const stored = async () => (await a.client.from('mood_entries').select('mood').eq('user_id', a.id).eq('date', day.date).maybeSingle()).data?.mood;
    await upload('A', 2000);
    const older = await upload('C', 1000);
    check(!older.error && (await stored()) === 'A', 'an older upload succeeds and leaves the newer row in place', older.error?.message ?? await stored());
    const newer = await upload('B', 3000);
    check(!newer.error && (await stored()) === 'B', 'a newer upload replaces it', newer.error?.message ?? await stored());
    const retry = await upload('D', 3000);
    check(!retry.error && (await stored()) === 'D', 'an upload with the same time replaces it, so a retried upload still applies', retry.error?.message ?? await stored());

    console.log('\nRow 44: a cleared check-off stays cleared');
    const checkOff = { user_id: a.id, date: '2031-02-01', habit_id: 'workout' };
    const change = (at, cleared) => a.client.from('habit_selections')
      .upsert({ ...checkOff, updated_at_ms: at, deleted_at: cleared ? new Date(at).toISOString() : null }, { onConflict: 'user_id,date,habit_id' });
    const live = async () => (await a.client.from('habit_selections').select('deleted_at').eq('user_id', a.id).eq('date', checkOff.date).eq('habit_id', checkOff.habit_id).maybeSingle()).data?.deleted_at === null;
    await change(2000, true);
    const staleAdd = await change(1000, false);
    check(!staleAdd.error && !(await live()), "an older phone's check doesn't bring back a check-off cleared later", staleAdd.error?.message);
    const laterAdd = await change(3000, false);
    check(!laterAdd.error && (await live()), 'a later check sets it again', laterAdd.error?.message);

    // User B, so gate 4's count of A's goals is unchanged.
    console.log('\nRow 46: reminders keep the newer change, and a deleted one stays deleted');
    const reminderRow = (title, at, deleted) => ({ user_id: b.id, id: 'reminder-row-46', date: '2031-02-01', item_json: { id: 'reminder-row-46', title }, updated_at_ms: at, deleted_at: deleted ? new Date(at).toISOString() : null });
    const reminderState = async () => (await b.client.from('reminder_items').select('item_json,deleted_at').eq('user_id', b.id).eq('id', 'reminder-row-46').maybeSingle()).data;
    await b.client.from('reminder_items').upsert(reminderRow('Pay rent today', 2000, false), { onConflict: 'user_id,id' });
    const staleReminder = await b.client.from('reminder_items').upsert(reminderRow('Pay rent', 1000, false), { onConflict: 'user_id,id' });
    check(!staleReminder.error && (await reminderState())?.item_json?.title === 'Pay rent today', "an older phone's reminder doesn't replace a later edit", staleReminder.error?.message);
    await b.client.from('reminder_items').upsert(reminderRow('Pay rent today', 3000, true), { onConflict: 'user_id,id' });
    const staleUndelete = await b.client.from('reminder_items').upsert(reminderRow('Pay rent today', 2500, false), { onConflict: 'user_id,id' });
    check(!staleUndelete.error && (await reminderState())?.deleted_at !== null, "an older phone's copy doesn't bring back a reminder deleted later", staleUndelete.error?.message);

    console.log("\nRow 74: a reminder's parts keep their own times");
    const rem74 = (item, at, deleted = false) => ({ user_id: b.id, id: 'reminder-row-74', date: '2031-02-02', item_json: { id: 'reminder-row-74', title: 'Water plants', createdAt: 1000, ...item }, updated_at_ms: at, deleted_at: deleted ? new Date(at).toISOString() : null });
    const rem74State = async () => {
      const row = (await b.client.from('reminder_items').select('item_json,updated_at_ms,deleted_at').eq('user_id', b.id).eq('id', 'reminder-row-74').maybeSingle()).data;
      const it = row?.item_json ?? {};
      return row && `${it.done ? 'done' : 'open'} time=${it.reminderMinutes ?? '-'} order=${it.sortIndex} day@${Number(row.updated_at_ms)}${row.deleted_at ? ' deleted' : ''}`;
    };
    const expectReminder = async (result, expected, message) => {
      const state = await rem74State();
      check(!result.error && state === expected, message, result.error?.message ?? state);
    };
    const remUpsert = (row) => b.client.from('reminder_items').upsert(row, { onConflict: 'user_id,id' });
    await remUpsert(rem74({ done: false, sortIndex: 0, reminderMinutes: null }, 1000));
    await remUpsert(rem74({ done: true, doneAt: 2000, sortIndex: 0, reminderMinutes: null }, 2000));
    await expectReminder(await remUpsert(rem74({ done: false, sortIndex: 1, orderAt: 3000, reminderMinutes: null }, 1000)), 'done time=- order=1 day@2000',
      "a reorder from a phone that missed the newer done keeps the done and takes the order");
    await remUpsert(rem74({ done: true, doneAt: 2000, sortIndex: 1, orderAt: 3000, reminderMinutes: null }, 3500, true));
    await expectReminder(await remUpsert(rem74({ done: false, sortIndex: 0, orderAt: 4000, reminderMinutes: null }, 1000)), 'done time=- order=0 day@3500 deleted',
      "a reorder from a phone that missed the delete doesn't bring the reminder back");
    await expectReminder(await remUpsert(rem74({ done: false, sortIndex: 0, reminderMinutes: 540, remindAt: 5000 }, 5000)), 'done time=540 order=0 day@5000',
      'a later time brings it back, with the newest done');

    console.log('\nRow 76: each tracked habit keeps its newer switch');
    await b.client.from('tracked_habits').delete().eq('user_id', b.id);
    const trackedUpload = (ids, times, at) => b.client.from('tracked_habits').upsert({ user_id: b.id, habit_ids: ids, ...(times ? { habit_times: times } : {}), updated_at_ms: at }, { onConflict: 'user_id' });
    const trackedList = async () => {
      const row = (await b.client.from('tracked_habits').select('habit_ids').eq('user_id', b.id).maybeSingle()).data;
      return row ? [...row.habit_ids].sort().join(',') : 'no row';
    };
    await trackedUpload(['workout', 'meditate', 'read_book'], null, 1000);
    await trackedUpload(['meditate', 'read_book'], { workout: 2000 }, 2000);
    const missedSwitch = await trackedUpload(['workout', 'read_book'], { meditate: 3000 }, 3000);
    const afterMissed = await trackedList();
    check(!missedSwitch.error && afterMissed === 'read_book', "a switch from a phone that missed the other phone's switch keeps both", missedSwitch.error?.message ?? afterMissed);
    const fromBefore = await trackedUpload(['workout', 'meditate'], null, 4000);
    const afterBefore = await trackedList();
    check(!fromBefore.error && afterBefore === 'meditate,workout', 'an upload without switch times, from a build from before, still replaces the list', fromBefore.error?.message ?? afterBefore);

    console.log('\nRow 45: goals keep the newer change, and a deleted goal stays deleted');
    // As the app sends them: a change to the goal moves its fields' time, and a tombstone carries none.
    const goalRow = (title, at, deleted) => ({ user_id: b.id, id: 'goal-row-45', payload_json: { id: 'goal-row-45', title }, fields_at_ms: deleted ? 0 : at, updated_at_ms: at, deleted_at: deleted ? new Date(at).toISOString() : null });
    const goalState = async () => (await b.client.from('goals').select('payload_json,deleted_at').eq('user_id', b.id).eq('id', 'goal-row-45').maybeSingle()).data;
    await b.client.from('goals').upsert(goalRow('Run 5k', 2000, false), { onConflict: 'user_id,id' });
    const staleGoal = await b.client.from('goals').upsert(goalRow('Run', 1000, false), { onConflict: 'user_id,id' });
    check(!staleGoal.error && (await goalState())?.payload_json?.title === 'Run 5k', "an older phone's goal doesn't replace a later edit", staleGoal.error?.message);
    await b.client.from('goals').upsert(goalRow('Run 5k', 3000, true), { onConflict: 'user_id,id' });
    const staleRevive = await b.client.from('goals').upsert(goalRow('Run 5k', 2500, false), { onConflict: 'user_id,id' });
    check(!staleRevive.error && (await goalState())?.deleted_at !== null, "an older phone's copy doesn't bring back a goal deleted later", staleRevive.error?.message);

    console.log("\nRow 72: a goal's fields keep their own time");
    const goal72 = (title, fieldsAt, at, deleted = false) => ({ user_id: b.id, id: 'goal-row-72', payload_json: title ? { id: 'goal-row-72', title } : { id: 'goal-row-72' }, fields_at_ms: fieldsAt, updated_at_ms: at, deleted_at: deleted ? new Date(at).toISOString() : null });
    const goal72State = async () => {
      const row = (await b.client.from('goals').select('payload_json,fields_at_ms,updated_at_ms,deleted_at').eq('user_id', b.id).eq('id', 'goal-row-72').maybeSingle()).data;
      return row && `${row.payload_json?.title ?? '-'}@${Number(row.fields_at_ms)} day@${Number(row.updated_at_ms)}${row.deleted_at ? ' deleted' : ''}`;
    };
    const expectGoal = async (result, expected, message) => {
      const state = await goal72State();
      check(!result.error && state === expected, message, result.error?.message ?? state);
    };
    await b.client.from('goals').upsert(goal72('Run', 1000, 1000), { onConflict: 'user_id,id' });
    await b.client.from('goals').upsert(goal72('Run 5k', 2000, 2000), { onConflict: 'user_id,id' });
    await expectGoal(await b.client.from('goals').upsert(goal72('Run', 1000, 3000), { onConflict: 'user_id,id' }), 'Run 5k@2000 day@3000',
      "a log from a phone that missed the newer change to the goal keeps that change");
    await expectGoal(await b.client.from('goals').upsert(goal72(null, 0, 3500, true), { onConflict: 'user_id,id' }), 'Run 5k@2000 day@3500 deleted',
      'a delete keeps the fields it removed');
    await expectGoal(await b.client.from('goals').upsert(goal72('Run', 1000, 4000), { onConflict: 'user_id,id' }), 'Run 5k@2000 day@4000',
      'a later log brings the goal back with its newest fields');

    console.log("\nRow 77: a goal's status and its length keep their own times");
    const goal77 = (payload, fieldsAt, at) => ({ user_id: b.id, id: 'goal-row-77', payload_json: { id: 'goal-row-77', title: 'Run', ...payload }, fields_at_ms: fieldsAt, updated_at_ms: at, deleted_at: null });
    const goal77State = async () => {
      const row = (await b.client.from('goals').select('payload_json').eq('user_id', b.id).eq('id', 'goal-row-77').maybeSingle()).data;
      return row ? `${row.payload_json.status} ${row.payload_json.durationDays}` : 'no row';
    };
    await b.client.from('goals').upsert(goal77({ status: 'active', durationDays: 7, statusAt: 1000, lengthAt: 1000 }, 1000, 1000), { onConflict: 'user_id,id' });
    await b.client.from('goals').upsert(goal77({ status: 'archived', archivedAt: 2000, durationDays: 7, statusAt: 2000, lengthAt: 1000 }, 2000, 2000), { onConflict: 'user_id,id' });
    const staleLength = await b.client.from('goals').upsert(goal77({ status: 'active', durationDays: 30, statusAt: 1000, lengthAt: 3000 }, 3000, 3000), { onConflict: 'user_id,id' });
    const afterStaleLength = await goal77State();
    check(!staleLength.error && afterStaleLength === 'archived 30', "a new length from a phone that missed the other phone's pause keeps both", staleLength.error?.message ?? afterStaleLength);
    await b.client.from('goals').upsert(goal77({ title: 'Run 5k', status: 'archived', archivedAt: 2000, durationDays: 30, statusAt: 2000, lengthAt: 3000, detailsAt: 4000 }, 4000, 4000), { onConflict: 'user_id,id' });
    const staleTitle = await b.client.from('goals').upsert(goal77({ title: 'Run', status: 'archived', archivedAt: 2000, durationDays: 60, statusAt: 2000, lengthAt: 5000, detailsAt: 1000 }, 5000, 5000), { onConflict: 'user_id,id' });
    const titleNow = (await b.client.from('goals').select('payload_json').eq('user_id', b.id).eq('id', 'goal-row-77').maybeSingle()).data?.payload_json;
    check(!staleTitle.error && titleNow?.title === 'Run 5k' && titleNow?.durationDays === 60, "a new length from a phone that missed the other phone's rename keeps the new name", staleTitle.error?.message ?? JSON.stringify(titleNow));

    console.log('\nRow 50: a setting keeps its newer change');
    const settingRow = (value, at) => ({ user_id: b.id, key: 'appearance', value_json: value, updated_at_ms: at });
    const setting = async () => (await b.client.from('setting_items').select('value_json').eq('user_id', b.id).eq('key', 'appearance').maybeSingle()).data?.value_json;
    await b.client.from('setting_items').upsert(settingRow('dark', 2000), { onConflict: 'user_id,key' });
    const staleSetting = await b.client.from('setting_items').upsert(settingRow('light', 1000), { onConflict: 'user_id,key' });
    check(!staleSetting.error && (await setting()) === 'dark', "an older phone's setting doesn't replace a later change", staleSetting.error?.message ?? await setting());
    const laterSetting = await b.client.from('setting_items').upsert(settingRow('system', 3000), { onConflict: 'user_id,key' });
    check(!laterSetting.error && (await setting()) === 'system', 'a later change replaces it', laterSetting.error?.message ?? await setting());

    console.log('\nGate 4: row-level security');
    const asB = await selectAllRows(b.client, 'mood_entries', { userId: a.id, ...MULTI_ROW_TABLES.mood_entries });
    check(asB.length === 0, "another user reads none of A's entries", `${asB.length} rows`);
    const own = await selectAllRows(b.client, 'mood_entries', { userId: b.id, ...MULTI_ROW_TABLES.mood_entries });
    check(own.length === 5, 'a user reads their own entries', `${own.length} rows`);
    const anon = createClient(url, anonKey, options);
    const { data: anonRows } = await anon.from('mood_entries').select('date').limit(5);
    check(Array.isArray(anonRows) && anonRows.length === 0, 'a signed-out client reads no entries', `${anonRows?.length} rows`);
    const anonDeletion = await anon.rpc('delete_own_account');
    check(anonDeletion.error?.code === '42501', 'a signed-out client is refused delete_own_account by its grant, not only by its own check', anonDeletion.error?.code ?? 'no error');
    const { error: insertError } = await b.client.from('mood_entries').insert({
      user_id: a.id, date: '2030-01-01', mood: 'A', note: 'planted', created_at_ms: 1, updated_at_ms: 1,
    });
    check(Boolean(insertError), "another user can't add an entry to A's history");
    await b.client.from('setting_items').update({ value_json: 'planted' }).eq('user_id', a.id);
    await b.client.from('goals').delete().eq('user_id', a.id);
    const settingsAfter = await selectAllRows(a.client, 'setting_items', { userId: a.id, ...MULTI_ROW_TABLES.setting_items });
    const goalsAfter = await selectAllRows(a.client, 'goals', { userId: a.id, ...MULTI_ROW_TABLES.goals });
    check(settingsAfter.length === 7 && settingsAfter.every((row) => row.value_json !== 'planted'), "another user can't change A's settings", `${settingsAfter.length} rows`);
    check(goalsAfter.length === 6, "another user can't delete A's goals", `${goalsAfter.length} goals left`);

    console.log('\nGate 8: a pull reads only what changed since its watermark');
    const moodRow = (date, extra = {}) => ({ user_id: b.id, date, mood: 'B', note: '', created_at_ms: 1, updated_at_ms: 1, deleted_at: null, ...extra });
    const since = (watermark) => selectAllRows(b.client, 'mood_entries', { userId: b.id, ...MULTI_ROW_TABLES.mood_entries, since: watermark });
    const first = await readSyncWatermark(b.client);
    check(/^\d+$/.test(first ?? ''), 'a signed-in user reads the watermark', first);
    await b.client.from('mood_entries').upsert(moodRow('2031-03-01'), { onConflict: 'user_id,date' });
    const changed = await since(first);
    check(changed.length === 1 && changed[0].date === '2031-03-01', 'only the row changed after the watermark comes back', `${changed.length} rows`);
    const second = await readSyncWatermark(b.client);
    const unchanged = await since(second);
    check(unchanged.length === 0, 'nothing comes back when nothing changed since', `${unchanged.length} rows`);
    const forged = await b.client.from('mood_entries').upsert(moodRow('2031-03-02', { changed_xid: '1' }), { onConflict: 'user_id,date' });
    check(!forged.error && (await since(second)).some((row) => row.date === '2031-03-02'), "the server stamps changed_xid, whatever a client sends", forged.error?.message);
    const anonWatermark = await anon.rpc('sync_watermark');
    check(Boolean(anonWatermark.error), 'a signed-out client cannot read the watermark');

    console.log("\nRows 51 to 53: a day's note keeps its own time (docs/DECISIONS.md § 20)");
    const noteDay = { user_id: a.id, date: '2031-04-01', created_at_ms: 1, deleted_at: null };
    const noteUpload = (fields) => a.client.from('mood_entries').upsert({ ...noteDay, ...fields }, { onConflict: 'user_id,date' });
    const noteState = async (date = noteDay.date) => {
      const row = (await a.client.from('mood_entries').select('mood,note,note_at_ms,deleted_at').eq('user_id', a.id).eq('date', date).maybeSingle()).data;
      return row && `${row.mood} "${row.note}" @${Number(row.note_at_ms)}${row.deleted_at ? ' deleted' : ''}`;
    };
    const expectNote = async (result, expected, message) => {
      const state = await noteState();
      check(!result.error && state === expected, message, result.error?.message ?? state);
    };
    await noteUpload({ mood: 'B', mood_at_ms: 2000, updated_at_ms: 2000, note: 'from A', note_at_ms: 2000 });
    await expectNote(await noteUpload({ mood: 'C', mood_at_ms: 3000, updated_at_ms: 3000 }), 'C "from A" @2000', 'an upload without the note columns changes the grade and leaves the note (row 52)');
    await expectNote(await noteUpload({ mood: 'D', mood_at_ms: 4000, updated_at_ms: 4000, note: 'older', note_at_ms: 1000 }), 'D "from A" @2000', 'a newer grade carries no older note over a newer one (row 51)');
    await expectNote(await noteUpload({ mood: 'A', mood_at_ms: 2500, updated_at_ms: 2500, note: 'newer', note_at_ms: 2500 }), 'D "newer" @2500', 'a newer note applies under a newer grade');
    const beforeSame = await readSyncWatermark(a.client);
    const same = await noteUpload({ mood: 'D', mood_at_ms: 4000, updated_at_ms: 4000, note: 'newer', note_at_ms: 2500 });
    const rereads = await selectAllRows(a.client, 'mood_entries', { userId: a.id, ...MULTI_ROW_TABLES.mood_entries, since: beforeSame });
    check(!same.error && rereads.length === 0, 'an upload that changes nothing is skipped, so no pull reads the row again', same.error?.message ?? `${rereads.length} rows`);
    const deletedDay = '2031-04-03';
    await a.client.from('mood_entries').upsert({ ...noteDay, date: deletedDay, mood: 'F', note: '', note_at_ms: 6000, updated_at_ms: 6000, deleted_at: new Date(6000).toISOString() }, { onConflict: 'user_id,date' });
    const zombie = await a.client.from('mood_entries').upsert({ ...noteDay, date: deletedDay, mood: 'B', mood_at_ms: 5000, note: 'from before', note_at_ms: 5000, updated_at_ms: 5000 }, { onConflict: 'user_id,date' });
    // Row 71: the tombstone keeps the newest grade, for a later change that brings the day back.
    check(!zombie.error && (await noteState(deletedDay)) === 'B "" @6000 deleted', 'an older note does not come back onto a day deleted later', zombie.error?.message ?? await noteState(deletedDay));
    await b.client.from('mood_entries').upsert({ user_id: b.id, date: '2031-04-02', mood: 'B', mood_at_ms: 10, note: 'b words', note_at_ms: 10, created_at_ms: 1, updated_at_ms: 10, deleted_at: null }, { onConflict: 'user_id,date' });
    const removal = await a.client.rpc('remove_journal_notes');
    const aNotes = (await selectAllRows(a.client, 'mood_entries', { userId: a.id, ...MULTI_ROW_TABLES.mood_entries })).filter((row) => row.note !== '');
    check(!removal.error && aNotes.length === 0 && (await noteState()) === 'D "" @0', "removing notes empties every one of the caller's notes and keeps the grades", removal.error?.message ?? `${aNotes.length} notes left, ${await noteState()}`);
    const bNote = (await b.client.from('mood_entries').select('note').eq('user_id', b.id).eq('date', '2031-04-02').maybeSingle()).data?.note;
    check(bNote === 'b words', "removing notes leaves another user's notes", bNote);
    await expectNote(await noteUpload({ mood: 'D', mood_at_ms: 4000, updated_at_ms: 4000, note: 'newer', note_at_ms: 2500 }), 'D "newer" @2500', 'turning note sync on again brings back a note a phone still holds');
    const anonRemoval = await anon.rpc('remove_journal_notes');
    check(Boolean(anonRemoval.error), 'a signed-out client cannot remove notes');

    console.log("\nRow 71: a day's grade keeps its own time too");
    const gradeDay = { user_id: a.id, date: '2031-05-01', created_at_ms: 1, deleted_at: null };
    const gradeUpload = (fields) => a.client.from('mood_entries').upsert({ ...gradeDay, ...fields }, { onConflict: 'user_id,date' });
    const gradeState = async (date) => {
      const row = (await a.client.from('mood_entries').select('mood,mood_at_ms,note,updated_at_ms,deleted_at').eq('user_id', a.id).eq('date', date).maybeSingle()).data;
      return row && `${row.mood}@${Number(row.mood_at_ms)} "${row.note}" day@${Number(row.updated_at_ms)}${row.deleted_at ? ' deleted' : ''}`;
    };
    const expectGrade = async (result, date, expected, message) => {
      const state = await gradeState(date);
      check(!result.error && state === expected, message, result.error?.message ?? state);
    };
    const tombstone = (at, grade) => ({ ...grade, note: '', note_at_ms: at, updated_at_ms: at, deleted_at: new Date(at).toISOString() });
    await gradeUpload({ mood: 'B', mood_at_ms: 1000, note: 'first', note_at_ms: 1000, updated_at_ms: 1000 });
    await gradeUpload({ mood: 'D', mood_at_ms: 2000, note: 'first', note_at_ms: 1000, updated_at_ms: 2000 });
    await expectGrade(await gradeUpload({ mood: 'B', mood_at_ms: 1000, note: 'from B', note_at_ms: 3000, updated_at_ms: 3000 }), gradeDay.date,
      'D@2000 "from B" day@3000', "a note saved on a phone that never got the newer grade keeps that grade");
    const beforeOlder = await readSyncWatermark(a.client);
    const olderEverywhere = await gradeUpload({ mood: 'B', mood_at_ms: 1000, note: 'first', note_at_ms: 1000, updated_at_ms: 1000 });
    const olderRereads = (await selectAllRows(a.client, 'mood_entries', { userId: a.id, ...MULTI_ROW_TABLES.mood_entries, since: beforeOlder })).filter((row) => row.date === gradeDay.date);
    check(!olderEverywhere.error && olderRereads.length === 0 && (await gradeState(gradeDay.date)) === 'D@2000 "from B" day@3000', 'an upload older in every part changes nothing and is skipped', olderEverywhere.error?.message ?? `${olderRereads.length} rows`);
    const revived = '2031-05-02';
    await gradeUpload({ date: revived, mood: 'B', mood_at_ms: 1000, note: 'first', note_at_ms: 1000, updated_at_ms: 1000 });
    await expectGrade(await gradeUpload({ date: revived, ...tombstone(2500, { mood: 'D', mood_at_ms: 2000, created_at_ms: 1 }) }), revived,
      'D@2000 "" day@2500 deleted', 'a delete keeps the grade it removed and clears the note');
    await expectGrade(await gradeUpload({ date: revived, mood: 'B', mood_at_ms: 1000, note: 'from B', note_at_ms: 3000, updated_at_ms: 3000 }), revived,
      'D@2000 "from B" day@3000', 'a note written after the delete brings the day back, with the grade the delete kept');
    const kept = '2031-05-03';
    await gradeUpload({ date: kept, mood: 'B', mood_at_ms: 1000, note: 'from B', note_at_ms: 3000, updated_at_ms: 3000 });
    await expectGrade(await gradeUpload({ date: kept, ...tombstone(2500, { mood: 'F', mood_at_ms: 0, created_at_ms: 2500 }) }), kept,
      'B@1000 "from B" day@3000', "a delete older than the day's newest change leaves the day, and a delete with no grade takes none");
  } finally {
    for (const user of users) await admin.auth.admin.deleteUser(user.id);
  }
  console.log(failures === 0 ? '\nAll checks passed.' : `\n${failures} check(s) failed.`);
  process.exit(failures === 0 ? 0 : 1);
}

main().catch((error) => {
  console.error(`✗ ${error.message}`);
  process.exit(1);
});

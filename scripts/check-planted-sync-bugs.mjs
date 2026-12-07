#!/usr/bin/env node
/**
 * Ship bar gate 1: every fixed sync bug is a property that fails when its fix is reverted.
 *
 * Each plant below breaks one thing a fix put in place (or a rule the cloud relies on), runs the
 * tests that must catch it, then restores the file. A plant counts as caught when at least one of
 * those tests fails. The script exits 1 if any plant goes uncaught, if a pattern no longer matches
 * the code exactly once, or if a plant selects no test.
 *
 * Patterns that remove a table from the fake cloud's keep-newer set name only that table, so a new
 * table added to the set doesn't break them.
 *
 * Usage: node scripts/check-planted-sync-bugs.mjs [--list] [id ...]   (npm run check:planted-bugs)
 * Each plant runs its tests at their default size. All of them take about 25 minutes.
 */
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const root = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const PROPERTIES = 'src/cloud/sync/twoDevices.property.test.js';
const PROTOTYPE = 'src/cloud/sync/syncDesign.prototype.test.js';

/** `row` is the audit row the fix belongs to (docs/engineering/AUDIT_2026-11.md), or the ship bar gate. */
const PLANTS = [
    { id: "M1", row: "35", what: "cloud tombstones never remove a local entry (row 35 class)",
      file: "src/cloud/sync/moodMerge.js",
      from: "if (newerThanLocal)",
      to: "if (false && newerThanLocal)",
      tests: [PROPERTIES], match: "with notes syncing, every day" },
    { id: "M2", row: "34", what: "pull drops every queued mood op (row 34 class)",
      file: "src/cloud/sync/cloudPull.js",
      from: "const superseded = supersededPendingDates(pending, cloudMoods, cloudDeletes);",
      to: "const superseded = Object.keys(pending);",
      tests: [PROPERTIES], match: "with notes syncing, every day" },
    { id: "M3", row: "47", what: "notes upload whatever the setting says (D1 class)",
      file: "src/cloud/sync/cloudPush.js",
      from: "const note = (await journalNotesSyncEnabled()) ? op.entry.note : '';",
      to: "const note = op.entry.note;",
      tests: [PROPERTIES], match: "grades still converge|row 47: each phone" },
    { id: "M5", row: "39", what: "pull reads, then merges and writes after a gap (row 39 class)",
      file: "src/data/storage/moodStorage.js",
      from: "    await withEntriesWriteLock(async () => {\n        const next = merge(cloneEntriesRecord(await loadEntriesCacheIfNeeded()));",
      to: "    const before = cloneEntriesRecord(await loadEntriesCacheIfNeeded());\n    await new Promise((r) => setImmediate(r));\n    await withEntriesWriteLock(async () => {\n        const next = merge(before);",
      tests: [PROPERTIES], match: "with notes syncing, every day" },
    { id: "M6", row: "43", what: "the cloud without the keep-newer trigger (row 43)",
      file: "src/cloud/sync/testing/fakePostgrest.js",
      from: "new Set(['mood_entries', ",
      to: "new Set([",
      tests: [PROPERTIES], match: "with notes syncing, every day|row 43" },
    { id: "H1", row: "44", what: "the cloud without keep-newer for check-offs",
      file: "src/cloud/sync/testing/fakePostgrest.js",
      from: "'mood_entries', 'habit_selections', ",
      to: "'mood_entries', ",
      tests: [PROPERTIES], match: "row 44: every|a clear that lands" },
    { id: "H2", row: "44", what: "pull ignores this session's toggles",
      file: "src/cloud/sync/habitMerge.js",
      from: "changedAt.get(key) ?? -Infinity",
      to: "-Infinity",
      tests: ["src/cloud/sync/habitMerge.test.js", PROPERTIES], match: "." },
    { id: "H3", row: "44", what: "a cleared check-off uploads as set",
      file: "src/cloud/sync/cloudPush.js",
      from: "deleted_at: op.checked ? null : new Date(op.at).toISOString(),",
      to: "deleted_at: null,",
      tests: [PROPERTIES], match: "row 44: every" },
    { id: "G1", row: "45", what: "the cloud without keep-newer for goals",
      file: "src/cloud/sync/testing/fakePostgrest.js",
      from: "'goals', 'goal_progress', ",
      to: "",
      tests: [PROPERTIES], match: "row 45|goal rename that lands" },
    { id: "G2", row: "45", what: "a deleted goal uploads nothing",
      file: "src/cloud/sync/cloudPush.js",
      from: "if (goalTombstones.length > 0)",
      to: "if (false)",
      tests: [PROPERTIES], match: "row 45" },
    { id: "G3", row: "45", what: "pull ignores a change made during it",
      file: "src/data/storage/goalsStorage.js",
      from: "if (keepLocal && (await keepLocal(lastLocalChangeAt)))",
      to: "if (keepLocal && (await keepLocal(-Infinity)))",
      tests: ["src/data/storage/goalsStorage.test.js", PROPERTIES], match: "." },
    { id: "R1", row: "46", what: "the cloud without keep-newer for reminders",
      file: "src/cloud/sync/testing/fakePostgrest.js",
      from: "'reminder_items', ",
      to: "",
      tests: [PROPERTIES], match: "row 46|an older change that lands" },
    { id: "R2", row: "46", what: "a deleted reminder uploads as live",
      file: "src/cloud/sync/cloudPush.js",
      from: "deleted_at: op.deleted ? new Date(op.at).toISOString() : null,",
      to: "deleted_at: null,",
      tests: [PROPERTIES], match: "row 46" },
    { id: "R3", row: "46", what: "pull ignores this session's reminder edits",
      file: "src/cloud/sync/reminderMerge.js",
      from: "changedAt.get(row.itemId) ?? -Infinity",
      to: "-Infinity",
      tests: ["src/cloud/sync/reminderMerge.test.js", PROPERTIES], match: "." },
    { id: "F1", row: "11", what: "a failed upload drops the change",
      file: "src/cloud/sync/cloudPush.js",
      from: "logger.warn('cloud.sync.push.op_failed', { kind: op.kind, error: e });",
      to: "pushedIds.add(op.id);",
      tests: [PROPERTIES], match: "every" },
    { id: "F2", row: "11", what: "a failed batch drops its changes",
      file: "src/cloud/sync/cloudPush.js",
      from: "logger.warn('cloud.sync.push.op_failed', { kind, error: e });",
      to: "for (const op of batch) pushedIds.add(op.id);",
      tests: [PROPERTIES], match: "every" },
    { id: "S1", row: "41", what: "sign-in skips merging the phone back after the restore",
      file: "src/cloud/auth/freshSignInFlow.js",
      from: "    await mergeCapturedIntoLocal(captured);",
      to: "",
      tests: [PROTOTYPE, PROPERTIES], match: "row 41" },
    { id: "S2", row: "41", what: "sign-in never uploads what the phone made",
      file: "src/cloud/auth/freshSignInFlow.js",
      from: "    await enqueueFullLocalSnapshotForCloud(captured);",
      to: "",
      tests: [PROPERTIES], match: "row 41: signing" },
    { id: "S3", row: "48", what: "sign-in uploads every check-off it holds (row 48)",
      file: "src/data/sync/cloudSnapshotEnqueue.js",
      from: "for (const [date, made] of Object.entries(deviceMade.selections)) {\n        for (const habitId of made) {\n            if (habitSelections[date]?.includes(habitId))",
      to: "for (const [date, made] of Object.entries(habitSelections)) {\n        for (const habitId of made) {\n            if (true)",
      tests: [PROPERTIES], match: "row 48|row 41: signing" },
    { id: "S4", row: "48", what: "sign-in uploads what it holds after the restore (row 48)",
      file: "src/cloud/auth/freshSignInFlow.js",
      from: "    await enqueueFullLocalSnapshotForCloud(captured);",
      to: "    await enqueueFullLocalSnapshotForCloud(await captureLocalBeforeFirstSignIn());",
      tests: [PROPERTIES, "src/cloud/auth/freshSignInFlow.test.js"], match: "row 48|runFreshSignInFlow" },
    { id: "S5", row: "48", what: "sign-in uploads a check-off the phone has since cleared",
      file: "src/data/sync/cloudSnapshotEnqueue.js",
      from: "if (habitSelections[date]?.includes(habitId))",
      to: "if (true)",
      tests: ["src/data/sync/cloudSnapshotEnqueue.test.js"], match: "cloudSnapshotEnqueue" },
    { id: "S6", row: "48", what: "sign-in uploads a reminder as it was, not as it is",
      file: "src/data/sync/cloudSnapshotEnqueue.js",
      from: "for (const item of await getTasksForDate(date)) {",
      to: "for (const item of made) {",
      tests: ["src/data/sync/cloudSnapshotEnqueue.test.js"], match: "cloudSnapshotEnqueue" },
    { id: "S7", row: "48", what: "sign-in uploads the account's reminders on the phone's days",
      file: "src/data/sync/cloudSnapshotEnqueue.js",
      from: "if (ids.has(item.id))",
      to: "if (true)",
      tests: ["src/data/sync/cloudSnapshotEnqueue.test.js"], match: "cloudSnapshotEnqueue" },
    { id: "B1", row: "49", what: "notes a change even when it will not upload (row 49)",
      file: "src/data/sync/syncBridge.js",
      from: "    if (link) {\n        if (linkQueuesWrites(link)) {\n            note?.(notesFor(link));",
      to: "    if (link) {\n        note?.(notesFor(link));\n        if (linkQueuesWrites(link)) {",
      tests: ["src/data/sync/syncBridge.test.js"], match: "notes|forgets|row 49" },
    { id: "B2", row: "49", what: "offers one account's notes to another",
      file: "src/data/sync/syncBridge.js",
      from: "return noted && peekSyncLink()?.userId === noted.userId ? new Map(noted[kind]) : new Map();",
      to: "return noted ? new Map(noted[kind]) : new Map();",
      tests: ["src/data/sync/syncBridge.test.js"], match: "notes|forgets|row 49" },
    { id: "B3", row: "49", what: "notes no check-off change",
      file: "src/data/sync/syncBridge.js",
      from: "(notes) => notes.habit.set(habitKey(change.date, change.habitId), change.at)",
      to: "() => undefined",
      tests: [PROPERTIES, "src/data/sync/syncBridge.test.js"], match: "being queued|signs out and back in|row 49|notes|forgets" },
    { id: "B4", row: "49", what: "notes no reminder change",
      file: "src/data/sync/syncBridge.js",
      from: "(notes) => notes.reminder.set(change.itemId, change.at)",
      to: "() => undefined",
      tests: [PROPERTIES, "src/data/sync/syncBridge.test.js"], match: "being queued|signs out and back in|row 49|notes|forgets" },
    { id: "B5", row: "33", what: "a habits wipe keeps its notes",
      file: "src/data/storage/habitSelectionsStorage.js",
      from: "must not hold change times over the next account's rows.\n            forgetQueuedChangeTimes('habit');",
      to: "must not hold change times over the next account's rows.",
      tests: [PROPERTIES, "src/data/sync/syncBridge.test.js"], match: "being queued|signs out and back in|row 49|notes|forgets" },
    { id: "B6", row: "33", what: "a reminders wipe keeps its notes",
      file: "src/data/storage/tasksStorage.js",
      from: "must not hold change times over the next account's rows.\n        forgetQueuedChangeTimes('reminder');",
      to: "must not hold change times over the next account's rows.",
      tests: [PROPERTIES, "src/data/sync/syncBridge.test.js"], match: "being queued|signs out and back in|row 49|notes|forgets" },
    { id: "B7", row: "49", what: "a write from before the link loaded is never noted",
      file: "src/data/sync/syncBridge.js",
      from: "        note?.(notesFor(loaded));\n",
      to: "",
      tests: ["src/data/sync/syncBridge.test.js"], match: "notes|forgets|row 49" },
    { id: "B8", row: "49", what: "the habits merge reads no noted times",
      file: "src/data/storage/habitSelectionsStorage.js",
      from: "merge(current.selections, queuedChangeTimes('habit'))",
      to: "merge(current.selections, new Map())",
      tests: [PROPERTIES, "src/data/sync/syncBridge.test.js"], match: "being queued|signs out and back in|row 49|notes|forgets" },
    { id: "B9", row: "49", what: "the reminders merge reads no noted times",
      file: "src/data/storage/tasksStorage.js",
      from: "merge(current, queuedChangeTimes('reminder'))",
      to: "merge(current, new Map())",
      tests: [PROPERTIES, "src/data/sync/syncBridge.test.js"], match: "being queued|signs out and back in|row 49|notes|forgets" },
    { id: "A1", row: "33", what: "a wipe forgets no noted times (row 33)",
      file: "src/data/sync/syncBridge.js",
      from: "export function forgetQueuedChangeTimes(kind) {\n    noted?.[kind].clear();",
      to: "export function forgetQueuedChangeTimes(kind) {\n    void kind;",
      tests: [PROPERTIES], match: "every" },
    { id: "A3", row: "33", what: "a phone waiting to sign in again queues nothing (row 33)",
      file: "src/cloud/sync/syncLink.js",
      from: "return link?.state === 'linked' || link?.state === 'needs_sign_in';",
      to: "return link?.state === 'linked';",
      tests: [PROPERTIES], match: "every" },
    { id: "R36", row: "36", what: "the bridge reads the session before queueing (row 36 reverted)",
      file: "src/data/sync/syncBridge.js",
      from: "            note?.(notesFor(link));\n            void scheduleAfterEnqueue(link, enqueue());",
      to: "            note?.(notesFor(link));\n            void resolveLinkedSession(link).then(() => scheduleAfterEnqueue(link, enqueue()));",
      tests: [PROPERTIES, "src/data/sync/syncBridge.test.js"], match: "every|write order" },
    { id: "P3", row: "3", what: "push overwrites the outbox with what it read first (row 3)",
      file: "src/cloud/sync/cloudPush.js",
      from: "    await removeFromOutbox(pushedIds);",
      to: "    await require('./syncOutbox').replaceOutbox(ops.filter((op) => !pushedIds.has(op.id)));",
      tests: [PROPERTIES], match: "every" },
    { id: "P32", row: "32", what: "a write with no cached session is dropped (row 32)",
      file: "src/data/sync/syncBridge.js",
      from: "        if (linkQueuesWrites(link)) {\n            note?.(notesFor(link));",
      to: "        if (linkQueuesWrites(link) && getCachedAuthSession()) {\n            note?.(notesFor(link));",
      tests: [PROPERTIES], match: "every" },
    { id: "P11", row: "11", what: "push deletes every goal, then uploads its own (row 11)",
      file: "src/cloud/sync/cloudPush.js",
      from: "async function pushGoals(client, userId, goals, { removedGoals = [], removedProgress = [] } = {}) {\n    if (goals.length > 0) {",
      to: "async function pushGoals(client, userId, goals, { removedGoals = [], removedProgress = [] } = {}) {\n    await client.from('goals').delete().eq('user_id', userId);\n    if (goals.length > 0) {",
      tests: [PROPERTIES], match: "row 45" },
    { id: "P40", row: "40", what: "push deletes every goal its snapshot lacks (row 40)",
      file: "src/cloud/sync/cloudPush.js",
      from: "const goalTombstones = removedGoals.filter(({ id }) => !keptIds.has(id)).map(",
      to: "const goalTombstones = ((await client.from('goals').select('id').eq('user_id', userId)).data ?? []).filter(({ id }) => !keptIds.has(id)).map(({ id }) => ({ id, at: Date.now() })).map(",
      tests: [PROPERTIES], match: "row 45" },
    { id: "P7", row: "7", what: "a phone never signed in queues its writes (row 7)",
      file: "src/cloud/sync/syncLink.js",
      from: "return link?.state === 'linked' || link?.state === 'needs_sign_in';",
      to: "return link?.state !== 'signing_out';",
      tests: [PROPERTIES], match: "every" },
    { id: "P8", row: "8", what: "pull's habit merge ignores the phone's own changes (row 8)",
      file: "src/cloud/sync/cloudPull.js",
      from: "return mergeHabitSelections(local, cloudHabits, queuedHabits, changedAt);",
      to: "return mergeHabitSelections(local, cloudHabits, new Map(), new Map());",
      tests: [PROPERTIES], match: "row 44: every" },
    { id: "P47", row: "47", what: "the notes switch syncs like any setting (row 47 reverted)",
      file: "src/data/storage/settingsStorage.js",
      from: "export const DEVICE_ONLY_SETTINGS = ['syncJournalNotes', 'localOnlyMode', 'cloudBackupPromptDismissed'];",
      to: "export const DEVICE_ONLY_SETTINGS = ['localOnlyMode', 'cloudBackupPromptDismissed'];",
      tests: [PROPERTIES], match: "row 47: each phone" },
    { id: "P1", row: "37", what: "reads stop after the first page (row 37)",
      file: "src/cloud/sync/cloudRead.js",
      from: "if (count == null ? page.length === 0 : page.length >= count)",
      to: "if (true)",
      tests: [PROPERTIES], match: "every" },
    { id: "M4", row: "43", what: "a delete is stamped when pushed, not when made",
      file: "src/cloud/sync/cloudPush.js",
      from: "const deletedAt = moodDeleteTime(op) || Date.now();",
      to: "const deletedAt = Date.now();",
      tests: [PROPERTIES], match: "with notes syncing, every day|delete made offline" },
    { id: "X1", row: "50", what: "a setting uploads stamped with the upload time",
      file: "src/cloud/sync/cloudPush.js",
      from: "const rows = ops.map((op) => ({ user_id: userId, key: op.key, value_json: op.value, updated_at_ms: op.at }));",
      to: "const rows = ops.map((op) => ({ user_id: userId, key: op.key, value_json: op.value, updated_at_ms: Date.now() }));",
      tests: [PROPERTIES, "src/cloud/sync/cloudPush.test.js"], match: "row 50|setting changes upload" },
    { id: "X2", row: "50", what: "pull takes every cloud setting, whatever its time",
      file: "src/cloud/sync/settingMerge.js",
      from: "        if (row.at < (times[key] ?? 0))\n            continue;\n",
      to: "",
      tests: [PROPERTIES, "src/cloud/sync/settingMerge.test.js"], match: "row 50|keeps one this phone changed later" },
    { id: "X3", row: "50", what: "the cloud without keep-newer for settings",
      file: "src/cloud/sync/testing/fakePostgrest.js",
      from: ", 'setting_items']",
      to: "]",
      tests: [PROPERTIES], match: "row 50|setting change that lands" },
    { id: "X4", row: "50", what: "the first sign-in uploads settings stamped now",
      file: "src/data/sync/cloudSnapshotEnqueue.js",
      from: "({ kind: 'setting_change', key, value: settings.values[key], at }))",
      to: "({ kind: 'setting_change', key, value: settings.values[key], at: Date.now() }))",
      tests: ["src/data/sync/cloudSnapshotEnqueue.test.js"], match: "setting" },
    { id: "X5", row: "50", what: "a settings change keeps no time",
      file: "src/data/storage/settingsStorage.js",
      from: "const nextTimes = times ?? { ...syncTimesCache, ...Object.fromEntries(changes.map((c) => [c.key, c.at])) };",
      to: "const nextTimes = times ?? { ...syncTimesCache };",
      tests: [PROPERTIES, "src/data/storage/settingsStorage.test.js"], match: "row 50|keeps the times" },
    { id: "X6", row: "47", what: "pull's settings write takes a device-only switch",
      file: "src/data/storage/settingsStorage.js",
      from: "        for (const key of SHARED_SETTINGS) {\n            if (key in values)",
      to: "        for (const key of Object.keys(values)) {\n            if (key in values)",
      tests: ["src/data/storage/settingsStorage.test.js"], match: "switches" },
    { id: "C1", row: "gate 8", what: "a wipe keeps the download cursors",
      file: "src/data/sync/localUserDataReset.js",
      from: "    await clearSyncCursors();\n",
      to: "",
      tests: [PROPERTIES], match: "signs out and back in|every" },
    { id: "C2", row: "gate 8", what: "turning note sync on keeps the mood cursor",
      file: "src/data/sync/journalNoteSync.js",
      from: "    await clearSyncCursors(['mood_entries']);\n",
      to: "",
      tests: [PROPERTIES], match: "turning note sync on" },
    { id: "C3", row: "gate 8", what: "an import keeps the download cursors",
      file: "src/data/repositories/userDataExportRepository.js",
      from: "    await clearSyncCursors();\n",
      to: "",
      tests: ["src/data/repositories/userDataExportRepository.test.js"], match: "import makes the next pull" },
    { id: "C4", row: "gate 8", what: "an import takes sync state from the file",
      file: "src/data/persistence/localExport/applyKairoLocalImport.js",
      from: "    if (key.startsWith('kairo.sync.'))\n        return true;\n",
      to: "",
      tests: ["src/data/repositories/userDataExportRepository.test.js"], match: "import makes the next pull" },
    { id: "C5", row: "gate 8", what: "a pull saves cursors over a later clear",
      file: "src/cloud/sync/syncCursors.js",
      from: "    if (sinceGeneration !== generation)\n        return false;\n",
      to: "",
      tests: ["src/cloud/sync/syncCursors.test.js"], match: "does not save over" },
    { id: "C6", row: "gate 8", what: "reads skip rows stamped exactly at the watermark",
      file: "src/cloud/sync/cloudRead.js",
      from: "query = query.gte('changed_xid', since);",
      to: "query = query.gt('changed_xid', since);",
      tests: [PROPERTIES, "src/cloud/sync/cloudRead.test.js"], match: "gate 8|incremental reads" },
    { id: "C7", row: "gate 8", what: "the watermark ignores writes still in progress",
      file: "src/cloud/sync/testing/fakePostgrest.js",
      from: "String(inProgress.size > 0 ? Math.min(...inProgress) : nextXid)",
      to: "String(nextXid)",
      tests: [PROPERTIES, "src/cloud/sync/cloudRead.test.js"], match: "gate 8|incremental reads" },
    { id: "C8", row: "gate 8", what: "cursors advance before the pull has merged anything",
      file: "src/cloud/sync/cloudPull.js",
      from: "    const { cursors, generation } = watermark ? await loadSyncCursors(userId) : { cursors: {}, generation: null };\n",
      to: "    const { cursors, generation } = watermark ? await loadSyncCursors(userId) : { cursors: {}, generation: null };\n    if (watermark)\n        await saveSyncCursors(userId, Object.fromEntries(INCREMENTAL_TABLES.map((table) => [table, watermark])), generation);\n",
      tests: [PROPERTIES], match: "every" },
    { id: "C9", row: "gate 8", what: "the watermark is read after the rows",
      file: "src/cloud/sync/cloudPull.js",
      from: "    const watermark = await readSyncWatermark(client);\n    const { cursors, generation } = watermark ? await loadSyncCursors(userId) : { cursors: {}, generation: null };\n    const all = (table) => selectAllRows(client, table, { userId, ...MULTI_ROW_TABLES[table], since: cursors[table] });\n    const one = (table) => selectUserRow(client, table, { userId, columns: SINGLE_ROW_TABLES[table] });\n    const [moodRows, habitRows, goalRows, progressRows, reminderRows, settingRows, trackedRow, tasksRow, insightsRow] = await Promise.all([\n        all('mood_entries'),\n        all('habit_selections'),\n        all('goals'),\n        all('goal_progress'),\n        all('reminder_items'),\n        all('setting_items'),\n        one('tracked_habits'),\n        one('tasks_records'),\n        one('insights_reflection_timing'),\n    ]);\n",
      to: "    const { cursors, generation } = await loadSyncCursors(userId);\n    const all = (table) => selectAllRows(client, table, { userId, ...MULTI_ROW_TABLES[table], since: cursors[table] });\n    const one = (table) => selectUserRow(client, table, { userId, columns: SINGLE_ROW_TABLES[table] });\n    const [moodRows, habitRows, goalRows, progressRows, reminderRows, settingRows, trackedRow, tasksRow, insightsRow] = await Promise.all([\n        all('mood_entries'),\n        all('habit_selections'),\n        all('goals'),\n        all('goal_progress'),\n        all('reminder_items'),\n        all('setting_items'),\n        one('tracked_habits'),\n        one('tasks_records'),\n        one('insights_reflection_timing'),\n    ]);\n    const watermark = await readSyncWatermark(client);\n",
      tests: [PROPERTIES], match: "every|gate 8" },
    { id: "C10", row: "gate 8", what: "the goal patch ignores a change made during the pull",
      file: "src/data/storage/goalsStorage.js",
      from: "        if (keepLocal && (await keepLocal(lastLocalChangeAt)))\n            return false;\n        const goalsById = {};\n        for (const raw of Object.values(apply(",
      to: "        const goalsById = {};\n        for (const raw of Object.values(apply(",
      tests: [PROPERTIES, "src/data/storage/goalsStorage.test.js"], match: "row 45|patch" },
    { id: "C11", row: "gate 8", what: "goal cursors move although the patch was skipped",
      file: "src/cloud/sync/cloudPull.js",
      from: "if (goalsPatched || !GOAL_TABLES.includes(table))",
      to: "if (true || !GOAL_TABLES.includes(table))",
      tests: ["src/cloud/sync/cloudPull.test.js"], match: "gate 8" },
    { id: "C12", row: "gate 8", what: "a goal row wipes the goal's history",
      file: "src/cloud/sync/goalMerge.js",
      from: "out[row.id] = { ...base, history: out[row.id]?.history ?? [] };",
      to: "out[row.id] = { ...base, history: [] };",
      tests: [PROPERTIES, "src/cloud/sync/goalMerge.test.js"], match: "row 45|goal" },
    { id: "C13", row: "gate 8", what: "a progress tombstone is applied as a live day",
      file: "src/cloud/sync/goalMerge.js",
      from: "        if (!row.deleted_at)\n            history.push(",
      to: "        if (true)\n            history.push(",
      tests: [PROPERTIES, "src/cloud/sync/goalMerge.test.js"], match: "row 45|one day at a time" },
];

function runPlant(plant) {
    const file = path.join(root, plant.file);
    const original = fs.readFileSync(file, 'utf8');
    const count = original.split(plant.from).length - 1;
    if (count !== 1)
        return { ok: false, detail: `pattern found ${count} times in ${plant.file}` };
    const out = path.join(os.tmpdir(), `planted-${plant.id}-${process.pid}.json`);
    fs.writeFileSync(file, original.replace(plant.from, plant.to));
    let run;
    try {
        run = spawnSync(path.join(root, 'node_modules/.bin/jest'), ['--runTestsByPath', ...plant.tests, '-t', plant.match, '--json', '--outputFile', out], {
            cwd: root,
            encoding: 'utf8',
            env: { ...process.env, NODE_ENV: 'test', TZ: 'America/Los_Angeles' },
        });
    }
    finally {
        fs.writeFileSync(file, original);
    }
    if (!fs.existsSync(out))
        return { ok: false, detail: `jest wrote no results (exit ${run.status}): ${(run.error?.message ?? run.stderr).slice(0, 400)}` };
    const result = JSON.parse(fs.readFileSync(out, 'utf8'));
    fs.rmSync(out, { force: true });
    const ran = result.numTotalTests - result.numPendingTests;
    if (ran === 0)
        return { ok: false, detail: `no test matched "${plant.match}"` };
    const caughtBy = result.testResults
        .flatMap((suite) => suite.assertionResults)
        .filter((test) => test.status === 'failed')
        .map((test) => test.title);
    return caughtBy.length > 0
        ? { ok: true, detail: `caught by: ${caughtBy.join('; ')}` }
        : { ok: false, detail: `not caught by any of ${ran} tests` };
}

const where = (plant) => (plant.row.startsWith('gate') ? plant.row : `row ${plant.row}`);
const args = process.argv.slice(2);
if (args.includes('--list')) {
    for (const plant of PLANTS)
        console.log(`${plant.id.padEnd(4)} ${where(plant).padEnd(8)} ${plant.what}`);
    process.exit(0);
}
const unknown = args.filter((id) => !PLANTS.some((plant) => plant.id === id));
if (unknown.length > 0) {
    console.error(`Unknown plants: ${unknown.join(', ')}. Run with --list.`);
    process.exit(1);
}
const chosen = args.length > 0 ? PLANTS.filter((plant) => args.includes(plant.id)) : PLANTS;
let missed = 0;
for (const plant of chosen) {
    const { ok, detail } = runPlant(plant);
    if (!ok)
        missed += 1;
    console.log(`${ok ? 'caught' : 'MISSED'}  ${plant.id.padEnd(4)} ${where(plant).padEnd(8)} ${plant.what}\n        ${detail}`);
}
console.log(`\n${chosen.length - missed} of ${chosen.length} planted bugs caught.`);
process.exit(missed > 0 ? 1 : 0);

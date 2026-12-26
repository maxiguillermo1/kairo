# Sync design, November 2026

> A record from when this repo also held the React Native app. That app was removed on 2026-12-26 (`DECISIONS.md` § 30). Paths under `src/`, `scripts/` and `npm` commands named here are in its last commit, `1a1ac8e`: read one with `git show 1a1ac8e:<path>`.

**Status:** decisions D1–D5 settled 2026-11-28 (see the end). Implemented: steps 1–4, 6 and 7. Step 5 was dropped (see §2). D6 is moot for existing users, because Kairo has never shipped (2026-12-06).
**Scope:** audit rows 8, 11 and 33, plus three problems found while writing this (rows 34–36), and what journal text sync uploads.
**Applies to:** builds with `EXPO_PUBLIC_SUPABASE_*` set. Whether production EAS builds set them is still unchecked (it needs an EAS login).

## What is broken today

Every row below is observed in `src/cloud/sync/syncDesign.prototype.test.js`. That test runs the real storage, sync bridge, outbox, pull, reconcile and push against an in-memory Supabase. A test marked `it.failing` states the behavior this design requires; today's code fails it. Each one was also run as a plain `it` to confirm it fails on the stated assertion, not on a setup error. The Supabase fake is not the real server, and nothing here was run on a device.

| Row | What the user loses | Observed | Cause |
|---|---|---|---|
| 34 | **Mood entries saved after sign-in never upload.** That covers new days and edits alike. The cloud keeps the copy from sign-in. | A new entry never reaches the cloud, and the outbox is left empty, so the op was dropped, not failed. An edit to a synced entry leaves the cloud on `"old"`. With reconcile stubbed out, both pass. | outboxReconcile (since removed) dropped a mood op when `local.updatedAt >= op.entry.updatedAt`. The op is the stored entry (`moodStorage.js` passes `next` to the bridge), so the two are equal and every op is dropped. `runSyncCycle` always reconciles before it pushes. Only the full snapshot at sign-in skips reconcile. |
| 34 + 33 | **Sign out and back in, and every entry edited since sign-in reverts.** | Edit online, sync, sign out, sign in: the entry reads `"at sign-in"`, not `"edited online"`. | Row 34 kept the edit out of the cloud. Then sign-out wiped the device. |
| 35 | **A deleted entry comes back,** note text included. | Delete a synced entry, sync: the entry with its note is back on the device. | Pull re-adds the cloud row because the device has no entry for that date. Reconcile then drops the delete because the entry exists again. |
| 33 | **Sign-out discards unsynced edits** without warning. The alert says "Cloud data stays safe". | An unsynced entry is gone from the device, the outbox and the cloud. | `AuthContext` `handleSignedOut` runs `clearOutbox()` and then `resetLocalUserDataCompletely()`, with no check. |
| 33 | **A revoked login wipes the device too.** | supabase-js 2.105.4 with a stored, expired session. Refresh rejected (400 `refresh_token_not_found`): fires `SIGNED_OUT` and deletes the saved login. Offline: `AuthRetryableFetchError`, login kept, no `SIGNED_OUT`. | `AuthContext` treats `SIGNED_OUT` after a session as a sign-out and wipes. A password change or a revoke from another device does that mid-session. At launch, `hadSessionRef` is false, so no wipe happens then. |
| 8 | A habit toggled during a pull is lost. | The toggle is gone after the pull finishes. | The bridge skips enqueueing while `isCloudPullActive()`. Pull then replaces all habit selections. |
| 11 | A failed goals upload leaves the cloud with no goals. | With the insert failing, the cloud `goals` table is empty. | `cloudPush.js` `goals_snapshot` deletes every goal and its progress, then inserts. The deletes' errors aren't checked. `habits_snapshot` does the same. |
| 36 | An older habits or goals snapshot can replace a newer one in the outbox. | Two goal saves whose session lookups finish out of order: the outbox keeps `older`. | The bridge awaits `restoreAuthSession` and `hasPersistedAuthSession` before it enqueues. The outbox keeps only the last-enqueued snapshot of each kind. |

Rows 3, 4, 6, 7, 14 and 32 were fixed earlier. Row 3 also stopped a push from dropping ops queued during it.

## Design

### 1. One explicit link state

Today the bridge decides whether to queue from a cached session, `restoreAuthSession()` and `hasPersistedAuthSession()`. `AuthContext` separately tracks `hadSessionRef`, `activeUserIdRef` and `restoredUserIdRef`. Neither knows why a session went away.

Replace them with one persisted record, `kairo.sync.link`:

```
{ state: 'never_linked' }
{ state: 'linked', userId }
{ state: 'signing_out', userId }            // user tapped Sign out; cleared when the wipe finishes
{ state: 'needs_sign_in', userId, since }   // login revoked or expired; device data kept
```

| Event | From | To |
|---|---|---|
| `SIGNED_IN` | `never_linked`, `needs_sign_in` (same user) | `linked` |
| `SIGNED_IN` as a different user | `needs_sign_in`, or `linked` with no session (offline) | Ask first (decision D3) |
| User taps Sign out, after the check in §4 | `linked` | `signing_out`, then the wipe, then `never_linked` |
| `SIGNED_OUT` while `signing_out` | `signing_out` | No change; the sign-out flow finishes |
| `SIGNED_OUT` from anything else (revoked) | `linked` | `needs_sign_in`. No wipe. |
| Network failure | any | No change |

Rules that follow:
- **Queue when** the state is `linked` or `needs_sign_in`. That's one synchronous read of an in-memory copy, with no await, so §2 holds. Whether a session exists only decides *when* push runs.
- **Wipe only** on the `signing_out` path (and Clear All Data).
- **Show** "Sign in again to keep syncing" in Account while `needs_sign_in`. That is a small UI addition, so it's decision D4.

A new persisted key, so the implementation updates `DATA_CONTRACT.md` in the same change.

### 2. Outbox order fixed at write time

**Dropped (2026-11-29). No sequence numbers.** The original proposal gave each op a sequence number at write time and coalesced by the highest number. Step 2 made it unnecessary. The bridge now decides whether to queue from the in-memory sync link with no await, and calls `enqueueSyncOperation` synchronously. That call takes the outbox write lock in call order, so ops enter the outbox in the order the writes happened, and "last to arrive" is the newest. The guard is the prototype test "the outbox keeps the newest goals snapshot when session lookups finish out of order" (`syncDesign.prototype.test.js`), plus "queues ops in write order" in `syncBridge.test.js`. If a future change puts an await before the enqueue, those tests fail. The one exception is the first write after launch, before the link has loaded. Those writes wait on the same load promise and chain in call order.

### 3. Records, not snapshots: rows 8, 11, 34, 35

The root problem is that pull and push move whole collections, and reconcile guesses which side is newer. The proposal is per-record versioning with a local dirty marker.

- **Dirty set.** A record with a queued op is dirty. Pull never overwrites a dirty record. It merges every other record by `updatedAt`, and cloud wins ties only for records that aren't dirty. This replaces the outboxReconcile pass, which closes row 34, and replaces skipping the enqueue during a pull, which closes row 8.
- **Local tombstones.** `deleteEntry` keeps `{date, deletedAt}` until the cloud confirms the delete. Pull skips a cloud row whose `updated_at_ms` is older than the tombstone. That closes row 35. `mood_entries.deleted_at` already exists in the cloud.
- **No delete-all.** Goals use per-goal upserts with `deleted_at` (the column exists). Goal progress and habit selections use per-row upserts and deletes, or else one Postgres function per collection that replaces the rows in a single transaction. Either closes row 11. The function is the smaller change: one migration and one `rpc` call in place of the current delete and insert. It sends the same data to the same server, so it adds no new kind of upload.
- **Smallest first step for row 34 alone:** change `>=` to `>` in outboxReconcile. That lets mood edits upload again, but leaves rows 8 and 35. I'd still do it first, because it's a one-character change behind the existing tests and the prototype (see the order below).

Settings, reminders and insights timing stay single-record upserts. They aren't delete-all, and the dirty set covers them.

### 4. Signing out and revoked logins: row 33

- **User taps Sign out.** First, try one push (at most 10 seconds, with a spinner on the Sign out row; a timeout warns like a failed check), then count what's still queued. If nothing is pending, wipe as today. If edits are pending, the alert says so and offers Stay signed in (default) or Sign out and delete them. The alert's copy changes either way, because "Cloud data stays safe" says nothing about unsynced edits. That's decision D2.
- **Login revoked** (`SIGNED_OUT` without the user asking). Keep the device data and the outbox, and go to `needs_sign_in` (§1). Signing back in as the same user pulls, merges and pushes the outbox, with dirty records winning. A different user is decision D3.
- **Sign out while waiting to sign in again** (added 2026-11-29). Account offers Sign out under the notice, through the same `confirmSignOut`. There's no session, so no upload is tried. The pending warning says to sign in again rather than to reconnect.
- **Account deletion** keeps today's path: the server deletes cloud rows, then the device wipes. Pending edits don't matter, because the account is being deleted.

### 5. What sync uploads, and the options for journal text

Today, over TLS to Supabase Postgres, with row-level security on every table restricting each row to its owner (`supabase/migrations/20260520100000_kairo_cloud_schema.sql`). Nothing is encrypted on the device first (no encryption code in `src`).

| Table | Contents |
|---|---|
| `mood_entries` | date, mood grade, timestamps; **note text only while Sync journal notes is on** (D1), with the time it last changed (`note_at_ms`, §15) |
| `goals` | each goal's full payload (title and settings) |
| `goal_progress` | date, value, **progress note text** |
| `tasks_records`, `task_day_items` | reminder records, including titles |
| `habit_selections`, `tracked_habits` | habit ids per day; which habits are tracked, with when each was last switched (`habit_times`, §25) |
| `setting_items` | one row per shared setting (appearance, which Today sections show, calendar style, Sync journal notes); local-only mode and the backup prompt's state belong to one phone and never upload (row 47) |
| `insights_reflection_timing` | reflection timing state |

`docs/AGENTS.md` allows raw journal upload only with explicit opt-in. Whether signing in counts is decision D1.

| Option | What changes | Cost | Risk |
|---|---|---|---|
| A. Sign-in is the opt-in | Sign-in screen and privacy policy state plainly that notes are stored in Kairo's cloud | Copy only | Weakest privacy story. Anyone with database access can read notes. |
| B. Notes stay on device by default | A "Sync journal notes" switch, off by default. Off means `note` uploads as `''` and pull keeps the local note. | Small: one setting, push and pull filters | Reinstalling without the switch on loses notes. Copy has to say so. |
| C. End-to-end encrypt notes | Notes are encrypted on device with a key held in the iCloud Keychain, or derived from a passphrase | Large: key management, recovery, migrating existing rows | Losing the key loses the notes. Needs its own design and review. |

### 6. Complete reads: row 37

A Supabase project returns at most `max_rows` rows a request, 1,000 by default, and drops the rest without an error. Pull and push read through `src/cloud/sync/cloudRead.js`.

- `selectAllRows` reads a user's rows in primary-key order, a page at a time, until the server's exact count says nothing is left. A server cap below the page size only adds pages.
- Each page starts after the last key read (keyset paging), not at an offset. A row another device deletes behind the read doesn't shift the next page, so nothing is skipped.
- ESLint rejects a bare `.from(...).select(...)` elsewhere in `src/cloud`.

Every sync still reads whole tables. Reading only what changed is gate 8 in `docs/engineering/SHIP_BAR.md`.

### 7. Deletes are explicit: row 40

Push used to delete every cloud row missing from the device's snapshot. That can't tell a row the user removed from one another device added since this device last pulled, so a queued change deleted the other device's check-offs and goals.

- Habit storage records each check-off the user clears, and goal storage records each goal deleted, with the time (`at`). The bridge puts them on the snapshot op. Goal storage also recorded each progress day an edit dropped, until row 65 found those were other phones' logs (§18).
- When a newer snapshot replaces a queued one, the outbox keeps the older removals, minus anything the newer state holds again.
- Push deletes only those removals, and only where the cloud row's `updated_at_ms` is older than `at`, so a later change on another device wins. A deleted goal's progress goes only once the goal itself is gone.
- Anything a device simply doesn't have stays in the cloud.

### 8. A first sign-in keeps the device's data: row 41

The first sign-in restores the account before it uploads, and pull replaces habits, goals, reminder days and the reminders record with the account's copy. A device that was never linked has queued nothing to protect them, so they were lost.

- `runFreshSignInFlow` reads the device's data first (`captureLocalBeforeFirstSignIn` in `src/data/sync/firstSignInMerge.js`), runs the restore, then merges it back: check-offs and reminders by day, goals by id (a goal on both sides keeps its newer version and every progress day), and the reminders record by id.
- The tracked-habits list and insights timing are preferences, so the account's win. A habit checked off on the device stays tracked, switched on at sign-in. The device's own switch times are forgotten before the restore, so they can't outweigh the account's list (§25). Each shared setting the device changed uploads at the time it changed, so the newer of the device's and the account's change wins; a setting the device never changed takes the account's (§13).
- The device's data then uploads. Snapshots carry no removals, so the upload deletes nothing (§7). Check-offs and reminders upload as changes made at sign-in, so only the ones the device made go, as it holds them now. The account's, just pulled, would undo a change another phone made earlier and hasn't uploaded yet (row 48). A device that made nothing before signing in uploads nothing.
- Mood entries need none of this, because pull merges them by date.

### 9. Two phones syncing at once: row 43

The two-phone property test (`src/cloud/sync/twoDevices.property.test.js`) found a race that a one-phone test can't reach. Pull decides whether a queued mood change is stale (`supersededPendingDates`), and push uploads it a round trip later. If the other phone's later change reaches the cloud in between, the older change replaces it. Neither phone has anything queued after that, so one phone and the cloud keep the older change and the other phone keeps the later one.

Only the server can order two writes atomically. The options:

| Option | Change | Trade-off |
|---|---|---|
| A trigger on `mood_entries` that keeps whichever row has the larger `updated_at_ms` (recommended) | One migration, no client change. The upsert still succeeds, and the next pull brings the newer row back. | A Supabase deploy, so Maxi decides. It covers deletes too, since a tombstone carries its own time. |
| A database function that writes only when newer, called through `rpc` | A migration and a change to `cloudPush.js` | The same deploy, and more code. |
| Client only: update where older, insert if missing, then update again | Two or three requests per change, no deploy | Not atomic across the requests. It triples the requests of a first sign-in (gate 8). |

Decided 2026-12-06 under Maxi's standing go-ahead: the trigger (`supabase/migrations/20261207013000_mood_entries_keep_newer.sql`). The fake cloud applies the same rule (`KEEP_NEWER_TABLES` in `src/cloud/sync/testing/fakePostgrest.js`), and `scripts/check-supabase-local.mjs` checks it against real Postgres.

The rule orders changes by the time each phone stamps on them. Until row 86 that was the phone's own clock, so a phone whose clock ran behind lost the change it made after seeing the other phone's. Since row 86 the time comes from a hybrid logical clock (§34): a change made after the phone saw another orders after it whatever the clocks read, and only changes neither phone saw are ordered by the clocks.

Every table the person's data lives in now has a rule of its own: check-offs and reminders sync as records (§10, §12), settings by setting (§13), goals and reminders by part (§22, §23, §26) and tracked habits by habit (§25), each checked by a two-phone property. Two single-row tables still upload whole, so the last phone to upload wins: `insights_reflection_timing`, which holds when each reflection topic was last shown (a cooldown, nothing the person wrote), and the older reminders record `tasks_records`, which only recurring reminders change and no screen makes one (row 27; inferred from `cloudPush.js` and `tasksStorage.js`).

### 10. Habits sync as changes, not snapshots: row 44

A habits snapshot carried every check-off the phone held, and push added the ones the cloud lacked. A phone that pulled a check-off earlier re-added it after the other phone cleared it (row 44, found by the two-phone property). Row 40 made removals explicit; additions had to be explicit too. Done 2026-12-06: habits are records, like moods.

- A toggle queues `{ kind: 'habit_change', date, habitId, checked, at }`. A newer change to the same check-off replaces the queued one.
- The cloud keeps one row per check-off. A cleared one stays as a tombstone (`deleted_at` set, `updated_at_ms` the time it was cleared), and the keep-newer trigger orders two phones' changes, as for moods (§9).
- Push upserts the queued changes, many rows a request.
- Pull merges under the habits write lock (`src/cloud/sync/habitMerge.js`). A cloud row newer than the queued change for its check-off wins, and that change is dropped; otherwise the phone keeps its change. A toggle counts as queued from the moment it is made, before its outbox write lands: the bridge notes the time of each change it queues, for the account it queues for, and pull reads those notes (`queuedChangeTimes` in `src/data/sync/syncBridge.js`). A change made while signed out is never noted, because it never uploads (row 49), and a wipe forgets the notes. A check-off with no cloud row stays as the phone has it.
- A first sign-in queues the device's own check-offs as changes made at sign-in, so they win, and leaves the account's to the cloud (§8, row 48).

The tombstones are also what incremental download needs for habits (gate 8).

### 11. Goals keep the newer change: row 45

Goals still upload as a snapshot, but every goal and progress day carries its own time, so the keep-newer rule (§9) makes each one a last-writer-wins record without changing the outbox. Found by the two-phone goals property and fixed 2026-12-06:

- Both goal tables use the keep-newer trigger. A phone's older copy of a goal or day changes nothing.
- A deleted goal or progress day uploads as a tombstone with the time of the delete. Nothing is deleted from the cloud, so a phone with an older copy can't upload it back, and a later change on another phone still brings it back. A deleted goal's progress stays, and comes back with it.
- Pull still replaces the goals when nothing is queued, but decides under the goals write lock and keeps the phone's goals when they changed after the pull began (`replaceGoalsForSync`), even before that change's outbox write lands.
- A goal's `updatedAt` moves on every log, so a log on one phone kept that phone's fields (its length, paused or not, its name) over an earlier change on the other. Row 72 gave the fields their own time (§22).

### 12. Reminders sync as items: row 46

A reminder day uploaded as one snapshot stamped with the upload time, so the phone that synced last replaced the other phone's reminders for that day (row 46, found by the two-phone reminders property). Done 2026-12-06: reminders are records, like check-offs (§10).

- Every write to a day queues one `{ kind: 'reminder_change', itemId, date, item, deleted, at }` per reminder it added, changed or deleted. The outbox keeps the latest change per reminder. Ops name the reminder `itemId`, because `id` is the op's own id. Since row 74 each part of a reminder keeps its own time (§23).
- The cloud keeps one `reminder_items` row per reminder, keyed by its id, a deleted one as a tombstone, under the keep-newer rule. The migration copies reminders already in `task_day_items` into it; the app no longer reads or writes that table.
- Push upserts the queued changes, 500 rows a request. Pull merges one day at a time under the reminders write lock (`src/cloud/sync/reminderMerge.js`), with a reminder change counting as queued from the moment it is made, through the same notes (§10).
- The reminders record (`tasks_records`, recurrence templates) still uploads as one snapshot with the upload time; no screen creates recurrences yet (audit row 27).

### 13. Settings keep the newer change, per setting: row 50

Settings uploaded as one blob stamped with the upload time, so any settings write on a phone that hadn't pulled the other phone's change uploaded its older copy over it, a switch that never syncs included. Found by the two-phone settings property and fixed 2026-12-06:

- Each shared setting keeps the time it last changed on the phone, saved with its value in `kairo.settings` (`syncTimes`). A write that changes a setting notes the time and queues `{ kind: 'setting_change', key, value, at }`; a newer change to the same setting replaces the queued one. Choosing the value a setting already has changes nothing.
- The cloud keeps one `setting_items` row per setting with the time it changed, under the keep-newer rule (§9). The migration copies the settings already in `app_settings`, without the device-only switches; the app no longer reads or writes that table.
- Pull merges under the settings write lock (`src/cloud/sync/settingMerge.js`, `mergeSettingsForSync`): a cloud row at the same time or later than the phone's own change wins, and takes its time. The phone's change times are saved, so they cover a change whose outbox write hasn't landed, and a restart. Only shared settings come back from the merge: local-only mode and the backup prompt's state stay each phone's own (row 47). Sync journal notes is shared, and a change of it pulled from another phone makes the cloud follow, as a change made here does (§15).
- A first sign-in uploads each setting the device changed at the time it changed (§8).

### 14. Download only what changed: gate 8

Every sync read every row again, about 18,000 for a ten-year history. A pull now reads only the rows changed since the last pull that finished.

- **The cursor.** Every synced row records the transaction that last wrote it, `changed_xid` (`xid8`), stamped by a trigger on insert and update, never by the client (migration `20261207060000_changed_xid_cursor.sql`). A pull first calls `sync_watermark()`: the oldest transaction still in progress, `pg_snapshot_xmin(pg_current_snapshot())`. Every transaction older than that has committed or rolled back, and `xid8` values increase strictly monotonically and are never reused (PostgreSQL docs §9.28.8, and the `xid8` entry under Object Identifier Types). The pull reads the rows with `changed_xid` at or after its previous watermark, merges them, then keeps the new watermark. A change whose transaction commits after a later one's is read on the next pull instead of skipped. Rows can be read twice; every merge is idempotent.
- **Why not a timestamp or a sequence.** Both are assigned when a write starts, not when it commits, so a reader that keeps the largest value it saw skips a write that started earlier and committed later. The two-phone test "a change whose upload commits after a later one is still downloaded" is that case.
- **Which tables.** Every table with many rows per user reads incrementally: moods, check-offs, goals, goal progress, reminders and settings. Goals used to be replaced whole from every row, so they now take a patch instead (`src/cloud/sync/goalMerge.js`): a goal row sets the goal's fields and keeps its history, a progress row sets or clears one day, a tombstone removes the goal or the day. The patch runs only when the phone has no goal change of its own waiting (§11); otherwise the goals cursors stay where they were and the next pull reads those rows again. The single-row tables (tracked habits, the reminders record, insights timing) are one row each.
- **What no longer reaches other phones.** A row deleted outright, not as a tombstone, never shows up in a read from a cursor. Only Clear All Data deletes rows outright. Other phones already kept their moods, check-offs and reminders after it; with the patch they keep their goals too, where the whole-record replace used to drop them.
- **Cursors** live in `kairo.sync.cursors.v1` (`src/cloud/sync/syncCursors.js`), per table, for one account. They are saved only after every merge of a pull has landed, and never over a clear that came after the pull loaded them. Anything that removes or replaces local synced data clears them, so the next pull reads everything: a wipe (sign-out, account deletion, Clear All Data), and an import (which also refuses `kairo.sync.*` keys from the file). Turning Sync journal notes on or off reads nothing again: a pull applies every note it reads, whatever the switch says (§15). Another account's cursors are ignored.
- **Fallback.** When the server has no `sync_watermark` (a project without this migration), the pull reads everything and saves no cursor, as before.
- **Assumption.** The watermark and the reads come from the same primary database. Read replicas behind an API load balancer could serve a read that lags the watermark; Kairo uses none.
- **Privacy review** (CLAUDE.md: no new network call without one). `sync_watermark()` returns one number: how far the database's transactions have come. It names no user and no row, takes no input, and only signed-in users may call it (`anon` and `public` are revoked). `changed_xid` is a transaction number, readable only through each user's own rows under row-level security.

### 15. A day's note keeps its own time: rows 51 to 53

A day had one time, `updatedAt`, for its grade and its note together. But the two can change on different phones: a phone with note sync off uploads the grade only, and a phone that never received a day's note still saves the day's grade. So a phone could not order two notes once the day's last grade change came from elsewhere. Row 51: turning note sync on put an older note over a newer one. Row 52: a grade change with note sync off erased the other phone's note. Row 53: a grade saved on a phone that never got the note erased it. Decision 20 in `docs/DECISIONS.md` settles the design.

- **Two parts, two times.** The grade (mood, `createdAt`, `updatedAt`, deleted or not) and the note (`note`, `noteAt`) each keep their newer value (row 71 later gave the grade a time of its own, apart from the day's: §21): in pull (`src/cloud/sync/moodMerge.js`), and in the database (`keep_newer_mood_parts()`, migration `20261207070000_mood_note_time.sql`). Equal times keep the incoming part. An upload that changes nothing is skipped, so no pull reads the row again. On the phone, `noteAt` is SQLite column `note_at_ms` (schema 5); rows from before have none, and `noteTimeOf` reads them as their note written at the row's time, or never for no note.
- **A save moves the note's time only when the person changed the note** (`upsertEntry`): its text differs from `baseNote`, the text the editor opened with, which Today, the calendar sheet and Journal pass. Otherwise the note the phone holds now stays, text and time. A grade saved over a note this phone never received (row 53), or received while the editor was open (row 54), leaves that note alone. A delete sets both parts: the day is gone, and its note is `''` as of the delete.
- **What uploads.** With note sync on, a save uploads both parts. With it off, the row has no note columns, so the cloud's note stays as it is (row 52), except an empty note, which has no text: a note cleared while sync was off must still win over an older note on another phone. A tombstone clears the note as of the delete either way.
- **The outbox keeps the newer note.** A later op for a day replaces the queued one, but keeps the queued one's note when that is newer (`syncOutbox.js`). That happens after a delete: a save queued after it that didn't change the note keeps the delete's clearing. Pull decides a queued date against the newer of the phone's note time and the queued op's. An op is dropped only when the cloud holds a strictly newer grade and a note at least as new; an op whose note is newer still uploads it.
- **One switch for the account.** Sync journal notes syncs as a setting with its time (§13). Pull merges settings first, so a change from the other phone applies before the pull decides which notes to upload, and it runs the same transition as a change made here (`applyJournalNotesSwitch`). On: every mood entry is queued, so every note uploads and the cloud keeps each day's newest. Off: one `notes_removal` op is queued. Signing out sets the phone back to off with no time, so the next account's own choice applies.
- **Removal.** `remove_journal_notes()` sets every note of the caller to `''` at time 0, which means never written. It runs as the caller, so row-level security limits it to their rows, and it bypasses the keep-newer rule through a transaction-local flag. It runs only if the switch still reads off when it is pushed: if it was turned on again, every note is already queued. Phones keep their notes, because any note with a time is newer than 0.
- **A phone with note sync on that holds a newer note than a row it just read uploads it again** (`notesNewerThanCloud`). That repairs a removal that raced with the switch being turned back on, when one phone never saw it off.
- **What the properties check.** The two-phone property "with note sync turned on and off from either phone" checks that a note leaves a phone only while its switch reads on, and that once note sync is on and the phones settle, every day ends as its writes left it: the grade of its last save and the note of its last save that changed the note. Each save in the property opens its editor first, and a save made during a sync opens it before the sync starts. The settings property checks that both phones end with the last note choice and that the cloud holds no note once it is off. `npm run test:supabase-local` runs the database rule and the removal against real Postgres.
- **Privacy review** (CLAUDE.md: no new network call without one). `remove_journal_notes()` takes no input, returns nothing, and reads and writes only the caller's rows; `anon` and `public` are revoked. `note_at_ms` is a time, readable only through each user's own rows. An empty note uploads while note sync is off; it carries no text.

### 16. Uploads go in batches: gate 8

A first sign-in queues every day a phone holds, and push sent each mood save or delete in its own request. Counted against the in-memory Supabase, a ten-year history and one sync took 7,300 requests, because each day went up twice: queued by the sign-in, then again by the row 34 requeue on the next sync. At a phone's round trip that is minutes of uploading.

- **Batches.** Moods, check-offs, reminders and settings push through one uploader (`upsertOps` in `src/cloud/sync/cloudPush.js`), 500 rows to a request. The same history now takes 32 requests (the gate 8 test in `syncDesign.prototype.test.js`).
- **One shape per request.** postgrest-js sends a batch with the union of its rows' columns, and PostgREST gives a column a row lacks null. A mood row with note sync off has no note columns, and one with an empty note has them, so rows go in groups by the columns they name, one request each. The fake cloud refuses a batch whose rows name different columns, or that names the same row twice, as Postgres would.
- **A failed request** keeps its own ops queued for the next sync, and the rest still go. A batch fails as one, so a row the database refused would hold back the others in its request. Local validation keeps such rows out: a calendar date, a known grade, numeric times (inferred from `isValidMoodEntry`; not seen fail).
- **The note switch** is read just before each request, as when every day was its own request (§15).
- **Order.** Batched uploads go before the other ops of a push. Nothing depends on the order between them: a removal of every note runs only while the switch reads off, and then no mood row carries note text.

## Order of work after the decisions

Each step is one commit with its failing test first. The prototype's `it.failing` tests become plain tests as each lands.

1. **Done.** Row 34 minimal fix (`>=` to `>`), so mood edits upload again. Prototype Q1 passes. Each device also re-queues its local mood entries once (`moodRequeue.js`), so edits dropped since `9d576d7` reach the cloud. Moods only: habits and goals still push as delete-all snapshots (row 11).
2. **Done.** Row 33, revoked branch: `SIGNED_OUT` that the user didn't ask for no longer wipes. This needs the link state (§1). Shipped with D3's prompt and D4's notice. The link is derived from the saved login on the first launch after the update. Because the bridge now decides from the in-memory link with no await, ops enter the outbox in write order, and the row 36 prototype passes. Sequence numbers (step 5) are no longer needed for that case.
3. **Done.** Row 33, user branch: check pending edits before signing out, and change the alert copy (D2). One confirmation (`src/features/account/confirmSignOut.js`) serves Settings and Account.
4. **Done.** Row 35: local tombstones. The queued `mood_delete` op is the tombstone: it already stays in the outbox until the cloud confirms it, so no new key was needed. It now carries `deletedAt`. Pull doesn't bring back a cloud row that is no newer than a queued delete, and a cloud tombstone newer than a local entry removes it, so deletes made on another device apply here too. The pushed tombstone uses the delete time, not the push time.
5. **Dropped.** Row 36: sequence numbers at write time. Not needed after step 2 (see §2).
6. **Done.** Rows 8 and 11: dirty set in pull, then the transactional replace (or per-row ops) in push. Remove outboxReconcile.
   - **Row 8 done.** Every pull writer is a `…ForSync` storage function that doesn't notify the bridge, so the bridge has no pull-time skip and queues every user write. Pull reads the outbox after the network round trip. A snapshot domain with a queued op is not applied, and the queued snapshot is pushed instead. A mood date with a queued op changes only for a strictly newer cloud row or tombstone, and then the stale op is dropped. The reconcile pass and its file are gone. Remaining window: a write that lands between pull's outbox read and its local apply (milliseconds, no network) is overwritten locally, but its op still pushes, and the next pull brings it back.
   - **Row 11 done** with per-row ops, so nothing was deployed to Supabase. Habits and goals push as upserts on the existing primary keys, then delete only rows the device no longer has (`.in(...)` by date or goal). Every step's error is checked, so a failed op stays queued. A failure at any point leaves the cloud with at least what it had.
7. **Done.** D1, option B. `syncJournalNotes` in settings, off by default; Account → Sync journal notes. While it is off, push sends no note text (read through `src/cloud/sync/notePolicy.js`; a failed read fails the op rather than guessing). Since 2026-12-06 (`docs/DECISIONS.md` § 20, §15) the switch is one setting for the account: turning it on, here or on another phone, re-queues every mood entry, and turning it off removes every note from the cloud; each device keeps every note. The sign-out alert says notes that aren't synced will be deleted, and points to Export. Not covered: goal progress notes and reminder titles, which still sync.

Steps 1 and 2 are the most urgent if production builds have sync on. Until then, every mood edit since sign-in exists only on the device, and a password change wipes that device.

## Decisions

Settled by the owner on 2026-11-28:
- **D1:** option B. Notes stay on the device unless the user turns on "Sync journal notes", and the copy says plainly what syncs.
- **D2, D4:** as recommended below.
- **D3:** as recommended, with no default that moves entries into a different account.
- **D5:** yes.
- **D6:** Kairo has never shipped to TestFlight or the App Store (Maxi, 2026-12-06), so no user has cloud data to protect. Whether production builds turn sync on still needs an EAS check before the first TestFlight build (gate 6).

The original proposals:

| # | Decision | My recommendation |
|---|---|---|
| D1 | Does signing in count as opting in to uploading note text? | **B: notes stay on the device unless the user turns on "Sync journal notes".** It matches AGENTS.md without new crypto. Revisit C if people ask for note backup. |
| D2 | What happens when the user signs out with unsynced edits? | **Try one push. If edits are still pending, say how many and default to Stay signed in.** Replace "Cloud data stays safe" with copy that's true. |
| D3 | A different account signs in on a device that's waiting for the previous user to sign in again | **Ask: keep this device's entries in the new account, or delete them first.** Never merge silently. |
| D4 | Show a "Sign in again to keep syncing" notice in Account when the login is revoked | **Yes, in Account only.** No modal, no badge. |
| D5 | Ship step 1 (`>=` to `>`) before the rest of the design | **Yes.** It's one character, it makes edits upload again, and the prototype already covers it. |
| D6 | Do production builds enable sync? | Moot for existing users: Kairo has never shipped (2026-12-06). Check EAS before the first TestFlight build. |

### 17. A save that changes nothing writes nothing: row 64

Today's Save stays blue for a day that has a grade, so a person can tap it with nothing changed (row 31). That save gave the phone's copy of the day the newest time. On a phone that hadn't yet pulled the other phone's change, that older copy then won, in the cloud and on both phones. The two-phone property found it once it could tap Save without a change: phone B saved grade A for a day, phone A later changed it to grade B, and B's untouched save brought grade A back.

- **The grade is the person's only when they changed it** (`upsertEntry`). Editors pass `baseMood`, the grade they opened with, beside `baseNote`. A grade equal to it is no change, and the day keeps the grade the phone holds now, which a sync may have brought while the editor was open.
- **A save that changes neither part writes nothing.** It returns the stored entry, queues no upload and keeps `updatedAt`, so the day can't come out newer than a change made elsewhere.
- **A save that changes only the note moves the day's time and the note's, not the grade's** (row 71, §21). It keeps the grade the phone holds, with that grade's own time, so a grade a sync brought while the editor was open stays, and a newer grade this phone never received still wins, in the cloud and on the other phone. Until row 71 the grade's time was the day's time, and that newer grade was lost.
- **What the properties check.** The two-phone property taps Save with nothing changed, alone and during a sync, and neither counts as a write. Every save in it is a change only in the parts that differ from what its editor opened with. Two example tests cover an editor opened before the other phone's newer grade arrived, with nothing changed and with only the note changed. Plants T1 to T6 in `npm run check:planted-bugs` put each part of the fix back, and each fails a test.

### 18. A goal change touches only what changed: row 65

The Goals screen kept the list it loaded and saved a goal's new length, or resumed it, by sending the whole goal from that list. A sync runs within half a second of every change, so a log from the other phone could land in between. The save then replaced the goal's days with the list's older ones, and queued a tombstone for each day it dropped, so the other phone's log was deleted on both phones.

- **Length and resume change only those fields** (`setGoalLength`, `resumeGoal` in `goalsStorage.js`), read and written under the goals write lock on the goal as stored now. A change that changes nothing writes nothing.
- **No save drops a logged day.** `upsertGoal` keeps an existing goal's days as stored. Only `addGoalProgress` and `deleteGoal` change them.
- **A progress day leaves the cloud only with its goal.** Push no longer writes a tombstone for a single day, and the bridge and outbox no longer carry day removals. An op an older version queued with day removals deletes none of them, because those removals came from this bug. Pull still applies a day tombstone that an older version wrote. A feature that removes one logged day would need its own removal, with a test that another phone's later log survives it.
- **What checks it.** Storage tests for a save from an older copy, for length and resume, and for a change that changes nothing. A two-phone test where A's list predates B's log. Prototype tests that an edit leaving out a day keeps it here and in the cloud, and that an older version's queued day removal deletes nothing. A Goals screen test that the length and resume go by id. Plants V1 to V5 each fail a test.

### 19. A tap sends what the person saw: row 66

A screen shows what it loaded and doesn't hear about a pull. The Habits screen and Today's strip flipped what the phone held, so a tap on a habit shown unchecked, after a pull brought the other phone's check-off, cleared it on both phones, and the tap seemed to bounce back. The Habits screen also saved its whole tracked list, which undid a habit the other phone had switched on. Row 65 was the same mistake with goals, and rows 54 and 64 with notes and grades.

- **One change, applied to what the phone holds now.** A tap sends the state the screen showed, flipped (`setHabitChecked`). A switch sends one habit (`setHabitTracked`). A new goal goes through `createGoal`, and goal changes go by id. Since rows 76 and 78, a tap, a switch, a pause, a resume or a length takes its time even when the phone already holds what it asks for (§25, §27); an editor's save still changes only what the person changed (§17).
- **Lint holds the line.** UI code can't import `toggleHabitForDate`, `setTrackedHabitIds` or `upsertGoal` (`eslint.config.cjs`; `scripts/eslint/staleCopyWrites.test.js` plants each import and checks lint fails). Storage, sync and tests still use them.
- **What checks it.** Two two-phone tests where B's screen loaded before A's change, screen tests for the Habits screen and Today's strip, storage tests for both calls and for changes that change nothing, and the lint guard test. The check-off property also loads days into a screen at random and taps from it however stale it has grown, and every check-off still ends as its last change left it; with the flip planted back it fails within a few hundred runs (measured). Plants W1 to W8 each fail a test.
- **Fixed by row 76.** The tracked list synced as one row, so when neither phone had pulled, the last to upload won. Each habit now keeps the time of its last switch (§25). Open screens reload when a pull lands (§20).

### 20. The other phone's changes show up: row 67

A sync ran at launch, half a second after a change on this phone, and from Account's Sync button. A phone left in the background pulled nothing until the person changed something, and a screen open when a pull landed kept showing what it loaded until it gained focus again. The other phone's moods, check-offs, goals, reminders and shared settings seemed not to arrive. Rows 54, 64, 65 and 66 grew from the same stale view.

- **A sync when Kairo comes back.** The auth provider runs a sync when the app returns from the background, signed in and linked. A pass through `inactive`, for Control Center or the app switcher, doesn't count. It also starts supabase-js's login refresh when Kairo comes to the front and stops it when Kairo leaves, as the library asks of apps outside a browser, since it can't tell on its own.
- **Privacy review** (CLAUDE.md: no new network call without one). No new call and no new data: the same incremental pull and upload, under the same note policy, now also when the person comes back to Kairo. Nothing runs in the background, and local-only mode runs nothing.
- **Open screens reload when a pull lands.** The engine announces a landed pull (`src/cloud/sync/pullApplied.js`) before it uploads. `useReloadAfterPull` reloads the calendar, Journal, Goals, Reminders, Today's strip and editor, the Habits screen and the theme's shared settings. Each reload compares a cache generation first, so a pull that changed nothing costs a comparison. The calendar and Journal reload only while focused.
- **A draft stays.** Today's editor reloads only while the person hasn't touched the grade or note since it loaded or saved, and no save of theirs is still waiting to write. A pull's merge holds the entries lock, so a save made during it writes after the pull lands. A save then applies against what they opened with (rows 54 and 64).
- **Reminders' generation.** A day's reminders live in their own record, and writing it didn't move the generation the Reminders list compares, so its reload skipped them, pull to refresh included. Every day write moves it now.
- **What checks it.** Provider tests for the return from the background, an engine test for the order (pull, screens, upload), a reload test for each loader, Today's draft and waiting save, and the theme, and a reminders generation test. Plants Y1 to Y11 each fail a test.
- **Still open.** Nothing pulls while Kairo stays open and idle, so the other phone's change arrives after a change here or a return to Kairo. A timer or Supabase Realtime would close that, and either is a product decision (battery and a new connection).

### 21. A day's grade keeps its own time: row 71

A save that changed only the note still moved the day's time, and the day's time was the grade's time (§15, §17). A phone that hadn't received the other phone's newer grade sent its own older grade with that new time, and the database and both phones kept it. A grade chosen on one phone was lost when the other phone added a note. §17 recorded this as a known limit. The two-phone property never produced it, because a random save rarely keeps the grade its editor opened with. With saves that change only the note or only the grade, it shrinks to three steps.

- **Three parts, three times.** The grade (mood, `createdAt`) has its own time, `moodAt` (SQLite `mood_at_ms`, schema 6; cloud `mood_at_ms`, migration `20261210010000_mood_grade_time.sql`). The note keeps `noteAt` (§15). `updatedAt` stays the day's time: when the day last changed or was deleted. Each part keeps its newer value, in pull (`src/cloud/sync/moodMerge.js`) and in the database (`keep_newer_mood_parts()`). A save moves `moodAt` only when the person changed the grade (`upsertEntry`), and the day's time on any change. `moodTimeOf` reads a grade without a time, or with 0, as written at the day's time.
- **A delete keeps the grade it removed.** Whether a day exists goes with the day's time. A delete removes it, unless a later change from any phone brings it back. That was already how a delete met a later save, but the save used to bring back the grade the saving phone held. Now the delete carries the grade it removed, with that grade's time (the `mood_delete` op's `grade`; the tombstone's `mood`, `created_at_ms` and `mood_at_ms`). So the day comes back with the newest grade any phone chose. A delete queued before the update carries none and uploads `mood_at_ms` 0, which never wins. A tombstone holds no note text: the delete clears the note as of its time, and a note written later brings the day back.
- **Why it converges.** Each part is a last-writer-wins register merged by taking the larger time. Whether the day exists is decided by the later of its last change and its last delete, the rule of the LWW-element-Set. Both are in Shapiro, Preguiça, Baquero and Zawirski, "A comprehensive study of Convergent and Commutative Replicated Data Types" (INRIA RR-7506, 2011): the register in §3.2.1 (Specification 8), the set in §3.3.3 (Figure 12). Taking the larger value in each part is commutative, associative and idempotent. With distinct times, phones and the database reach the same day whatever order uploads and pulls arrive in. Equal times keep the incoming part, as before (§9, §15). The report proves no general theorem that a tuple of these is a CRDT; the argument here is the part-by-part maximum.
- **The migration.** It adds `mood_at_ms`, replaces the rule, then sets each live row's grade time to the row's time. The order matters. The old rule skips any write that changes none of its columns, and `mood_at_ms` isn't one, so the same backfill under it changes nothing and reports no error (checked on Postgres 16). The migration therefore fails if any live row is left without a grade time. The next pull reads each backfilled row once more. A build from before the migration leaves `mood_at_ms` out, so its upload keeps the stored grade time and, at that equal time, wins the grade as it used to. Update the app on every phone when the migration goes live.
- **What the properties check.** The oracle states the rule: each day ends with the grade of its last save that changed the grade, and the note of its last save that changed the note. A delete removes the day and clears its note, and a later save brings it back with the newest grade. The commands now include a save that changes only the note and one that changes only the grade. Three two-phone examples cover the stale note save, a note written after the other phone changed the grade and deleted the day, and that delete still queued when the note uploads first. Each fails on the code before row 71. `npm run test:supabase-local` checks the rule against real Postgres. Plants D1 to D11 each fail a test.

### 22. A goal's fields keep their own time: row 72

A goal row uploaded with the goal's `updatedAt`, which a log moves, and the database kept or dropped the whole row by that time (§11). A phone that hadn't heard of the other phone's change to a goal logged a day and sent its older copy of the goal with the log's time. So a goal paused on one phone came back active once the other phone logged it, and a new length went back to the old one (measured in three two-phone tests). §11 recorded this as a known limit. The goals property found it in one run of four, after 236 tests: its oracle gave a goal "the title the phone making the last change showed", which counted a log as a rename.

- **Two parts, two times.** A goal's fields (everything but its days) have their own time, `fieldsAt` (stored in the goal; cloud `fields_at_ms`, migration `20261210020000_goal_fields_time.sql`). Creating, renaming, a new length, pausing, resuming and completing move it. A log moves only `updatedAt`, the goal's activity, unless the log completes the goal: that changes its status, so the fields' time moves too. `goalFieldsTimeOf` reads a goal without one as changed at `updatedAt`. Days keep their own time each, as before.
- **The database keeps each part.** `keep_newer_goal_parts()` keeps whether a goal exists by `updated_at_ms`, its newest change, log or delete, and its fields by `fields_at_ms`. A delete carries the fields it removed, with their time, so a later change or log from another phone brings the goal back with its newest fields, as a later note does for a day (§21). A delete queued before the update carries none and uploads `fields_at_ms` 0, which never wins. An upload that changes nothing is skipped.
- **Pull.** Pull applies goal rows only when this phone has no goal change waiting (§11, §14), so the database is where two phones' goal changes meet. A goal takes the row's fields and the later of the row's activity time and its own. A first sign-in keeps, for a goal on both sides, the fields that changed later and every day.
- **Fixed by row 77.** The fields were one value, so two changes to different fields of one goal on two phones, such as a new length on one and a pause on the other before either syncs, kept the later change's whole set of fields. A goal's status and its length now keep their own times (§26).
- **The migration.** It adds `fields_at_ms`, replaces the goals rule, and then sets each live goal's fields time to its row's time. It fails if any live goal is left without one. The next pull reads each backfilled goal once more. A build from before the migration leaves `fields_at_ms` out, so its upload keeps the stored fields time and, at that equal time, replaces the fields as it used to. Update the app on every phone when the migration goes live.
- **What the properties check.** The goals property's oracle gives each goal the name of its last rename, and each day its last logged value; a log changes its day only. Three two-phone examples cover a pause and a new length that a log on the other phone used to undo, and a log after a change and a delete that brings the goal back with that change. `npm run test:supabase-local` checks the rule against real Postgres. Plants K1 to K9 each fail a test.

### 23. A reminder's parts keep their own times: row 74

A reminder synced as one item with one time (§12). A write on a phone that missed the other phone's change to one part of a reminder sent its older copy of that part, and the database kept the newer row whole. A reorder rewrites every open reminder of the day, so dragging one reminder on a phone that hadn't synced undid "done" on any reminder the other phone had marked (measured in a two-phone test), and marking a reminder done there cleared a time the other phone had set. The reminders property never reordered or set a time; with both added it found the case in each of two runs.

- **Three parts, three times.** Whether a reminder is done, its time of day and its place in the order each keep the time they last changed, inside the item: `doneAt`, `remindAt`, `orderAt` (`src/lib/todos/reminderParts.js`). A change moves only its part's time. A reorder moves the order time of the reminders it moved. Choosing what a part already is keeps its value and takes the time, since it is the person's latest choice (row 78, §27). A part without a time reads as set when the reminder was made.
- **Whether a reminder exists.** The row's `updated_at_ms` is when the reminder last changed in a way that keeps it: made, done or open, a time. A reorder doesn't count, so a reorder on a phone that missed a delete leaves the reminder deleted. A later "done" or a later time brings it back, as a later note does a day (§21). A delete carries the reminder it removed, with its parts, so it comes back with the newest of each.
- **The database keeps each part** (`keep_newer_reminder_parts()`, migration `20261210030000_reminder_parts_time.sql`). Whether the reminder exists keeps its newer value, the item's other fields come from that newer side, and each part takes the newer side's value and time, whichever side the other fields came from. The first version only restored the stored side's parts, which dropped a newer part when the rest of the upload was older; the scenario script on Postgres 16 caught it before anything used it. An upload that changes nothing is skipped. The part times live in the item, so the table gains no column, and a build from before keeps working without them.
- **Pull** merges a day's reminders part by part (`mergeReminderDay` in `src/cloud/sync/reminderMerge.js`), with a change of this phone's waiting winning ties, as for moods. A reminder this phone deleted with the change still waiting stays deleted against an older cloud row. A queued change is dropped only when the cloud holds the reminder and every part it uploads strictly newer.
- **What the properties check.** The reminders property now reorders a day and sets times. Its oracle gives each reminder the done of its last done change and the time of its last time change, present unless a delete came after its last such change. Four two-phone examples cover a reorder after a done, a done after a time, a reorder after a delete, and a time after a done and a delete; each fails on the code before row 74. `npm run test:supabase-local` checks the rule against real Postgres. Plants J1 to J10 each fail a test, J10 being a restart that forgets the part times.
- **Closed by row 81 (§30).** Two phones that reordered the same day could interleave their orders, since a reorder gave its time only to the reminders it moved.

### 24. A save on a day a sync removed while its editor was open: row 75

An editor passes the grade and note it opened with, and a save changes only what the person changed (rows 54 and 64). The save counted any save as a grade change when this phone no longer held the day, which happens when a sync brings the other phone's delete while the editor is open. Save with nothing changed then brought the day back at the save's time, newer than the delete, and with an empty note, since the note counted as unchanged. A note-only save brought it back with the grade the editor showed, claimed as new, which beat a newer grade the delete carried (§21). The notes property found the first in CI on a seed the local runs never drew (seed 480481880); replaying it reproduces the failure on the old code and passes now.

- **A change is measured against what the editor opened with**, whether or not the phone still holds the day (`upsertEntry` in `src/data/storage/moodStorage.js`). Nothing changed is no write, so the day stays deleted, and the save returns `null`.
- **A note-only save on such a day brings it back with the grade the editor showed, timed 1** (`UNCHANGED_GRADE_TIME` in `src/data/model/entry.js`), earlier than any grade written. The newer grade a delete carried wins in the database and on the next pull; a delete without a grade loses to it.
- **What checks it.** Two two-phone examples, one per case, each first asserting that the phone no longer holds the day, and a storage test. Plants Q1 and Q2 each fail them.
- **Still open.** The calendar's edit sheet shows its saved values before the write finishes, so after an untouched save on a day the other phone deleted, the calendar shows the day until it next reloads. The stored data is right.

### 25. Which habits are tracked keeps the newer switch, habit by habit: row 76

The tracked-habits list synced as one row, the whole list stamped with the upload time, and every upload replaced the row. A pull kept the phone's list whole while a change of its own was queued. So a phone that switched a habit before it pulled the other phone's switch uploaded its list without that switch, and the switch was undone on both phones (measured in a two-phone test). The habit property only checked habits off, so it never switched one.

- **Each habit keeps the time it was last switched**, on the phone (`kairo.trackedHabits.syncTimes`, written with the list in one `multiSet`) and in the cloud (`tracked_habits.habit_times`). A switch moves only its habit's time. It takes the time even when the phone already holds the state it asks for, from a pull the screen hadn't shown yet: it is the person's latest choice, so an older switch on the other phone that uploads later can't win over it. The tracked-habits property found that case (seed -1473008452) once each switch flipped what the screen showed. A habit never switched has no time.
- **Pull merges habit by habit** (`src/cloud/sync/trackedHabitsMerge.js`): the cloud's switch wins when it is at least as new as the phone's, and the habit takes its time, as a pulled setting does (§13). A habit neither side switched takes the cloud's place, which is what a pull did before.
- **The database keeps each habit's newer switch** (`keep_newer_tracked_habits()`, migration `20261210040000_tracked_habit_times.sql`). Equal times keep the incoming side, so a retried upload still applies. An upload without `habit_times`, from a build from before, keeps the stored times and so replaces the list as it always did. An upload that changes no habit is skipped.
- **Sign-in keeps the account's list** (§8). The fresh sign-in flow forgets the phone's own switch times before the restore, so the account's list wins whatever the phone switched before. A habit checked off on the device is switched on at sign-in, so it stays tracked over the account's older switch, even when that switch's upload is retried afterwards. Sign-out and Clear all data leave the list with no times, as on a new phone.
- **What checks it.** A two-phone property where both phones switch habits, each switch flipping what its screen shows, sync, switch during a sync, lose requests and sign out and back in: every habit ends as its last switch left it, on both phones and in the cloud, and a switch made during a sync still shows after it. On the code before row 76 it fails within 7 and 29 runs; it passes 1,200 runs now. Two two-phone examples, two sign-in tests, storage tests, and `npm run test:supabase-local` against real Postgres. Plants I1 to I10 each fail a test.

### 26. A goal's status, its length and its details keep their own times: row 77

Row 72 gave a goal's fields one time, apart from its logged days. The two fields that change after a goal is made, its status and its length, still shared that time. A pause on one phone and a new length on the other phone, which had missed the pause, kept only the later change, on both phones (measured in two two-phone tests). The goals property never paused a goal or changed its length.

- **Three parts, three times.** A goal's status, with when it completed or paused (`statusAt`), its length (`lengthAt`), and its details, set when it is made (title, type, category, colour, target, reminder, milestones and notes; `detailsAt`), each keep the time they last changed, inside the goal (`GOAL_PARTS` in `src/data/model/goal.js`). A change moves only the part it touches, compared by value, with the progress count left out since it comes from the logged days; `fieldsAt` still moves on any change to the fields. A part without a time counts as changed with the fields, so a goal from before keeps its parts together. Loading a goal writes every part's time out, so a later change to one part can't move another's. The details came a day later: a length change still moved the time of the title with it, so a phone holding an older title brought it back. The goals property found that in CI (seed 1513292172), since it renames goals through `upsertGoal`, which the app itself doesn't yet.
- **The database keeps each part** (`keep_newer_goal_parts()`, migration `20261210050000_goal_part_times.sql`). The rest of the payload comes from the side whose fields changed last, as in row 72; each part then takes the newer side's values and time, whichever side the rest came from. Equal times keep the incoming part. A tombstone carries the parts it removed, so a later change from another phone brings the goal back with the newest of each. An upload from a build from before has no part times, so its parts take its fields time and replace the parts as they always did.
- **Pull and sign-in.** The pull already takes the cloud's goal only while the phone has no goal change of its own waiting (row 45), so it gets the merged parts. A first sign-in takes each part of a goal on both sides from the side that changed it last (`unionGoals`).
- **What checks it.** The goals property now pauses, resumes and changes lengths, with logs only on goals the phone holds as active. Its oracle gives each goal the title, status and length of their last changes. On the code before row 77 it fails once in two runs (at 257 cases); three two-phone examples, one per part, fail on the code before their fix and pass now, as does CI's seed. A storage test, a sign-in test and `npm run test:supabase-local` against real Postgres. Plants O1 to O9 each fail a test; K2, K4 and K9 point at the new code.

### 27. A tap is the person's latest choice, even when a pull got there first: row 78

Rows 64 to 66 and 74 made a change that changes nothing write nothing, which kept a phone's older copy from winning while records synced whole. A tap from a screen that a pull had gotten ahead of asks for the state the phone already holds: B checks a habit off, syncs, then clears it but hasn't uploaded; A pulls the check-off while its screen still shows the habit clear, and the person taps it. The tap wrote nothing, so B's clear, made before the tap and uploaded after it, won on both phones (measured in five two-phone examples: a check-off, a reminder's done and its time, a goal's pause and its length). Row 76 found the same case for tracked habits.

- **Every tap takes its time.** A check-off (`setHabitChecked`), a reminder's done or time (`setTaskDoneForDate`, `setTaskReminderForDate`), and a goal's pause, resume or length (`archiveGoal`, `resumeGoal`, `setGoalLength`) are written with the tap's time even when the phone already holds that value. The value stays; only the part's time moves, so nothing older is carried along: each part has had its own time since rows 44, 71, 72, 74, 76 and 77.
- **What still writes nothing.** An editor's save that the person didn't change (row 64, §17; row 75, §24) and completing a goal that isn't active. Neither is a choice of a value. A reorder used to skip the reminders that kept their places; since row 81 it sets them all (§30).
- **What checks it.** The five examples fail on the code before row 78 and pass now. The check-off property counts every tap, since a tap flips what its screen showed; the goals property offers Pause only on an active goal and Resume only on a paused one, and counts every length set. Plants W2, J8 and O5 now guard this rule; Q3 and Q4 are new. Each fails a test.
- **Found alongside.** With the check-off property counting every tap, one generated case failed on both the old and the new code: a phone's first write, made during its first sync, recorded its change time only after the sync link loaded, and the pull merged first. The app loads the link before any sync; the test phones didn't. Row 79 makes every sync cycle load the link first.

### 28. A sync cycle loads the sync link first: row 79

A write records its change time for the pull's merge at once only while the phone's sync link is in memory; before the link loads, the bridge records it when the load finishes (`queueWhenLinked`, `src/data/sync/syncBridge.js`). A cycle that started before the link loaded ran anyway: `sessionMatchesLink` let an unloaded link through. The app loads the link at launch, before any sync. The test phones didn't, so a phone's first write, made during its first sync, could land after the pull read the other phone's older change and before its own change time was noted, and the merge cleared it (measured: the check-off property's case failed on 22 of 3,000 interleavings of one command list, on the code before and after row 78). The same gap let a cycle on an unloaded link skip the check of which account it may push into.

- **The cycle loads the link before anything else** (`runSyncCycle` in `src/cloud/sync/syncEngine.js`), then syncs only if the device is linked to the session's account. An unloaded link no longer counts as a match.
- **What checks it.** A two-phone test that every request of a phone's first sync sees the link loaded, and an engine test that a device signing out, or linked to another account, neither pulls nor pushes when nothing had loaded its link. Both fail on the code before. The command list now passes 3,000 interleavings. Plant Q5 fails both tests.

### 29. A grade picked in an editor opened on an empty day is a change: row 80

An editor passes the grade it opened with (rows 54 and 64). On an empty day both editors pass `null`, and the save treated `null` like no base at all, comparing with what the phone held at the save. A pull that brought the other phone's grade while the editor was open made the person's pick of that same grade no change, so it wrote nothing; the other phone's delete, made before the save and uploaded after it, then removed the day on both phones (measured in a two-phone example). It is row 78's case for moods. The note-switching property found it in an eight-run soak (seed -462141446).

- **A null base grade means the editor opened on an empty day** (`upsertEntry` in `src/data/storage/moodStorage.js`), so the grade it saves is a change and takes the save's time. Only a caller that passes no base, `undefined`, compares with what the phone holds. The two-phone test's save helpers now pass `null` for an empty day, as the app's editors do; they had turned it into `undefined`.
- **The same soak corrected two oracles.** The first sign-in property gave a day the grade of its last save, though since row 71 a save that keeps the grade keeps the grade's time; it now uses each grade's own time and each day's last change. The goals property counted a rename to the title the phone already showed; like an editor's save with nothing changed, it now isn't one. Both seeds pass.
- **What checks it.** A two-phone example and a storage test fail on the code before and pass now, as does the soak's seed. Plant Q6 fails both; T2 and Q1 point at the new code.

### 30. A reorder sets the whole day's order: row 81

A reorder gave its time only to the reminders it moved (§23). When two phones reordered the same day before either synced, a reminder that kept its place in the later reorder kept the place the other phone's earlier reorder gave it, and the two orders interleaved. Phone A's [y, z, x] against phone B's later [z, y, x] ended as [y, z, x] on both phones (measured in a two-phone example). It was the limit §23 left open.

- **A reorder is a choice of the whole order** (`reorderOpenTasksForDate` in `src/data/storage/tasksStorage.js`), so every open reminder of the day takes its place and the reorder's time, moved or not. The later reorder then wins for every reminder it arranged. A reminder it didn't know of, added on the other phone, keeps its own place among them. A done reminder isn't part of the order it chose and keeps its time.
- **No change to the database.** Each part already keeps its newer time there (§23). The reorder gives its time to more reminders, so it uploads every open reminder of the day.
- **What checks it.** A two-phone example and a storage test fail on the code before and pass now. Plant J11 puts the old rule back and both catch it; J3 points at the new line. The reminders property now records each reorder and checks that the reminders a day's last reorder arranged keep its order on both phones. With only reverses from empty phones it missed J11 in 4,000 runs, because two phones reversing the same three reminders agree. It now starts both phones with three reminders on one day and reorders in three ways, each leaving a different reminder in place. It caught J11 in three of four runs of 300, shrinking to a swap on one phone and a reverse on the other, and passes 900 runs on the fix (measured).

### 31. The calendar shows what the phone holds once a save settles: row 82

The calendar's edit sheet puts its values on the calendar and closes before the write, so a save feels instant. The write can end otherwise. A save with nothing changed, on a day a sync removed while the sheet was open, writes nothing (row 75, §24), and a write can fail. In both cases the calendar kept showing the sheet's values until it reloaded. After a failed write it showed a grade the phone didn't hold, next to the alert saying the save failed (measured in a hook test).

- **Once the write settles, the day shows what the phone holds** (`showStoredDay` in `src/hooks/useCalendarEntryEdit.js`). It reads the day back and replaces or drops what the calendar shows only when the grade or note differ, so a save that wrote what it showed changes nothing on screen.
- **Today's editor** shows its own values after Save in the same way. There the gap needs an editor the person touched but left unchanged on a day a sync removed, and it clears at the next focus or pull, since a save leaves the editor untouched (row 67). It stays as it is.
- **What checks it.** Hook tests for a save that writes nothing on a removed day and for a failed write fail on the code before and pass now; a third checks that a written save keeps showing. Not checked on a device.

### 32. A change made while the first sign-in runs stays: row 84

A first sign-in reads what the phone made before it, pulls the account, which replaces habits, goals and reminders, then adds back what it read (§8, row 41). Three changes made in that window were undone (measured in two-phone examples). A check-off the person cleared was added back from the read and uploaded as a change made at sign-in, so it came back on both phones. A reminder or a goal deleted came back on the phone until its next sync. And the merge read the goals before merging the check-offs and wrote them back after, so a day logged on a goal in between was lost on both phones. The first sign-in property found the first once it made one change on the signing-in phone wherever the scheduler put it during the sign-in.

- **Each merge runs under its store's write lock** on what the phone holds then (`mergeHabitSelectionsForSync`, `mergeGoalsForSync`, `mergeTaskDayForSync`), as a pull's merges do (rows 39, 44 and 46). A change made while the sign-in runs lands before or after a merge, never inside it.
- **Each merge leaves out what the phone changed since the read.** A change made while the sign-in runs is queued and noted with its time (`queuedChangeTimes`, row 49), and the pull keeps it over the account's older rows. The merge adds back only the check-offs (`withoutChangedSince` in `src/data/sync/firstSignInMerge.js`), reminders and goals the phone hasn't changed or deleted since. The bridge now notes the goals a queued change deleted as well as check-offs and reminders.
- **What needed nothing.** A new check-off, a reminder added, a goal logged and a mood saved while the pull ran already stayed, and moods merge by date in the pull.
- **What checks it.** Two-phone examples for each kind of change made during a sign-in, and for a goal logged while the merge runs; four of them fail on the code before and pass now. Unit tests pin `withoutChangedSince` and the bridge's noting of goal deletions. Plants S8 to S11 and B10 put each piece back. The first sign-in property makes one change on the signing-in phone during its sign-in in most runs and expects it to stand as the newest change. It caught S8 in two of three runs of 200 and passes 2,000 runs on the fix (measured).

### 33. The outbox keeps the newer grade when ops for a day coalesce: row 85

The outbox keeps one op per day (`coalesceOps` in `src/cloud/sync/syncOutbox.js`). A later op replaced the queued one but kept the queued note when that was newer (decision 20). It didn't do the same for the grade. A delete carries the grade it removed (§21, row 71), and a note saved on a day this phone no longer holds gives its unchanged grade the earliest time (§24, row 75), so the other phone's delete wins when the two meet. When the phone deleted the day itself and the person then saved a note from an editor opened before the delete, the note's save replaced the delete in the outbox, and the grade the person chose before deleting went with it. The day came back everywhere with the grade from before that choice (measured in two-phone examples). The mood properties found it once an editor could stay open across other steps.

- **Coalescing keeps the newer of each part** (`laterMoodOp`): the note and the grade each come from the op whose time for them is newer, with equal times keeping the later op. Uploading the coalesced op leaves the cloud as uploading both in order would.
- **What checks it.** Two two-phone examples, with note sync off and on, and an outbox test fail on the code before and pass now. Plant D12 drops the grade again. The case the property found replays clean on the fix, and the three mood properties pass 3,000 cases.

### 34. A change's time orders after everything the phone has seen: row 86

Every merge here keeps the newer of two changes by the time each phone stamped on it (§9). The time was the phone's clock, `Date.now()`. A person can set an iPhone's clock by hand, and one that hasn't reached the network for a while drifts. A phone whose clock ran behind pulled the other phone's change, showed it, and stamped the person's next change with an earlier time, so the next sync undid it on both phones. A phone whose clock had run ahead, then was set right, stamped its later changes before its own earlier ones. Two-phone examples measured it for a grade, a deleted day, a check-off, a tracked habit, a goal's name, status, length and logged days, a deleted goal, a reminder's done state and time, the day's order, a deleted reminder and a first sign-in. Sync journal notes turned off on a phone an hour behind came back on, so notes the person had just made private uploaded again.

- **The clock** (`src/data/sync/changeClock.js`) is a hybrid logical clock (Kulkarni et al., "Logical Physical Clocks", OPODIS 2014, doi 10.1007/978-3-319-14472-6_2, §3.3), kept as one number of milliseconds. The phone remembers the latest change time it has stamped or taken in. `nextChangeTime()` returns the later of the phone's clock and one past that, so two changes never share a time on one phone, and a change made after the phone saw another orders after it (the paper's Theorem 1). Changes neither phone saw keep their clocks' order, as before. The paper keeps a separate counter so its time stays close to the clock; one past the latest is the same rule folded into one number, which fits the existing `*_at_ms` columns, so the database and its triggers don't change.
- **Every change takes its time from it**: a day's save and delete, a check-off, a tracked habit's switch, a shared setting, a goal saved whole, changed by id, logged or deleted, a reminder's part and a day's reminder changes, and what a first sign-in adds and uploads as made now (§8). A pull's start is on the same clock, because the goals merge compares the phone's last goal change with it; read from the phone's clock, it found every later change of the phone's own newer once the phone had taken in a time ahead of its clock, and no goal from the cloud got in again.
- **A pull takes in every time its merges order by** (`src/cloud/sync/pulledChangeTimes.js`): a mood day's own, its grade's and its note's; a goal's own, its fields' and each part's inside the goal; a reminder's own and each part's inside the item, with the time it was made, which a part without a time reads as its own; a check-off's, a logged day's, a setting's and each tracked habit's switch. A reorder doesn't move a reminder's own time (§23), so its part time is needed. A table a pull reads row by row that lists no times fails the pull and its unit test.
- **Kept across launches** at `kairo.sync.changeClock.v1`, loaded by the persistence bootstrap before any storage write. Until it loads, a save would replace a later kept time with a lower one, so saves wait for it, and the load keeps the later of the two.
- **Far-ahead clocks.** A time from a phone set years ahead still counts, and every phone of the account orders its later changes after it. The paper's §4.1 (self-stabilization) ignores messages that move a clock too far past physical time, on servers whose physical clocks are the authority. Here ignoring one would let the far-ahead phone's change win over every later change until real time passed it, which is the loss this fixes. The times are only ordering data: no screen shows them, and the download cursors use the server's transaction ids (§14). A value no clock gives (not a whole number, not positive, or after 2200) is ignored, since taking it would lift every later change past it.
- **What checks it.** Sixteen two-phone examples fail on the code before and pass now, with the other phone's clock an hour behind for its changes and its syncs. A property gives each change a clock offset up to a day either way, which the phone keeps for its syncs, makes each change after a full sync, and checks both phones and a new one against a single phone that made the same changes in order on a right clock. It catches a wall-clock stamp and a pull that takes in no times within the first tests. Unit tests cover the clock and the pulled times. Plants CK1 to CK25 each fail a deterministic test.
- **Lint holds the line.** `src/data`, `src/cloud`, `src/lib` and `src/storage` read the clock only through `nextChangeTime()` or `wallClockMs()` (`src/lib/utils/wallClock.js`), the phone's own clock, for ids, backup keys and log or report times. `Date.now()` fails lint there (`eslint.config.cjs`; `scripts/eslint/namedClocks.test.js` plants it in each layer and checks lint fails). When the rule arrived it named 56 reads. One was a time a merge orders by: a new reminder's created time, which orders a delete against it (`reminderLiveAt`). It came from the phone's clock and was covered only because the write's own change time, taken right after, moved the clock past it. It now comes from the change clock, as a repeat's does, and two storage tests fail on the old stamping.
- **Not covered.** Two changes made without either phone seeing the other still order by their clocks; no clock can tell which a person meant last. A phone whose clock runs ahead keeps winning those until the other phone's clock passes it.

### 35. A sync gets a new access token when the database turns its token away: row 87

Row 86 made a phone's clock stop deciding which change wins. The login had the same weakness. Supabase Auth sends each access token's expiry as its server's time (`expires_at`; `internal/tokens/service.go` in supabase/auth at `825170f`), and the auth client renews a token only when the phone's clock says it is within 90 seconds of that (its GoTrueClient.js in supabase-js 2.105.4, `EXPIRY_MARGIN_MS`). A phone whose clock runs behind sends a token the server has expired, and PostgREST turns it away with PGRST303. Every sync failed and retried with the same token until the phone's clock caught up: about an hour in every two for a phone an hour behind, and all but an hour a day for one a day behind. Queued changes waited in the outbox, so none were lost, but none reached the other phone or the cloud.

- **The fix** (`runSyncCycle` in `src/cloud/sync/syncEngine.js`, with `isLoginRejected` in `src/cloud/supabase/loginRejected.js`): when the pull fails with PGRST303 (the token's claims failed, as when it has expired) or PGRST301 (not valid), the cycle asks for a new token with the refresh token (`refreshAuthSession` in `src/cloud/auth/authService.js`, which calls `refreshSession`, whatever the phone's clock says) and runs again, once. A refused refresh, as for a revoked login, ends the cycle as before, and the auth client reports the session as signed out, which AuthContext handles (row 33). A refreshed session for another account syncs nothing. Any other failure retries in 15 seconds as before.
- **Why not correct the clock instead.** The client could estimate the phone's offset from the server's `Date` header or the token's `iat` and judge expiry on the server's time. That needs a patch inside supabase-js, which owns the expiry check, and the retry covers every reason a token is turned away, a revoked session's included.
- **What checks it.** `src/cloud/supabase/clockBehindLogin.test.js` drives the real supabase-js client against a fake server that keeps the real time: with the phone's clock an hour behind, reads an hour and a minute after sign-in come back PGRST303 and no new token is asked for; `refreshSession` fixes it; with a right clock the client renews by itself. Three engine tests fail on the code before and pass now, and three more pin what doesn't refresh. The fake cloud turns away a phone's expired token until it refreshes (`loginExpired`): a two-phone example expires B's token and checks B's change still reaches A, and the clock property expires tokens among its changes. Account deletion gets a new token and tries once more the same way, with its own tests. Plants LG1 to LG3 are caught.
- **Not covered.** An upload that fails the same way after the pull succeeded leaves its changes queued for the next cycle, whose pull then refreshes; the notes removal is one of those uploads.

### 36. A habit checked off before the first sign-in takes the sign-in's time: row 89

§25 says a habit checked off on the device is switched on at sign-in, so it stays tracked over the account's older switch, even when that switch uploads afterwards. The code gave the habit that time only when the account's list lacked it at the pull. When the other phone had switched the habit off before the sign-in and not uploaded it yet, the pulled list still held the habit, no time was taken, and the switch-off won when it arrived (measured in a two-phone example).

- **The fix** (`trackedAfterFirstSignIn` in `src/data/sync/firstSignInMerge.js`): every habit checked off on the device takes the sign-in's time, whether or not the account tracks it. A switch the other phone makes after the sign-in is newer and still wins.
- **How it was found.** The first sign-in property gained three things on 2026-12-11. Phone A can switch habits. The change phone B makes during its sign-in can land while the merge runs, where no request is in flight, and can mark a reminder done. And the property reads what the sign-in uploads: only check-offs and reminders the phone made go up (§8, row 48), stamped later than every check-off the account held, with B's clock up to a day behind (row 86). The tracked-habit check failed at case 79.
- **What checks it.** Two two-phone examples (the switch-off not yet uploaded, and one made after the sign-in) and a unit test. Plant I11 fails the example and the unit test. Run alone, three times a plant, the property now catches first sign-in plants it had never caught in CI's three-run measurement at `05211b4`: S3, S6, S7, S11, CK24 and CK25 in three of three runs, and I6 and I11 in two of three (measured locally).
- **Not covered.** K8, O4 and X4, the first sign-in's goal and settings unions, need a phone that holds the account's own goal before it signs in, as after an import, and settings changes. The property makes neither yet.


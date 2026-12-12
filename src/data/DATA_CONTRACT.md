# Kairo Data Contract (Local Persistence + Analytics-Ready)

**Data safety & recovery:** see [`docs/DATA_SAFETY.md`](../../docs/DATA_SAFETY.md) and [`docs/ARCHITECTURE_STATE.md`](../../docs/ARCHITECTURE_STATE.md).

This document defines the **canonical data contract** for Kairo.
It is written as engineering rules for downstream analytics/ML and future export jobs.

**App release train:** **0.6.0** (Kairo **v0.6**) — see [`docs/CHANGELOG.md`](../../docs/CHANGELOG.md) § Versioning. **Per-key `v` / `version` fields** in JSON blobs (for example habit envelope **`v: 3`**, goals record **`version`**) are **persistence revisions**, independent of app semver.

## Persisted storage keys

- **`kairo.schemaMeta`**: JSON object: `SchemaMeta`
  - `schemaVersion` (integer ≥ 1): local **forward migration** rail; see `src/data/persistence/` and `docs/DATA_ARCHITECTURE.md`.
  - `migratedAt` (optional unix ms): last successful migration stamp.
  - If unreadable, Kairo quarantines the raw value to `kairo.schemaMeta.corrupt.<timestamp>` and treats disk as **pre-schema** until migrations rebuild meta.
- **`kairo.migrationBackup.<from>_to_<to>.<timestamp>`**: JSON envelope `kind: kairo.migrationBackup.v1` with a **`snapshot`** map of raw AsyncStorage values captured **immediately before** applying the migration step `from` → `to`. Used for recovery forensics; not read during normal app operation. Removed by the full local wipe (Settings → Clear All Data, sign-out), together with every `.corrupt.` and `.migrate_backup.` copy, because snapshots can hold journal text (`purgeLocalBackupCopies`).
- **`kairo.migrationBackup.moodlyConflict.<suffix>`**: raw value of a legacy `moodly.<suffix>` key that migration v1 → v2 found alongside a different `kairo.<suffix>` value. The `kairo.*` value is kept; the legacy one is preserved here for recovery. Removed by the full local wipe like other migration backups.
- **`kairo.entries`**: JSON object map: `{ [date: "YYYY-MM-DD"]: MoodEntry }` — **legacy import source** after SQLite migration (see below). New writes go to SQLite when `kairo.entries.backend` is `sqlite`.
- **`kairo.entries.removedGrades.v1`**: JSON object map `{ [date: "YYYY-MM-DD"]: { mood, createdAt, moodAt } }`: the grade each deleted day had when it went, from a delete on this phone or a pull that removed the day, the newer of two for one day. A save that brings the day back without changing the grade takes it, as the queue and the cloud do (audit row 88). A day's entry goes once the day is live again; Clear All Data and sign-out remove the key. Invalid dates and grades are dropped on read.
- **`kairo.entries.backend`**: `"sqlite"` | absent — set after one-shot import from legacy `kairo.entries` into the local SQLite `mood_entries` table. Test override: `KAIRO_ENTRIES_BACKEND=async|sqlite`.
- **`kairo.settings`**: JSON object: `AppSettings`, plus `syncTimes`: when each shared setting last changed, here or on another phone (`{ [key]: ms }`; a key never changed is absent). Audit row 50, `docs/engineering/SYNC_DESIGN.md` §13.
- **`kairo.habitSelections`**: versioned JSON envelope **`{ v: 3, selections: { [date: "YYYY-MM-DD"]: HabitId[] }, toggleTotals: {} }`** — **legacy import source** after SQLite migration. New writes go to SQLite when `kairo.habitSelections.backend` is `sqlite`.
- **`kairo.habitSelections.backend`**: `"sqlite"` | absent — set after one-shot import from legacy `kairo.habitSelections` into `habit_selections`.
  - **`selections`** is the **only** source of truth for which habits are “on” for each local calendar day. Keys must pass `isValidISODateKey`; each array is **deduplicated** and stored in **stable catalog order** (`HABIT_IDS`).
  - **`toggleTotals`** is **deprecated** (compatibility only). It is always **`{}`** on read/write and must **never** be used for UI counts or analytics. **Marked-day totals** on the Habits screen are **derived** from `selections` only (count distinct dates per habit). Today/journal habit **extensions intentionally do not** load or display those counts.
  - Legacy **`v: 2`** payloads (with `onCounts`) and unknown future **`v`** values with a recoverable `selections` object forward-migrate to canonical **`v: 3`** on read when persistence is writable.
- **Goals engine rules** (unchanged): **`goalsById[*].history`** is the **source of truth** for progress; `progress.currentValue` is **derived** on read/write via `canonicalizeGoalModel` (`src/lib/goals/goalMath.js`). Same local calendar day keeps **one** history row (replace semantics; latest `createdAt` wins when merging duplicates). See `docs/AGENTS.md` § Goals and `docs/GOALS_ENGINE.md`.
- **`kairo.trackedHabits`**: JSON array of `HabitId` — which habits are tracked in the UI strip (see `habitTrackingStorage`).
- **`kairo.trackedHabits.syncTimes`**: JSON object `{ [HabitId]: ms }` — when each habit was last switched on or off, here or on another phone; a habit never switched is absent. Written with `kairo.trackedHabits` in one `multiSet`, so sync keeps the newer switch per habit (audit row 76, `docs/engineering/SYNC_DESIGN.md` §25). Missing or unreadable reads as `{}`.
- **`kairo.tasks`**: versioned JSON object: `TasksRecord` — normalized local task/reminder metadata, recurrence templates/history, lists/tags, and migration marker.
- **`kairo.tasks.day.<YYYY-MM-DD>`**: JSON array: `DayTodoItem[]` — hot per-day **Reminders** shard used by Today/Todo day loads and one-day mutations.
- **`kairo.tasks.dayIndex`**: JSON array: `YYYY-MM-DD[]` — index of day shards for aggregate/debug reads.
- **`kairo.sync.changeClock.v1`**: a decimal string, milliseconds: the latest change time this phone has stamped or taken in from the cloud (`src/data/sync/changeClock.js`, audit row 86, `docs/engineering/SYNC_DESIGN.md` §34). Every change the phone makes takes the later of its clock and one past it, so a change orders after everything the phone has seen, whatever its clock reads. Loaded by the persistence bootstrap before any write, and saved each time it moves once loaded. A value that isn't a whole number of milliseconds between 1970 and 2200 is ignored. Not user data: it survives sign-out and Clear All Data, and an import never writes it.
- **`kairo.sync.cursors.v1`**: JSON `{ userId, tables: { [table]: string } }`: where each table's next download starts, the server watermark from the last pull that finished (gate 8, `docs/engineering/SYNC_DESIGN.md` §14). Cleared by sign-out and every other wipe, by an import, and (moods only) by turning Sync journal notes on or off. An import never writes any `kairo.sync.*` key.
- **`kairo.sync.outbox`**: JSON array of pending cloud sync ops (`src/cloud/sync/syncOutbox.js`). One op per mood date, per habit check-off, per reminder, per shared setting and per snapshot kind. Unreadable values are quarantined to `kairo.sync.outbox.corrupt.<timestamp>`. Cleared on sign-out and Clear All Data. A shared setting queues `{ kind: 'setting_change', key, value, at }` (audit row 50), `syncJournalNotes` included (`docs/DECISIONS.md` § 20); `localOnlyMode` and `cloudBackupPromptDismissed` never queue, because they belong to the phone (§ 19). Turning Sync journal notes off queues `{ kind: 'notes_removal', at }`, one at most, which push runs only if the switch still reads off. A mood op's `entry` carries `noteAt`; a later op for a day keeps the queued op's note when that is newer, so a save queued after a delete keeps the delete's clearing of the note. A `settings_snapshot` op queued by an older build is dropped at the next push. A habit check-off queues `{ kind: 'habit_change', date, habitId, checked, at }`, and a reminder queues `{ kind: 'reminder_change', itemId, date, item, deleted, at }` (`item` is `null` when deleted). A newer change to the same check-off or reminder replaces the queued one (audit rows 44 and 46). Goals snapshot ops also carry what the user deleted since the last upload: `removedGoals` (`{ id, at }`) and `removedProgress` (`{ goalId, date, at }`). Push uploads them as tombstone rows with those times (audit rows 40 and 45). Ops queued before this field existed carry none and delete nothing.
- **`kairo.sync.link`**: JSON `{ state: 'never_linked' }` | `{ state: 'linked' | 'signing_out', userId }` | `{ state: 'needs_sign_in', userId, since }` (`src/cloud/sync/syncLink.js`, `docs/engineering/SYNC_DESIGN.md` §1). Whether this device's data belongs to a cloud account. Local writes are queued for upload only while `linked` or `needs_sign_in`. When absent (first launch after it shipped) it is derived from the saved Supabase login. Unreadable values are re-derived the same way. Only sign-out and account deletion wipe the device; a revoked login moves `linked` to `needs_sign_in` and keeps everything.
- **`kairo.sync.moodRequeue.v1`**: `"1"` | absent. Set after the first sync cycle that queued every local mood entry once more (`src/cloud/sync/moodRequeue.js`), to upload edits the pre-fix reconcile dropped (audit row 34). Not user data; it survives the local wipe, and a later sign-in uploads the device through the full snapshot instead.
- **`kairo.dayTodos`**: legacy JSON object map: `{ [date: "YYYY-MM-DD"]: DayTodoItem[] }`. On first task-store read, valid rows migrate into the task metadata record and day shards once. The legacy key is kept only as a migration source / corrupt quarantine target.
- **`kairo.goals`**: versioned JSON object: `GoalsRecord` (**on-disk payload `version` 2** today — independent of app semver **0.6.0**) — **legacy import source** after SQLite migration. New writes go to SQLite when `kairo.goals.backend` is `sqlite`.
- **`kairo.goals.backend`**: `"sqlite"` | absent — set after one-shot import from legacy `kairo.goals` into `goals` + `goal_progress`.
- **`kairo.insights.reflectionTiming`**: JSON `{ schemaVersion: 1, topicLastSurfacedAtMs: Record<string, number> }` — **presentation cooldown bookkeeping only** (not computed insight payloads). See `docs/INSIGHTS.md`.
- **`kairo.demoSeeded` / `kairo.demoSeedVersion`**: dev/demo metadata only; production user data does not depend on these keys.

### Corruption quarantine (automatic)

If a stored value cannot be parsed/validated, Kairo will:

- Copy the raw value to: `kairo.<key>.corrupt.<timestamp>`
- Reset the primary key to a safe default (`{}` for map stores; default settings/tracked habits where applicable)
- Continue running without crashing
- Delete the quarantined copy on a full local wipe (it can hold journal text)

### User export / import (Settings)

Settings → **Export My Data** / **Import Data** uses the in-code envelope **`kairo.localExport.v1`** (`src/data/persistence/localExport/kairoLocalExport.js`): `formatRevision`, `exportedAtMs`, `schemaMetaRaw`, and `kv` (raw `kairo.*` strings). Export merges SQLite snapshots for mood entries, habit selections, and goals into `kv`. Import restores AsyncStorage then re-imports SQLite domains. Repository: `userDataExportRepository`.

### Day photos (files, this phone only)

**`Documents/day-photos/<YYYY-MM-DD>.<stamp>.jpg`** (`src/data/storage/dayPhotosStorage.js`, `docs/DECISIONS.md` § 24): one photo per local calendar day, a JPEG copy with a long edge of at most 2,048 px. The day's photo is its file with the highest `stamp` (the phone's clock in ms when it was saved, raised past the file it replaces). A write copies to `<name>.part`, checks the copy is not empty, renames it, then removes the day's older file; a load removes `.part` files and older stamps. Files with any other name are ignored and left alone. Never synced, never in Export My Data, never queued in the outbox, and no sync merge reads the folder. Clear All Data and account deletion remove them; sign-out does not. iPhone backups include them.

### Launch log (phone builds only)

Builds made with `KAIRO_LAUNCH_LOG=1` (`npm run phone`) append one line per cold launch to **`Documents/launch-log.jsonl`** (`src/perf/launchLog.js`): `{ v: 1, at, revision, drawnMs, rn }`, where `at` is the wall clock when Today's first frame was drawn, `drawnMs` is `performance.now()` then, and `rn` is React Native's startup marks on the same clock (or `null`). Times and a commit id only, no user data. It keeps the newest 200 lines, is never synced or exported, and App Store builds never write it. Unparseable lines are skipped.

### Persistence invariants (required)

- **Persist-first**: update RAM caches only after AsyncStorage writes succeed.
- **Writes are serialized** per key (prevents lost updates under concurrent saves).
- **UI never touches AsyncStorage** directly; UI imports persistence APIs from `src/storage`.
- See **`docs/DATA_ARCHITECTURE.md`** for repositories, `KeyValueStore`, the migration rail, and **SQLite `mood_entries`**.

### SQLite (local relational store — v0.7 foundation)

File: **`kairo.db`** (`expo-sqlite`, WAL mode). Schema rail: `PRAGMA user_version` via `src/data/persistence/sqlite/` (`CURRENT_SQL_SCHEMA_VERSION` = **6**). Steps: 1 meta table and mood entries, 2 habit selections, 3 goals, 4 rename legacy `moodly_meta` to `kairo_meta`, 5 add `mood_entries.note_at_ms` (nullable; adding a column keeps every row, so it needs no backup copy), 6 add `mood_entries.mood_at_ms` (nullable, the same way; audit row 71). `npm run check:agent-docs` fails if this number drifts from `src/data/persistence/sqlite/schemaConstants.js`.

| Table | Columns | Notes |
|-------|---------|--------|
| `kairo_meta` | `key`, `value` | Import markers (`entries_imported_from_async_v1`, `habits_imported_from_async_v1`, `goals_imported_from_async_v1`, backend flags). |
| `mood_entries` | `date`, `mood`, `note`, `created_at_ms`, `updated_at_ms`, `note_at_ms`, `mood_at_ms` | Primary key `date` (`YYYY-MM-DD`). Indexed by `updated_at_ms` and `substr(date,1,7)`. `mood_at_ms` is `MoodEntry.moodAt`; NULL on rows from before schema 6. `note_at_ms` is `MoodEntry.noteAt`; NULL on rows from before schema 5. |
| `habit_selections` | `date`, `habit_id` | Composite PK `(date, habit_id)`. Index on `date`. |
| `goals` | `id`, `payload_json`, `updated_at_ms` | Goal metadata without embedded history. |
| `goal_progress` | `goal_id`, `date`, `value`, `note`, `created_at_ms` | Composite PK `(goal_id, date)`. |

- **Bootstrap**: `ensureLocalPersistenceReady()` runs AsyncStorage migrations, opens SQLite, applies SQL migrations, then idempotent imports for entries, habits, and goals.
- **Hot paths**: storage modules keep session caches + write locks; SQLite backends touch rows (not full-blob rewrites).
- **Corruption**: legacy AsyncStorage JSON quarantine unchanged, and the one-shot import copies an unreadable `kairo.entries` / `kairo.habitSelections` / `kairo.goals` blob to `<key>.corrupt.<timestamp>` before importing that domain empty; SQLite reads validate rows and drop invalid rows (metadata-only logs).

### Calendar loading API (no extra keys)

- **`fetchMoodCalendarSnapshot()`** (`src/data/storage/calendarSnapshot.js`) reads **`kairo.entries`** (via **`getCalendarEntriesByMonthIndexSnapshot()`** — stable month-map references, no full-record clone on the calendar hot path) and **`kairo.settings`** in one parallel pass. Overlapping inflight reads are **coalesced** (rapid tab switches). Used by **`CalendarScreen`** and **`CalendarView`**. Does **not** introduce new persisted keys.

### Mood / journal read APIs (copy semantics)

| API | When to use | Caller may mutate? |
|------|-------------|-------------------|
| `getAllEntries()` | Full record export, tooling, callers that need owned objects | Yes (defensive copy) |
| `getEntriesSortedDesc()` | Callers that need owned row copies (newest first) | Yes (each row cloned) |
| `getJournalEntriesSortedDescSnapshot()` | **Journal** focus reload / list hot path | **No** — stable cache identity until entries change |
| `getCalendarEntriesByMonthIndexSnapshot()` | Calendar render / `fetchMoodCalendarSnapshot` | **No** — stable month-map refs until affected months change |
| `getAllEntriesWithMonthIndex()` | Legacy callers needing record + index with defensive copies | Yes |
| `fetchMoodCalendarSnapshot()` | Calendar month + year screens | **No** for `byMonthKey` |

**Writes:** `upsertEntry` / `deleteEntry` load the session cache via internal **`loadEntriesCacheIfNeeded()`** inside the write lock (no full-record clone on warm paths). Public read APIs above are unchanged for mutation safety.

## Persisted domain types

### `MoodEntry`

```ts
type MoodGrade = 'A+' | 'A' | 'B' | 'C' | 'D' | 'F'

interface MoodEntry {
  date: string;      // ISO local date key, "YYYY-MM-DD"
  mood: MoodGrade;   // categorical grade
  note: string;      // user-provided text (trimmed; clamped at boundary)
  createdAt: number; // unix ms (first creation)
  updatedAt: number; // unix ms the day last changed: its grade, its note, or a delete it came back from
  noteAt?: number;   // unix ms the note's text last changed; 0 = never written (docs/DECISIONS.md § 20)
  moodAt?: number;   // unix ms the grade last changed (audit row 71)
}
```

### Invariants (required)

- `date` must be a valid local date key in the format `YYYY-MM-DD`
- the storage record key must equal `entry.date`
- `mood` must be one of the valid grades
- `note` is treated as **sensitive** data; do not log it
- `createdAt <= updatedAt`
- `0 <= noteAt <= updatedAt`. A save moves `noteAt` only when the person changed the note: Today, the calendar sheet and Journal pass `baseNote`, the text they opened with, which is compared and never stored (audit row 54). They also pass `baseMood`, the grade they opened with: an untouched grade keeps the one the phone holds, and a save that changes neither the grade nor the note writes nothing and keeps `updatedAt` (audit row 64). Reads go through `noteTimeOf` (`src/data/model/entry.js`): an entry without a valid `noteAt` (written before it existed, or an export from before) counts its note as written at `updatedAt`, and an empty note as never written. Loads from disk, validated records and pull merges always carry it.
- `0 < moodAt <= updatedAt`. A save moves `moodAt` only when the person changed the grade (audit row 71), and `updatedAt` on any change, so a save that changes only the note can't make this phone's older grade the newer one. Reads go through `moodTimeOf`: an entry without a valid `moodAt`, or with 0, counts its grade as written at `updatedAt`. Loads from disk, validated records and pull merges always carry it. A delete queues the grade it removed, with its `moodAt` (`docs/engineering/SYNC_DESIGN.md` §21). A note-only save on a day a sync removed while its editor was open stores the editor's grade with `moodAt` 1 (`UNCHANGED_GRADE_TIME`), so a newer grade the delete carried wins (audit row 75, §24).

### `AppSettings`

```ts
type CalendarMoodStyle = 'dot' | 'fill'
type AppearancePreference = 'system' | 'light' | 'dark'
type MoodGradeColorStyle = 'solid' | 'gradient'

interface AppSettings {
  appearance: AppearancePreference
  calendarMoodStyle: CalendarMoodStyle
  moodGradeColorStyle: MoodGradeColorStyle
  /** When true, Today shows habit chips (see `kairo.habitSelections`). */
  habitsEnabled: boolean
  /** When true, Today shows the Goals preview backed by `kairo.goals`. */
  todayGoalsEnabled: boolean
  /** When true, Today shows the **Reminders** extension with per-day task projections (`kairo.tasks`). */
  todayTodoEnabled: boolean
  /** Order of extension slots on Today (permutation of `habits` | `goals` | `todo`). */
  todayExtensionsOrder: ('habits' | 'goals' | 'todo')[]
  /** When true, optional cloud backup onboarding prompt was dismissed. */
  cloudBackupPromptDismissed?: boolean
  /** When true, user skipped cloud sign-in and uses Kairo local-only until they sign in. */
  localOnlyMode?: boolean
  /** Decision D1 and § 20: when true, mood entry notes upload with sync. Default false. One choice for the account. */
  syncJournalNotes: boolean
}
```

- **`appearance`**: drives **`AppThemeProvider`** resolution with the OS scheme when `system`.
- **`calendarMoodStyle`**: full-color day fill vs dot under the day number in **`MonthGrid`**.
- **`moodGradeColorStyle`**: **`solid`** uses **`mood`** only; **`gradient`** uses **`mood`**, **`moodGradientMid`**, and **`moodBloomAccent`** (**`#FFB7E5`** at 100%) per grade on a **135°** (`TL→BR`) `LinearGradient` — see `moodGradeBloom.js` (meaning/order of grades unchanged).
- **`habitsEnabled`**: when true, Today shows habit chips; selections persist per day under **`kairo.habitSelections`**. Source of truth: `src/types/settings.types.js` + `src/lib/constants/habitsCatalog.js` (habit ids).
- **`todayGoalsEnabled`**: when true, Today shows compact active-goal previews from **`kairo.goals`**.
- **`todayTodoEnabled`**: when true, Today shows **Reminders** with day-filtered tasks from **`kairo.tasks`**.
- **`syncJournalNotes`**: `false` by default and for any non-`true` stored value. One choice for the account (`docs/DECISIONS.md` § 20): it syncs as a `setting_items` row with the time it changed, like the other shared settings. While false, sync uploads no note text (an empty note still goes, with its time). Account → Sync journal notes changes it through `setSyncJournalNotes`, and a pull that brings another phone's change runs the same transition: on queues every mood entry, off queues one removal of every note in the cloud. Every phone keeps its notes. Signing out (and Clear All Data) sets it back to `false` and drops its time, so the next account's own choice applies. Goal progress notes and reminder titles are not covered and still sync.
- **`todayExtensionsOrder`**: visual stack order for visible Today extension slots; enabling a toggle moves that slot to the bottom.

### `DayTodoItem`

Compatibility projection for a day-scoped reminder row. New day-scoped writes persist to `kairo.tasks.day.<YYYY-MM-DD>` shards; `DayTodoItem` remains the UI-facing shape for Today/Calendar/Todo day flows.

```ts
interface DayTodoItem {
  id: string
  title: string
  done: boolean
  createdAt: number
  sortIndex: number
  /**
   * Optional local time-of-day cue: minutes from **local midnight**, `0..1439`.
   * In-app display/overdue styling only — does **not** schedule OS notifications.
   */
  reminderMinutes: number | null
  doneAt?: number     // unix ms `done` last changed (audit row 74)
  remindAt?: number   // unix ms `reminderMinutes` last changed
  orderAt?: number    // unix ms `sortIndex` was last set; a reorder sets every open reminder's (row 81)
}
```

Each part keeps the time it last changed, so two phones can change different parts of one reminder and keep both (audit row 74, `docs/engineering/SYNC_DESIGN.md` §23). A part without a time reads as set at `createdAt` (`reminderPartTime` in `src/lib/todos/reminderParts.js`). Choosing what a part already is still takes the time (audit row 78), and a reorder sets the place of every open reminder of the day (row 81). The times live in the shard's items, so the shard format keeps its shape. Every write of a day is checked as a load checks it (audit row 83): an item without an id or a title is dropped, a time of day outside 0 to 1439 is cleared, and a part time that isn't positive is left out.

### `Task`

Normalized task/reminder row. The current UI uses day-scoped projections; the model already supports future Inbox/Upcoming/Lists/recurrence/detail surfaces.

```ts
interface Task {
  id: string
  title: string
  notes: string
  status: 'open' | 'completed' | 'archived'
  priority: 'low' | 'medium' | 'high' | 'urgent'
  listId: string | null
  dueDate: string | null
  reminders: TaskReminder[]
  recurrence: TaskRecurrence | null
  subtasks: TaskSubtask[]
  tagIds: string[]
  sortIndex: number
  createdAt: number
  updatedAt: number
  completedAt: number | null
  archivedAt: number | null
  source: 'dayTodo' | 'task'
}
```

`TasksRecord` also carries `listsById`, `tagsById`, `historyByTaskId`, and `migratedLegacyDayTodosAt`. Legacy `DayTodoItem` ids are migrated into date-scoped task ids (`dayTodo:<date>:<legacyId>`) and day shards so identical legacy ids on different days cannot overwrite each other. Recurrence generation is bounded and persists `lastGeneratedDate` to avoid duplicate occurrences after restart.

### `Goal`

Local-first progress model. Today shows compact previews; the full Goals screen owns creation, progress, completion, and archive behavior.

```ts
type GoalType = 'habit' | 'target' | 'average' | 'project'

interface Goal {
  id: string
  type: GoalType
  status: 'active' | 'completed' | 'archived'
  title: string
  category: GoalCategory
  customCategory: string | null
  accentColor: string
  progress: GoalProgress
  reminder: GoalReminder | null
  milestones: GoalMilestone[]
  history: GoalHistory[]
  notes: string
  createdAt: number
  updatedAt: number   // unix ms of the goal's newest change or log (its activity)
  fieldsAt: number    // unix ms its fields last changed; a log moves it only when it completes the goal (audit row 72)
  statusAt: number    // unix ms its status (with completedAt, archivedAt) last changed (audit row 77)
  lengthAt: number    // unix ms durationDays last changed
  detailsAt: number   // unix ms type, title, category, colour, target, reminder, milestones or notes last changed
  completedAt: number | null
  archivedAt: number | null
}
```

`fieldsAt <= updatedAt`. Reads go through `goalFieldsTimeOf` (`src/data/model/goal.js`): a goal without a valid `fieldsAt`, written before audit row 72, counts its fields as changed at `updatedAt`. It lives inside the goal, so the stored record keeps `version: 2`. A delete queues the goal's fields as it removed them (`docs/engineering/SYNC_DESIGN.md` §22). `statusAt`, `lengthAt` and `detailsAt` are each `<= fieldsAt`; read through `goalPartTime`, a missing one counts as `fieldsAt`, and loading writes all three out (audit row 77, §26).

Goal writes are normalized at the storage boundary: invalid local date keys and non-finite progress values are rejected, notes/labels are bounded, and very long history/milestone arrays are capped for current single-blob storage safety.

Goal progress logging is idempotent per `goalId + date`: an existing same-day log may update its note, but it must not increase progress again. Paused goals (`status: 'archived'`) reject hidden progress writes. List/Today rendering should use lightweight goal summaries instead of cloning full histories.

## Validated vs raw vs derived layers

- **Raw persisted**: untrusted JSON from AsyncStorage.
- **Validated domain**: runtime-validated, normalized objects safe for analytics/ML.
- **Derived analytics**: deterministic, pure outputs (daily series, aggregates, trends).

## AI/ML readiness conventions (design)

- **Numeric mood mapping**: `A+→5, A→4, B→3, C→2, D→1, F→0` (monotonic “better→higher”)
- **Missing days**: derived datasets can optionally fill gaps with `hasEntry=false` rows
- **Embeddings readiness**:
  - notes are normalized (trim + whitespace collapse)
  - chunking strategy: split by sentences and cap chunk length (e.g. 256–512 chars) (future)
- **Determinism**:
  - all selectors return stable ordering
  - all aggregations are reproducible from the same source record


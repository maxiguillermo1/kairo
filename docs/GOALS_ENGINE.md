# Goals engine (local-first)

This note complements **`docs/AGENTS.md`** § Goals — it is the **technical contract** for the progress engine.

## Product shape

- **Goals** are **long-horizon tracking** (targets, streaks, optional day-length). They are **not** the Habits chip strip; Habits use `kairo.habitSelections`.
- **`GoalsScreen`** is the full **create / log / manage** hub. **Today** (`TodayGoalsExtension`) is **summary-only**: it calls **`getTodayGoalSummaries`**, shows percent + `completedToday`, and **deep-links** to `Goals` with `{ date }`. It must not mutate goal state.

## Source of truth

- **`GoalHistory`** rows (local **`YYYY-MM-DD`** `date`, `value ≥ 0`, `note`, `createdAt`) are canonical.
- **`progress.currentValue`** is **always derived** from merged history + **`Goal.type`** (`canonicalizeGoalModel`). Persisted `currentValue` on disk may be stale; loaders and writes reconcile it.

## Same-day logging

- **Rule**: **replace** the row for that calendar day (no cumulative “stack” of multiple rows per day). When the user logs again, **`createdAt`** updates so **merge** picks the latest row if duplicates ever appear.
- **Idempotency**: `addGoalProgress` returns early (no disk write) when **value + note** match the existing row for that day.

## Lifecycle

| `status`   | Appears in Today active previews | New `addGoalProgress` |
|------------|----------------------------------|------------------------|
| `active`   | yes                              | allowed                |
| `completed`| no                               | rejected (no-op clone) |
| `archived` | no                               | rejected (no-op clone) |

- **`deleteGoal`**: removes the goal from `goalsById` (destructive).
- **`completeGoal`**: marks **`active` → `completed`** with `completedAt` set; preserves history.
- **`setGoalLength`** and **`resumeGoal`**: change only the length (and reopen a completed goal made never ending), or the status, on the goal as stored now. A screen calls these with the goal's id, never a whole goal from its list, which can be older than a log another phone sent (audit row 65). A change that changes nothing writes nothing.
- **`createGoal`** makes a new goal and refuses one with an id. Screens use it, and UI code can't import `upsertGoal`.
- **`upsertGoal`** creates a goal, or updates one from the fields given, for storage, sync and tools. An existing goal keeps its logged days as stored: only `addGoalProgress` and `deleteGoal` change them.
- **Two times.** `updatedAt` moves on every change and log. `fieldsAt` moves only when the goal's fields change: creating, a new length, pausing, resuming, completing, and a log that completes the goal. Sync keeps a goal's fields by `fieldsAt`, so a log on a phone that missed the other phone's change to the goal can't undo it (audit row 72, `docs/engineering/SYNC_DESIGN.md` §22). Its status, its length and its details (title and the rest set when it is made) also keep their own times (`statusAt`, `lengthAt`, `detailsAt`), so a pause on one phone and a new length on the other both stay (audit row 77, §26).

## Storage

- Key: **`kairo.goals`**. Record: **`GoalsRecord`** with **`version: 2`** (`GOALS_RECORD_VERSION` in `goalsStorage.js`) — this is the **on-disk goals payload revision**, not the Kairo app marketing version.
- **Goals disk format v1 → v2**: on first read of a v1 payload, a **`kairo.goals.migrate_backup.<timestamp>`** copy of the raw JSON is stored, then the canonical v2 record is written. Safe to run repeatedly (idempotent).
- **Corrupt JSON**: quarantine to `kairo.goals.corrupt.<timestamp>` and reset to an empty safe record (see `goalsStorage.js`).

## APIs (repository)

`getGoals`, `createGoal`, `upsertGoal`, `addGoalProgress`, `setGoalLength`, `resumeGoal`, `archiveGoal`, `completeGoal`, `deleteGoal`, plus read-optimized **`getGoalSummaries`** / **`getTodayGoalSummaries`**.

## Tests

- Pure math: `src/lib/goals/goalMath.test.js`
- Storage + migration: `src/data/storage/goalsStorage.test.js`
- Today contract: `src/components/todayExtensions/TodayGoalsExtension.test.jsx` (uses `eslint-disable no-restricted-imports` to spy the same `goalsStorage` binding the UI resolves through repositories)

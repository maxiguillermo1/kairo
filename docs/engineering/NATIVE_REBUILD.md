# The native rebuild

Decision 25 (`docs/DECISIONS.md`): Kairo becomes a native iPhone app, Swift screens over a Rust core. This file is the plan, what is done, and how each part is checked. It changes as the work does.

## Finish line

The native app replaces the React Native app when all of these hold, each shown by a check that can fail:

1. Every row of the feature map (`docs/engineering/FEATURE_MAP.md`) that 1.0 keeps has a native row with the same observable success.
2. The ship bar's eight gates (`docs/engineering/SHIP_BAR.md`) are met by the native app. Gate 1 means every audit row about sync has a native test that fails on its bug.
3. The React Native app's data on a phone is read in without loss, checked on a copy of a real container.
4. Maxi has used it on the iPhone Duo, folded and open, and says the feel is right. No measurement stands in for that.

## Shape

| Part | Where | Rule |
|---|---|---|
| Core | `native/crates/kairo-core` | Days, moods, notes, the change clock, SQLite. No UI, no FFI, no clock, no network. Everything here runs under `cargo test` on Linux. |
| Swift API | `native/crates/kairo-ffi` | UniFFI. Turns text into days, reads the phone's clock, holds the one open store behind a lock. |
| App | `native/ios` | SwiftUI. Draws what the core says and asks it to change things. `project.yml` generates the Xcode project. |
| Scripts | `native/scripts` | `build.sh` (core for iPhone and Simulator, bindings, project, Simulator build, UI tests), `phone.sh` (install on the iPhone). |

The layout follows the width it is given: three tabs when narrow, the year beside the day at 700 points or more. The iPhone Duo folding is a change of width, and what is open lives in one model (`Timeline`), so folding loses nothing. Not yet seen on a Duo.

## Increments

Each one ends with its check passing. The order puts what Maxi sees first and what is hardest to verify, sync, last, when the core's habits are set.

| # | What | Check | Status |
|---|---|---|---|
| 1 | Days: a mood and a note per day, the year map, the journal. Local only. | Core: 29 tests at first (43 now with habits and photos), one a model-based property with the app closed and opened at any point; 7 planted breaks each fail one. App: two UI tests in a Simulator (a mood and a note survive a relaunch; a note waits for a mood). | Done in CI at `d3bfa3f` (Native run 48929013832): the core's tests pass on Linux, and on a Mac runner the app compiles, both UI tests pass in an iPhone Simulator, and a launch writes its log. Not yet run on a phone, and nobody has looked at it: the Simulator's screenshots are in the run's `native-reports` files. |
| 2 | The look: Kairo's design on the system's own materials, the app icon, the year map as the first thing seen, the Duo's two layouts tuned on the device. | Maxi on the Duo, plus screenshots from the Simulator run, which CI prints into its log (`native/scripts/screenshots.sh`). | Started. The icon, this month under Today, the journal by month and the two-pane layout are in and were looked at in Simulator screenshots (iPhone and iPad). Looking found month names drawn as "M12" and a misplaced title in the wide layout, both fixed. Not yet seen on the Duo. |
| 3 | Habits, goals and reminders as day context. | Core tests per rule in `docs/AGENTS.md`; UI tests per feature-map row. | Habits done: seven habits, check-offs per day kept with their time when cleared, hide and show. Schema 2, with a test that a file from the first build gains habits and keeps its days. 5 core tests, the model-based property extended, 4 planted breaks caught, one UI test. Reminders done: added to a day, marked done with its own time, deleted as a dated row; ids carry the phone's own id; schema 3. 4 core tests, 5 planted breaks caught, one UI test. Goals not started. |
| 4 | A photo on a day (decision 24), in the core's store folder, never synced. | The storage tests of `dayPhotosStorage.test.js`, ported. | Core done: the same write order as the React Native store (copy to `.part`, check, rename, remove the old file; sweep on open), 6 tests, 6 planted breaks caught. The app picks with the system's PhotosPicker and keeps a 2,048-pixel JPEG made from the pixels. The picker itself is not driven by a test and has not been used on a device. |
| 4b | Settings: where the data is kept, Clear All Data (asks first; removes days, habits, reminders and photos), the version. | A core test that no table keeps a row and the clock and the phone's id stay; 4 planted breaks, one a table, each caught; one UI test. | Done in the core; the app's part is waiting on CI. |
| 5 | Reading in the React Native app's data: `kairo.db` and AsyncStorage from a copied container, and the export file. | A fixture container made by the React Native tests; every row and setting accounted for. | |
| 6 | Sync with Supabase. Each part's own time, tombstones, the outbox, first sign-in, the change clock across phones. | The two-phone properties, rewritten against the core with a fake cloud; every sync audit row planted and caught; the local Supabase checks. | |
| 7 | Accessibility, privacy manifest, App Store answers, TestFlight. | Gates 4 to 7 as written. | |

## What carries over

- The audit (`docs/engineering/AUDIT_2026-11.md`) and the sync design are the list of bugs the core must not have. Each row becomes a core test before its feature counts as done.
- The data contract: the core's `mood_entries` table has the React Native app's columns, so increment 5 reads that table as it is.
- The method: failing test first, planted breaks for every new check, evidence labels in every report.

## What does not

Android, Expo, EAS, and the JavaScript tests. They stay in the repo until the finish line, then go in one change.

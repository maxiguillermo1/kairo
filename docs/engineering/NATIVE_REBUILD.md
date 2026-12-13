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

## On the phone

The first phone run (through an npm script since replaced by `scripts/ios/phone.sh`) ran on Maxi's Mac on 2026-12-12 and worked the first time: revision `42afcef`, signed with his team, installed on the iPhone Duo (iPhone19,4) beside the React Native Kairo, and opened. The first screen drew 109 ms after iOS started the app (measured on the phone by `LaunchLog`, one launch, a Release build, an empty store). That is one launch, not gate 3's median of five, and it is not the same measure as the React Native app's 580 ms, which ran from the Mac's launch request. How it looks and feels folded and open is still Maxi's to say.

Updating the phone is one command from any folder, the same place and shape as Media Vault's: `bash ~/Developer/kairo/scripts/ios/phone.sh`. It gets the newest `main` itself (fast-forward only, and never over uncommitted changes or from another branch), builds the core without printing the compilers' lines, builds and signs, installs, opens, and prints the launch time. `native/scripts/phone-selftest.sh` runs it on any machine with stand-ins for Xcode, cargo and the phone through six states of the Mac, 12 checks, and three planted breaks each fail it. It has not yet run on the Mac in this form.

## Increments

Each one ends with its check passing. The order puts what Maxi sees first and what is hardest to verify, sync, last, when the core's habits are set.

| # | What | Check | Status |
|---|---|---|---|
| 1 | Days: a mood and a note per day, the year map, the journal. Local only. | Core: 29 tests at first (43 now with habits and photos), one a model-based property with the app closed and opened at any point; 7 planted breaks each fail one. App: two UI tests in a Simulator (a mood and a note survive a relaunch; a note waits for a mood). | Done in CI at `d3bfa3f` (Native run 48929013832): the core's tests pass on Linux, and on a Mac runner the app compiles, both UI tests pass in an iPhone Simulator, and a launch writes its log. Not yet run on a phone, and nobody has looked at it: the Simulator's screenshots are in the run's `native-reports` files. |
| 2 | The look: Kairo's design on the system's own materials, the app icon, the year map as the first thing seen, the Duo's two layouts tuned on the device. | Maxi on the Duo, plus screenshots from the Simulator run, which CI prints into its log (`native/scripts/screenshots.sh`). | Started. The icon, this month under Today, the journal by month and the two-pane layout are in and were looked at in Simulator screenshots (iPhone and iPad). Looking found month names drawn as "M12" and a misplaced title in the wide layout, both fixed. Not yet seen on the Duo. |
| 3 | Habits, goals and reminders as day context. | Core tests per rule in `docs/AGENTS.md`; UI tests per feature-map row. | Habits done: seven habits, check-offs per day kept with their time when cleared, hide and show. Schema 2, with a test that a file from the first build gains habits and keeps its days. 5 core tests, the model-based property extended, 4 planted breaks caught, one UI test. Reminders done: added to a day, marked done with its own time, deleted as a dated row; ids carry the phone's own id; schema 3. 4 core tests, 5 planted breaks caught, one UI test. Goals core done (no FFI or Swift yet): the four kinds, active, completed and paused, a length of some days, never ending or none, and status, length and details each with their own time beside the fields' time and the activity time (audit rows 72, 77, 78). One log per day in `goal_progress`; a new log replaces the day, the same amount and note again writes nothing, amounts are 0 or more and days are `Day`s. Current value, days logged, percent, streak and done-on-a-day are worked out from the days, never stored. Create, log, complete, pause, resume, set length, delete (a dated row that keeps the fields; its days go). Schema 7. Checked by 4 unit tests of the math, 14 tests ported from `goalMath.test.js` and `goalsStorage.test.js` with their times, a model-based property (200 cases, the app closed and opened at any point), and a test that a schema 6 file opens with every row of every table unchanged and then takes goals. 17 planted breaks each fail a test. An independent blind review (a separate agent that did not write the code, 2026-12-12) passed its own probes of the math, same-day replace, the double tap, paused and completed goals and completion without a length, and planted three breaks of its own (a grace day in the streak, percent without a length counted in days, a changed note on the same amount dropped), each caught. It found one rule wrong, since fixed with a failing test first: notes and a log's note keep 200 characters, as the React Native app's `normalizeNote` does before its own 240 and 1,000 cuts. Kept as the spec says, for Maxi to decide: with no length set, a goal completes when its logged days reach its target value, so a "30 minutes" target goal completes after 30 logged days. Not built: category colour and custom category name, milestones, a goal's reminder, editing details after it is made, the insight text, reading goals from the export file, sync, Swift screens. |
| 4 | A photo on a day (decision 24), in the core's store folder, never synced. | The storage tests of `dayPhotosStorage.test.js`, ported. | Core done: the same write order as the React Native store (copy to `.part`, check, rename, remove the old file; sweep on open), 6 tests, 6 planted breaks caught. The app picks with the system's PhotosPicker and keeps a 2,048-pixel JPEG made from the pixels. The picker itself is not driven by a test and has not been used on a device. |
| 4b | Settings: where the data is kept, Clear All Data (asks first; removes days, habits, reminders and photos), the version. | A core test that no table keeps a row and the clock and the phone's id stay; 5 planted breaks, four of them a table, each caught; one UI test. | Done in CI at `88eb738` (Native run 48954728488): the UI test clears a graded day through Settings. That run is also the first where the reminder UI test passed. Its first run failed because one reminder reached VoiceOver as two buttons; the row now carries its name and value on the button itself, and the test counts the rows. |
| 5 | Reading in the React Native app's data from its export file (Settings, Export My Data). The two apps have different ids, so one cannot open the other's files on a phone; the export is the way across. | A file written by the React Native app's own storage code (`src/data/repositories/nativeImportFixture.test.js` fails when that app would write it differently); every day, check-off, habit choice and reminder in it accounted for; a property that two files read in either order leave the same data. | Core and FFI done: days with each part's time, habit check-offs, hidden habits and reminders are merged, the newer part winning, in one transaction. 25 core tests and 3 FFI tests, one the property at 400 cases; 57 planted breaks each fail a test. Goals stay in the file and are counted for the person, since this build has none yet; the same file can be read again once it does. A reminder's time of day comes in since schema 5 (below). Settings has the button and says what came in. Its UI test hands the app the file's text, because a test cannot drive the system's file picker, so the picker itself is unverified until it is used on a phone. Done in CI at `d0a241c` (Native run 48956909142): the test reads the file in through Settings, checks the words it shows, and finds a day from the file in the journal. |
| 5b | A reminder's time of day (schema 5): minutes after midnight, with the time it last changed, shown beside the reminder. A cue inside the app, with no notification, as in the React Native app. Set from the reminder's hold menu or VoiceOver's actions. | Core tests for set, change, take away, the day's first and last minute, and a file from schema 4; the import reads it by the React Native app's rules and merges it by its own time; one UI test. | Core, FFI and import done, the planted breaks above included. The reminder's place in the day's order is read in since schema 6 (below). Done in CI at `48e4f6f`: a UI test holds a reminder, sets a time, and finds it still there after a relaunch. |
| 5c | Privacy manifest (gate 4): `native/ios/Kairo/PrivacyInfo.xcprivacy` declares no tracking, nothing collected while the app sends nothing, and the three required reason API categories its binary calls (file timestamps, user defaults, disk space), with the reasons reviewed for the React Native app's same uses. | `native/scripts/check_privacy_manifest.py` reads the manifest out of the built app and the undefined symbols of its binary, and fails when a called category is not declared or a reason is not Apple's for it. Its rules are proven on any machine against 11 planted manifests. | Done in CI at `48e4f6f` (Native run 48961460746): the check read the manifest out of the built app and found the binary calls those three categories and no system boot time API, so that category, declared at first by analogy with the React Native app, was taken out. The check runs on the Simulator build; the iPhone Release build is not checked yet. The reason codes are reported, not verified at the source: Apple's page for them did not return its tables to this session, so they rest on the earlier review of the React Native manifest and two secondary sources. App Store Connect's own check at upload is the test that settles it. Sync will add collected data types. |
| 5d | VoiceOver on the year map (gate 5): each day is a button where its cell is, read as the date, its mood or "no mood", and "today"; activating it opens the day. The month's name is a heading that says how many days have a mood. The drawing stays one pass. | One UI test: it finds today's cell by what VoiceOver would read, counts the month's other days, taps the cell where the element says it is and checks the day opens with its mood. | Done in CI at `85596d2` (Native run 48966015914), with all 8 UI tests. An older test had read the month's count from the month's name and failed once on the new shape; it now reads the heading's value. Not yet tried with VoiceOver itself on a phone. |
| 6 | Sync with Supabase. Each part's own time, tombstones, the outbox, first sign-in, the change clock across phones. | The two-phone properties, rewritten against the core with a fake cloud; every sync audit row planted and caught; the local Supabase checks. | |
| 7 | Accessibility, privacy manifest, App Store answers, TestFlight. | Gates 4 to 7 as written. | |

## Reading in an export is a merge

The file is not a backup to restore over the phone. It is another phone's copy. Each day keeps a time for its grade and one for its note, each reminder one for done, each habit one for shown or hidden, and the newer copy of each part wins. Equal times with different values are settled by the values, so the order files are read in does not matter. A habit checked off has no time in the file, so it counts as checked as of the file: the later of when it was made and the newest change its phone had stamped (`kairo.sync.changeClock.v1`), since that phone's change times run ahead of its clock after the clock is set back. Every time in the file is taken in by the change clock, so the next change made here orders after all of it.

What this rules out: reading a file can never remove a day, clear a check-off or delete a reminder, and reading the same file twice changes nothing the second time.

A day removed here stays removed when an older file is read again. Removing a day records when (schema 4, `removed_days`), stamped by the change clock, and that time is a floor for the day from then on. A copy whose grade and note are both older than it is not read. A note older than it counts as no note, even when the same copy's grade is newer and brings the day back. The record stays when the day is graded again, so the floor holds whatever order files are read in. Clear All Data removes the records with everything else, so reading a file in after it brings every day back.

A reminder keeps its place in the day's list (schema 6, `sort_index` with its own time `order_at_ms`). The file's `sortIndex` is its place, or where it sits in the file when none is written, and the newer place wins. A new reminder goes after every reminder the day has had. Two files that disagree about a reminder's words, day or made time are settled by those values, so the first file read does not win.

### The review of 2026-12-12

An adversarial review of the core found 11 bugs, each with a failing test (`tests/review_findings.rs`, 18 tests with the two added since). All are fixed:

| Bug | Fix |
|---|---|
| A note from the old phone was dropped when the day was graded here first | A new day's unwritten note has time 0, as in the React Native app |
| Two files left different data depending on their order after a local removal | The removal time is a floor and its record stays |
| One note cut through an emoji by the old app made the whole export unreadable | A lone surrogate half is read as U+FFFD; a whole pair is left alone |
| Reminders came in by made time, not the order the person left them | Schema 6 keeps the place and its time |
| Two files disagreeing about a reminder's words, day or made time: first read won | Settled by the values |
| A day could say it changed before it was made | Made time is at most the change time |
| A clock reading past the year 2200 pinned every later change to one moment | That reading is passed over |
| A photo saved under such a clock could not be found again; a path could name no file | Only names the core writes are read back |
| A new reminder could take the id of one read in | The next free moment is taken |
| A note cut at the limit could lose an accent or half a flag | Cut on whole characters (`unicode-segmentation`) |

19 planted breaks of these fixes each fail a test (measured, `cargo test -p kairo-core` per plant). `tests/held_claims.rs` holds the 11 claims the review could not break, and `tests/order_after_local_changes.rs` is the two-file order property run after local changes.

## How it looks

Maxi's calls on 2026-12-12: the layout stays; the colors and icons must feel like the first Kairo (his screenshots of it, sent that morning). A teal-to-rust palette tried in between was the wrong direction and is gone.

- **The first Kairo's colors, exactly.** The six grade colors, their lighter middles and the shared pink are read from `src/theme/colors.js` and `src/theme/moodGradeBloom.js` into `MoodStyle.swift`. Every mood is drawn as that bloom: the grade's color at the top left, lighter at 70 %, pink at the bottom right.
- **Days are circles**, three months across, short month names over tiny weekday letters. Where a circle is big enough (the month on Today, an iPad) it carries its day's number.
- **Today**: small capital labels (MOOD, NOTE, HABITS); the mood bar is one gray bar with the picked grade lit in its bloom; the note sits in a soft well; habits are the first Kairo's pills, an outline until done and then the habit's own pastel (`src/lib/constants/habitsCatalog.js`).
- **The check.** `native/scripts/check_palette.py` reads the colors from `MoodStyle.swift`, averages each bloom over a circle, and fails when two grades are under 10 apart (CIEDE2000) for typical vision or under 5 as simulated for red-blind, green-blind or blue-blind vision, when a grade is under 10 from an empty day, or when the dark letter is under 4.5 to 1 anywhere across the middle half of a bloom. Measured now: closest pairs 13.3 typical, 6.5 red-blind (A and C), 5.9 green-blind (C and D), 8.7 blue-blind; the darkest letter spot 4.73 to 1 on A+. The 5 floor is set below what the first Kairo's colors give, so it stops them getting worse; it does not claim they are easy to tell apart for color-blind eyes. Letters in the days (Differentiate Without Color) and VoiceOver are how those days are read. 9 planted palettes and 7 planted breaks of the check's own rules, each caught.
- **The app icon** is nine days as bloom circles, drawn by `native/scripts/make_icon.py` from the same file.

## Speed (2026-12-12)

What changed: Observation in place of `ObservableObject`, so a screen redraws only for what it read; values written only when they differ; a touched mood drawn before the core answers; a day read in one call (`day_view`); journal rows that hold only their entry. Deleted: the FFI's unused `count` and `photo_days`, the app-facing single-part day reads, the `phone:native` npm script, `ui-soak.sh` and its flag.

What the numbers say (measured, CI Simulator, Release, demo year, `measure-fluid.sh --against b2c7dc7`, A B A B, medians): opening 2.56 → 2.64 s, two mood picks 3.05 → 3.06 s, three tab switches 9.41 → 9.12 s, journal swipe 6.02 → 6.27 s, scroll deceleration 2.58 → 2.58 s. Every change is inside the run-to-run range, so the result is no measurable difference. The core is not the cost: its calls take 0.01 to 0.24 ms (measured on Linux). XCUITest times its own tap and wait-for-idle, about 1.5 s per tap, which buries a change of a few milliseconds. The next instrument is a signpost inside the app, from the touch to the frame that shows it, read with `XCTOSSignpostMetric`, and a run on the phone.



- The audit (`docs/engineering/AUDIT_2026-11.md`) and the sync design are the list of bugs the core must not have. Each row becomes a core test before its feature counts as done.
- The data contract: the core's `mood_entries` table has the React Native app's columns, so increment 5 reads that table as it is.
- The method: failing test first, planted breaks for every new check, evidence labels in every report.

## What does not

Android, Expo, EAS, and the JavaScript tests. They stay in the repo until the finish line, then go in one change.

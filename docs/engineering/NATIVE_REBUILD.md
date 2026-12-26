# The native rebuild

> A record from when this repo also held the React Native app. That app was removed on 2026-12-26 (`DECISIONS.md` § 30). Paths under `src/`, `scripts/` and `npm` commands named here are in its last commit, `1a1ac8e`: read one with `git show 1a1ac8e:<path>`.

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
| 5c | Privacy manifest (gate 4): `native/ios/Kairo/PrivacyInfo.xcprivacy` declares no tracking, nothing collected while the app sends nothing, and the three required reason API categories its binary calls (file timestamps, user defaults, disk space), with the reasons reviewed for the React Native app's same uses. | `native/scripts/check_privacy_manifest.py` reads the manifest out of the built app and the undefined symbols of its binary, and fails when a called category is not declared or a reason is not Apple's for it. Its rules are proven on any machine against 11 planted manifests. | Done in CI at `48e4f6f` (Native run 48961460746): the check read the manifest out of the built app and found the binary calls those three categories and no system boot time API, so that category, declared at first by analogy with the React Native app, was taken out. The check runs on the Simulator build; the iPhone Release build is not checked yet. The reason codes were checked at Apple's source on 2026-12-12, through the documentation's data file for `NSPrivacyAccessedAPIType` (`developer.apple.com/tutorials/data/documentation/bundleresources/app-privacy-configuration/nsprivacyaccessedapitypes/nsprivacyaccessedapitype.json`; the page itself draws its tables with JavaScript). C617.1 fits: SQLite and the photo store read metadata of files in the app's container. 3B52.1 fits: `import_export` reads the size of the file the person picked, and Apple's reason names size and a document picker. CA92.1 fits: the app reads only its own keys from `UserDefaults.standard`. E174.1 does not fit: the disk space call is `fstatfs` in the bundled SQLite (`rusqlite` feature `bundled`; `sqlite3.c`, `unixOpen`), which on Apple reads only the file system's type name to spot msdos and exFAT, while E174.1 is for checking free space with behavior the person can see, and no disk space reason describes this use. Six independent research runs and the reviewer reached the same verdicts. Next, in this order: build the iPhone app against the system SQLite instead of the bundled one and measure whether `fstatfs` leaves the app's binary (the check above says); if it cannot, keep E174.1 as the closest reason, say so here, and ask Apple for a new reason with their form. App Store Connect's check at upload still settles whether a declaration is accepted. Sync will add collected data types. |
| 5d | VoiceOver on the year map (gate 5): each day is a button where its cell is, read as the date, its mood or "no mood", and "today"; activating it opens the day. The month's name is a heading that says how many days have a mood. The drawing stays one pass. | One UI test: it finds today's cell by what VoiceOver would read, counts the month's other days, taps the cell where the element says it is and checks the day opens with its mood. | Done in CI at `85596d2` (Native run 48966015914), with all 8 UI tests. An older test had read the month's count from the month's name and failed once on the new shape; it now reads the heading's value. Not yet tried with VoiceOver itself on a phone. |
| 5d | A welcome, shown once to a new Kairo, and one evening question, off until turned on (decision 26). | Core: `evening.rs`, five tests and a property. App: `EveningTests.swift`, with iOS's own permission alert, queue and banner. | On `main`; not checked on a phone. |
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

- **The first Kairo's colors, exactly.** The six grade colors, their lighter middles and the shared pink are read from `src/theme/colors.js` and `src/theme/moodGradeBloom.js` into `MoodStyle.swift`. Every mood is drawn as that bloom: the grade's color at the top left, lighter at 78 %, pink at the bottom right. The first Kairo turned at 70 %; 78 keeps more of each circle at full color (Maxi, 2026-12-13: more vibrant), and is as far as the dark letter on A+ stays at 4.5 to 1 (at 80 it is 4.49, measured by `check_palette.py`).
- **Days are circles**, three months across, short month names over tiny weekday letters. Where a circle is big enough (the month on Today, an iPad) it carries its day's number.
- **Today**: small capital labels (MOOD, NOTE, HABITS); the mood bar is one gray bar with the picked grade lit in its bloom; the note sits in a soft well; habits are the first Kairo's pills, an outline until done and then the habit's own pastel (`src/lib/constants/habitsCatalog.js`).
- **The check.** `native/scripts/check_palette.py` reads the colors from `MoodStyle.swift`, averages each bloom over a circle, and fails when two grades are under 10 apart (CIEDE2000) for typical vision or under 5 as simulated for red-blind, green-blind or blue-blind vision, when a grade is under 10 from an empty day, or when the dark letter is under 4.5 to 1 anywhere across the middle half of a bloom. Measured now: closest pairs 13.3 typical, 6.5 red-blind (A and C), 5.9 green-blind (C and D), 8.7 blue-blind; the darkest letter spot 4.73 to 1 on A+. The 5 floor is set below what the first Kairo's colors give, so it stops them getting worse; it does not claim they are easy to tell apart for color-blind eyes. Letters in the days (Differentiate Without Color) and VoiceOver are how those days are read. 9 planted palettes and 7 planted breaks of the check's own rules, each caught.
- **The app icon** is nine days as bloom circles, drawn by `native/scripts/make_icon.py` from the same file.

## Goals, simple, and Liquid Glass (2026-12-13)

Goals come over in their simplest form first (Maxi did not answer decision 14 in time; the working choice is "simple first"): show up on enough days. "Add a goal" makes one of 30 days; a tap marks the day shown up for or not; a ring fills toward the length, with the streak beside it; holding a goal removes it. The core's goals engine (ported from the React Native app with its own answers as the spec) does the counting (`day_goals`, `add_goal`, `set_goal_done`, `remove_goal`, a boundary test); the other kinds wait.

Liquid Glass (iOS 26) on the layer you touch, never on what you read, as Apple's guidance asks. Where it is now is set by the 2026-12 redesign (`docs/engineering/REDESIGN_2026-12.md`): the mood drops, the average and Your year, the photo add tile and the Duo's Year and Journal switch; chips and add rows are plain. System bars, tab bars and toolbar buttons are glass by themselves. Before iOS 26 the same shapes take a quiet system fill (`glass(in:)` in `Screens/Design.swift`).

## Toward shipping (2026-12-13)

- `native/scripts/testflight.sh`: one command from a clean Mac at origin/main to TestFlight (archive numbered by commit count, privacy manifest checked inside the archive, Xcode's own upload). `--dry-run` stops before uploading. Needs an App Store Connect app record for `com.maxiguillermo.kairo.native` first.
- The journal reads 400 days at a time and the next 400 as its last row comes into view, so years of days are all reachable; a read after a change keeps the pages already shown.
- If the store cannot be opened at launch, the app says so and that the days are still on the phone, instead of showing empty screens that look like days lost.
- Settings links the privacy policy, whose new first section describes the native app: nothing sent anywhere, steps read from Health and never kept, the widgets' file in the App Group.

## Widgets (2026-12-13)

Two widgets: This month (small: the month as circles, today ringed; medium: today's grade beside the month and its average) and Today (small, and the Lock Screen's circle and line, which is also what the iPhone Duo's side can show). They draw a snapshot the app writes into the App Group `group.com.maxiguillermo.kairo.native` whenever this year's map is read again (`WidgetSnapshot`, `Timeline.feedWidgets`), and ask WidgetKit to redraw only when it changed. The widgets know no grades and read no store: the app hands them colors. At midnight they stop marking yesterday as today until the app writes again. Needs the App Group on both targets, which the paid signing team adds on the next `phone.sh`. Not yet seen on a phone; whether the Duo's side takes Lock Screen widgets is a guess.

## A year ago (2026-12-13)

The day editor shows the same day a year before when it had a mood: its grade, the start of its note, and a tap opens it. The day view carries it (`DayView.year_ago`, February 29 looking back to February 28, tests). It is the timeline looking back at itself, which is what Kairo is for.

## Steps from the Health app (2026-12-13)

Maxi's call: a Steps habit that reads the day's steps from the Health app and fills in once a goal he can change is met. Turned on under Habits → Choose, which is when iOS asks to read steps (read only, nothing written to Health). The chip shows the count against the goal, an outline until the goal is met and then the mint of a done habit, with a success tap the moment it is crossed; a tap opens the goal (1,000 to 50,000 in steps of 500, default 10,000) and Hide Steps. The count is read on the phone (`StepsReader`, HealthKit's cumulative sum for the day on the phone's calendar) when shown, when Kairo comes to the front and every two minutes while open; it is never stored, synced or sent. The core keeps only whether Steps shows and the goal (`kairo_meta`, `StepsGoal`, tests), and decides when a count meets it. Needs the HealthKit entitlement, which the paid signing team adds on the next `phone.sh`. Not yet run on a phone: the Simulator has no steps, and iOS's Health sheet cannot be driven by a UI test.

## Averages and several photos a day (2026-12-13)

Under the color key, Month shows the month's average and Year the year's: A+ counts 100 %, each grade ten less, F 50 %, the mean in whole percent with halves up, and the grade it is nearest, a tie going to the better grade (`Mood::average`, unit tests). A day keeps several photos, in the order they came even when the clock went back; the day shows them as square tiles in a row, and holding one removes it (`PhotoStore::add_photo`, `remove_one`, five planted breaks caught). A file left by a kill between placing a replacing photo and removing the old one now stays as one more photo instead of being swept, since both are the person's.

## Year, Month, Week (2026-12-12)

Maxi asked for the year's title to open a small menu of Year, Month and Week. It is the system's title menu (`toolbarTitleMenu`) on the calendar screen, on the phone's tab and in the Duo's left pane. Month shows one month with larger circles and their numbers; Week lists seven days, Sunday first, with each mood and the start of its note. The arrows move by the span showing and stop where only days still to come would show. Stepping and the week's days are the core's (`Day::step`, `Day::week`, `step_day`, `week_view`): a month on from January 31 is the last day of February. Checked by unit tests and two properties, with five planted breaks each caught, and by a UI test that switches the span, steps a week back and forward, and opens today from the week.

## Speed (2026-12-12)

What changed: Observation in place of `ObservableObject`, so a screen redraws only for what it read; values written only when they differ; a touched mood drawn before the core answers; a day read in one call (`day_view`); journal rows that hold only their entry. Deleted: the FFI's unused `count` and `photo_days`, the app-facing single-part day reads, the `phone:native` npm script, `ui-soak.sh` and its flag.

What the numbers say (measured, CI Simulator, Release, demo year, `measure-fluid.sh --against b2c7dc7`, A B A B, medians): opening 2.56 → 2.64 s, two mood picks 3.05 → 3.06 s, three tab switches 9.41 → 9.12 s, journal swipe 6.02 → 6.27 s, scroll deceleration 2.58 → 2.58 s. Every change is inside the run-to-run range, so the result is no measurable difference. The core is not the cost: its calls take 0.01 to 0.24 ms (measured on Linux). XCUITest times its own tap and wait-for-idle, about 1.5 s per tap, which buries a change of a few milliseconds. The next instrument is a signpost inside the app, from the touch to the frame that shows it, read with `XCTOSSignpostMetric`, and a run on the phone.


## Held to the React Native engine's own answers (2026-12-12)

The finish line asks for the same observable success as the React Native app, so for goals the core is now checked against that app's code, not against a reading of it (a differential test). `src/data/model/goalEngineCorpus.test.js` runs 400 seeded progress cases and 120 text cases through the app's own `normalizeGoal` and `goalMath` and keeps the answers in `native/crates/kairo-core/tests/fixtures/goal-engine-corpus.json`. `tests/goal_engine_corpus.rs` checks the core against every one. Each side fails when it drifts: the Jest test when the engine changes and the file does not, the Rust test when the core disagrees. Both failure messages say what to do. The cases cross a month end, a leap day, a year end and a daylight-saving change, and the Jest side gives the same answers in Los Angeles and Auckland (measured).

What it found on its first run (measured): progress agreed on all 400 cases. Text disagreed on 76 of 120, for two reasons. U+FEFF is a space to JavaScript's `\s` and not to Rust's `split_whitespace`; fixed (`store::as_note`, used by goal text and mood notes), with a unit test. And the app keeps a space that falls just before the cut; the core trims it, on purpose, and the Rust test names that one exception (`as_the_core_keeps_it`). The reason: the app's `normalizeNote` is not stable on its own output, so a 200-character note that ends in a space comes back as 199 characters the second time (measured in Jest). Keeping that space would break the held claim that tidying twice is the same as once.

Proof the check catches drift: a notes limit of 1,000, a streak that stops at 6, U+FEFF not counted as a space, and a changed percent in `goalMath.js` each fail it (planted, measured). Summing every value instead of the positive ones is not caught because it cannot change an answer: log values are 0 or more, so the two sums are the same.

Open, found on the way: the app only trims a reminder's words (`tasksStorage.js`), while the core also joins their spaces (`normalize_reminder_title`); reminders are not in the corpus yet.

## A habit the better days share (2026-12-13)

Under the year's average, one quiet line names the habit whose days were graded highest above the rest, as two averages: "Workout days 84% · other days 75%". It says the two went together, never that one caused the other. The core decides it (`kairo-core/src/pattern.rs`): each side needs 5 graded days, the gap needs 5 points, the widest gap wins and a tie goes to the habit listed first. Nothing shows otherwise. It reads only what is already on the phone. Tests: five unit tests, a store test for the check-offs in a range, and two FFI tests, one on the demo year (which now checks Workout off more often on its good days). Four planted breaks in the rule each fail the tests (measured). It shows only while the average shows the year.

On the same day: an empty reminders, goals or photo section on Today shows only its add row, with no heading, and the average stacks onto two lines only when large text would wrap it.

## Privacy and ownership for 1.0 (2026-12-13)

Maxi chose a local-only 1.0, with accounts and sync in 1.1 (`ACCOUNTS.md`).

- **Export My Data** writes the React Native app's own export format (`kairo-core/src/export.rs`), so either app reads the other's file and the import's guards check it on the way back. A property reads 400 random phones' exports into empty stores and gets the same days, check-offs, switches and reminders, every time included; reading it back into the source changes nothing a person sees. Six planted breaks each fail a test (measured). A UI test exports and reads the file back in through Settings. Photos stay out (decision 24).
- **Goals in the file, both ways** (2026-12-14, `kairo-core/src/goal_file.rs`). Read as the React Native app's `normalizeGoal` loads a goal; merged part by part (status, length, details, each by its own time) and day by day (the later log), a tie going to the larger value so order can't matter. A goal deleted on this phone stays deleted. Exported as that app's `GoalsRecord` version 2. The either-order property and the export round trip now generate goals with colliding times and days. Of nine planted breaks, seven fail a test and two are equivalent by construction: a tie at the same time and the same content picks either copy, and a part time after the fields' time clamps to the same value either way (reasoned). The old app's own fixture goal comes in with every field checked. Milestones and a goal's reminder are not kept.
- **Data Protection**: the app's files are "complete unless open", sealed while the phone is locked except files Kairo holds open. The widget file is written readable after first unlock so the Lock Screen widget draws. First done with the app-wide entitlement, which broke the phone build: Xcode's automatic profile carries only the "complete" class (measured on Maxi's Mac). Now set on the Documents folder at launch (`FileSeal.swift`), which new files inherit, with a one-time sweep of what was there. `native/scripts/check_entitlements.py` (CI, core job) fails on any entitlement the automatic profile is not known to carry; it fails on the entitlement that broke the build (planted, measured).
- **Lock with Face ID**: Settings switch, asked for to turn on and to turn off; Kairo seals when it goes to the background, the app switcher shows a plain cover, and one ask is made per return. A UI test turns it on, leaves and returns, checks nothing under the cover can be reached, and that a refused unlock stays sealed.

## From apps like Kairo (2026-12-15)

Cinna read the App Store pages of year-in-pixels apps (Pixels, Daylio, Tintle, Nuance, DearMood). Two things nearly all of them have strengthen the timeline itself, so they came first:

- **Share Year.** Pixels and Tintle turn the year into a picture to share; Daylio exports the Year in Pixels as a picture. Kairo's year view has a share button that sends one PNG: the twelve months in their blooms, the year and its average, and nothing else. No note, habit, reminder, goal or photo is drawn. The picture is made only when the person picks where it goes (`YearCard.swift`). A UI test opens the share sheet; the screenshot step shoots the card in light and dark.
- **Compared with the stretch before.** Pixels' reports compare any period with the one before. The average line now shows the points up or down from the year, month or week before, when both have a mood; VoiceOver says "up 4 from 2025". The core decides it (`compare.rs`): three tests, four planted breaks each caught (measured).

- **Every year before.** Daylio's On This Day shows the same date in every year before. The day editor's "A year ago" became one row per earlier year with a mood, nearest first, up to ten years back ("3 years ago"). An FFI test covers skipped years, the ten-year limit and February 29; two planted breaks caught (measured).

Considered and left for later: writing each day to Apple Health as State of Mind (HealthKit's API since iOS 18), which needs HealthKit write access and its own privacy review.

## The year, looked back on (2026-12-15)

Research first (`RESEARCH_MOOD_APPS.md`), then five changes, each with its check:

- **Your year.** A quiet "Your 2026 ›" under the average opens a few sentences, each said only when enough graded days hold it up (`kairo-core/src/insight.rs`): this time last year (the same January-to-today stretch of both years, February 29 looking back to the 28th; a finished year compared whole), the highest month (or the two sharing the top; three or more say nothing), the steadiest month (clearly apart from the next), weekends against weekdays (a gap of five points or more). Averages only, so month lengths and missing days don't tilt anything; a day with no grade is left out, never counted as low. Ten unit tests, nine planted breaks, eight caught; the ninth (the "this year ends today" filter) is equivalent while no day after today can hold a grade (reasoned). The habit line moved into the sheet, so the year view keeps only the year, the key and the average.
- **Hold and drag across the year.** After a 0.3 s hold, the day under the finger is ringed and its date and mood ride above the finger, with a selection tick on each new day. Scrolling stops while looking; letting go opens nothing. VoiceOver keeps its own way: each day is a button read as its date and mood. A UI test drags across September and checks no day opened.
- **Share Year, with a preview.** The share button opens the exact picture first: square (1080 × 1080, four months a row) or tall (1080 × 1920, three a row, for a story or a lock screen), light or dark. The picture is drawn only when Share is tapped, straight into memory.
- **On this day.** The same date in earlier years, as a row of the grades' blooms with the year under each, nearest first. Notes wait behind a tap. A demo with years behind it (`-KairoDemoYears 3`) and a UI test that taps the third year back.
- **Demo data.** The demo year is now a little better at weekends and in summer, and seeded per year, so insights and three-year history have something real to show.

## The refresh: layers, reach and motion (2026-12-16)

`Screens/Design.swift` (was `Quiet.swift`) is the design system in one file: page sizes, a spacing
scale, radii, motion, and the three layers Apple's guidance draws. Content (the year, notes,
photos) stays plain. Controls (mood bar, chips, add rows, the average) take Liquid Glass. Bars and
sheets are the system's own glass. Glass never sits on glass.

- Touch targets reach 44 points through `reach(from:limit:)`, which widens the hit area and leaves
  the drawn size and the layout alone. The first try drew things bigger; the independent review
  measured Today losing a row on the iPhone SE, and it was undone. Chip rows sit 6 points apart,
  so a chip answers across 36 points: its area meets the next row's halfway and never overlaps.
- Motion goes through `Motion.unless(lessMotion, ...)`, so Reduce Motion turns it off. The picked
  grade's bloom slides between letters; the year slides in from the arrow's side.
- The tab bar does not shrink on scroll. That would change the familiar navigation.
- Kept from earlier: the habit pattern line lives in Your Year, since the first Kairo's year view
  had no such line; Settings runs lock, appearance, your data, Clear All last, which is the first
  Kairo's order (appearance near the top, data and Clear All at the bottom).
- Press and drag: a Debug probe (`-KairoProbe YES`) records the days a drag looked at, and the UI
  test asks for the first and last day under the finger. `native/scripts/record-drag.sh` films the drag
  in light and dark for looking at the preview itself.

## What carries over

- The audit (`docs/engineering/AUDIT_2026-11.md`) and the sync design are the list of bugs the core must not have. Each row becomes a core test before its feature counts as done.
- The data contract: the core's `mood_entries` table has the React Native app's columns, so increment 5 reads that table as it is.
- The method: failing test first, planted breaks for every new check, evidence labels in every report.

## What does not

Android, Expo, EAS, and the JavaScript tests. They stay in the repo until the finish line, then go in one change.

## The tab-switch "regression" (2026-12-21)

`testSwitchingTabs` timed three tab switches 10.6 to 12.8 % slower than the baseline `b2c7dc7`.
Its clock counts XCUITest reading the screen after each tap, which grows with how many elements
a tab has. `TabTiming` (Debug and the measuring build only) times the same switches inside the
app, from the tap's choice to the chosen tab laid out, read by `testSwitchingTabsInTheApp`.

| Run | Test clock, three switches | Change against `b2c7dc7` | Inside the app, three switches |
|---|---|---|---|
| `987f8b7` | 9.950 s (8.920 to 10.407), 16 runs | +12.8 % (+1.127 s) | 0.285 s (0.244 to 0.324), 16 runs |
| `e287565` | 9.607 s (8.775 to 10.139), 16 runs | +11.3 % (+0.974 s) | 0.264 s (0.200 to 0.312), 16 runs |

The added test time is larger than all three switches take inside the app, so it is not time a
person waits for (inferred from the two columns). A switch takes about 90 ms inside the app on a
CI Simulator. Not checked on a phone. Launch in the same runs: +17.7 % in one, -0.7 % in the
next, so one run of AppLaunch on a shared runner is noise; compare two or more.

## A drag across the year redraws two months, not twelve (2026-12-22)

The finger's place was state on the whole year screen, so every frame of a press-and-drag
rebuilt all twelve months, and their closures kept SwiftUI from seeing nothing had changed.
`testPressAndDragAcrossTheYearOpensNothing` now counts the months' drawings during the drag
(`MonthDraws`, Debug's `-KairoProbe` only) and allows two per day reached, plus four.
Before: 24 drawings for a two-day drag, failing (run 50975001020, `36a8f59`). After: within
the bound, passing (run 50978717125, `f2cba3a`). The finger is now its own observed object read
only by the preview label, and each month compares what it draws (`MonthMap ==`, closures left
out) and hears the looked-at day only when the day is its own.

## Complete concurrency checking (2026-12-22)

All three targets build with `SWIFT_STRICT_CONCURRENCY: complete`, still in Swift 5 mode, so a
race the compiler can see is a warning and `build.sh`'s no-warnings check fails the build. The
first run found three in the app and the UI tests' main-actor use (runs 50982769541 and
50985481566); all fixed, and the app and UI tests build without a warning with every UI test
passing (run 50991544276, `9b29640`). The core's queue now takes only `@Sendable` work with a
`Sendable` answer. Swift 6 language mode is the next step, not taken.

## Cold launch to a usable Today (gate 3, 2026-12-23)

The first number, 1,333 ms in the build log, was a Debug build's first launch after install with
the demo year written on the main thread, timed at Today's first appearance, before its day was
read. It said nothing about gate 3. What is measured now:

- **The launch log** marks the first frame, each step before Today is usable (`opened`, `frame`,
  `read`, `day`, `steps`, `year`) and the frame after today's day was read (`usableMs`), and counts
  the reads of everything begun by then (`LaunchLog.swift`).
- **`measure-launch.sh`** opens a ten-year store (3,650 days) seven times, Release, in a Simulator,
  and with `--against` launches two builds in turns on the same store. CI compares each push with
  `native/scripts/launch-baseline`.
- **`launch_reads`** (`cargo run --release -p kairo-ffi --example launch_reads`) times the core's
  part on any machine.

What it found, all on CI's Simulator:

| Finding | Evidence |
|---|---|
| Launch read everything twice, from the first appearance and the move to active | `refreshes: 2` in all 7 launches (run 51174573319); now 1, and `build.sh` fails a launch that reads twice (`check_launch_line.py`, proven on that run's line) |
| Today's day was read twelfth, after the other tabs' reads | now first (`99387c9`) |
| The core is not the cost | open 0.3 to 0.6 ms, day 0.3, year map 0.3 to 0.5 on ten years (`launch_reads`) |
| Drawing Today is the cost | about 900 ms of main-thread time between the first frame and a usable Today. Reading all three in one trip brought the data 360 ms sooner and Today was no sooner usable (1,855 against 1,905 ms in turns, run 51252182946), so it was reverted |
| One revision's usable Today moved 430 ms between two runs | runs 51198694138 and 51215526752; only a comparison in turns within one run counts, and at seven launches each the noise is about ±200 ms |

Usable Today stands at about 1.9 to 2.2 s median in the Simulator. On Maxi's iPhone (one
launch of `bca80d8`, Release, his own store, 2026-12-20): first frame 229 ms, usable Today 549 ms,
inside gate 3's 1,000 ms. So the Simulator runs about 3.5 to 4 times slower than that phone and
is a comparison between builds, never an absolute; the profile of its drawing time is set aside.
`phone.sh` now opens Kairo five times and prints the median the gate asks for. Still open: five
launches on the oldest iPhone Kairo supports (guess: iPhone 12, unconfirmed).

## Accessibility on every native screen (gate 5, 2026-12-24)

Apple's audit (`performAccessibilityAudit`) runs on thirteen screens in light, dark and at the
largest text, and passes (run 51551412088). It started at over a hundred findings (run 51502838485).

| Real, and fixed | How it was found |
|---|---|
| The six grades stayed tiny at the largest text; six large buttons there now | screenshot |
| Second-rank text 3.4 to 1 on white; one color at 4.5 or better | `check_palette.py`, audit |
| Settings' notes and Clear All Data just under 4.5 to 1 | audit |
| The day's menu and Remove Time answered on 16 to 18 points | audit |
| Today's words showed through the Habits sheet, the year through Your Year; thin paper now | the audit's pictures |
| New Reminder and New Goal cut off large text | audit |
| Days still to come in Week at 2.7 to 1 | audit, measured from pixels |
| The key's color names were wrong in Natural and Nordic for VoiceOver | reading the code |

Excused, each with its reason in the test: the year map's days are smaller than a finger (Month,
Today's month and VoiceOver reach the same days); what the system draws in its bars; the picture
Share Year sends. The audit misreads contrast near see-through surfaces, so a contrast finding is
excused only by 4.5 to 1 measured from the element's own pixels.

Not covered by any of this, and open for gate 5: a person using VoiceOver, Voice Control and Switch
Control on an iPhone.

**What the new look costs at launch** (run 51551412088, launched in turns, seven each, CI's Simulator):
first frame 994 ms against 1,019, usable Today 2,187 ms against 1,790 at `bfc6a26` (+397 ms, more
than the ±200 ms of noise). Today now draws glass chips and this month on its first screen. A phone
runs about four times faster than that Simulator, so about 100 ms there (inferred, not measured);
`phone.sh` gives the real number, last 549 ms before the new look. Picking moods is 52 % faster than
`b2c7dc7`, and a tab switch takes 0.12 s in the app.

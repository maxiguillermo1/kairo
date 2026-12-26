# Progress and roadmap, native Kairo

Read this first in a new session, then `NATIVE_REBUILD.md` for detail. Newest entry first. Update it in the same push as the work.

## Only Maxi can do these

1. App Store Connect: make the app record, then run `testflight.sh` (`BETA.md` has the steps).
2. Choose the public name. "Kairo" is already used by at least three apps on the App Store (searched 2026-12-24).
3. Say where the privacy policy will live. Settings links to GitHub today.
4. Try VoiceOver on the phone: pick a mood, add a note, open a day from the year.
5. Decide whether the repository stays public.
6. Kairo 2: pick a direction of Kairo's own, beyond the quiet page (study: https://claude.ai/artifact/5eUmRcSF2gJP1dqHifW3aq).

## Next, in order

0. Kairo 2 (Maxi, 2026-12-24): a redesign toward one ink on a pale page, lowercase type, days as dots, the mood color the only color. Layout and core stay. Build it behind `-KairoLook two`, apart from the shipping look, once Maxi picks from the study. Not a copy of any other app's screens, name or marks.

1. Launch: profile where the 270 ms of the month's first read goes (`profile-launch.sh`, Mac, by hand), then fix that one thing. Usable Today is 12 to 24 % slower than `bfc6a26` in the Simulator over three runs; on Maxi's phone it is 185 ms at `ee6385b`. Also look at the tab test, 16 % slower than `b2c7dc7` in one run.
1b. A finger on every screen: the calendar was frozen and no test touched it. Drive scroll, swipe and fold on each.
2. The first 60 seconds: from the welcome to a first mood with nothing in the way.
3. Data safety on the native store: done for a kill, a full phone, a damaged file and a schema step (decision 29). Left: a full phone while the safety copy is made, and an iPhone backup restore on a phone.
4. Split `Timeline` in small steps, every test unchanged.
5. Payments: a proposal with numbers. Nothing is built without Maxi's yes.
6. Encrypted sync for 1.1: Maxi's choice in `NOTES_ENCRYPTION.md` comes before any code.

## Release readiness, by gate

| Gate | State | Evidence |
|---|---|---|
| 1 No data loss | Partly | Core tests, with a real kill, a full phone and a damaged file (decisions 27 and 29); sync is not in 1.0; an iPhone backup restore is not tried on a phone |
| 2 Stability | No data | Needs two weeks of TestFlight |
| 3 Speed | Passes on Maxi's phone | Median 185 ms over five launches at `ee6385b` (176 to 333), limit 1,000. Not measured on an iPhone 13 |
| 4 Privacy | Passes for 1.0 | No network calls; manifest checked in each build |
| 5 Accessibility | Partly | Apple's audit passes on 19 screens in the Simulator, four of them in Kairo 2 Look; nobody has used VoiceOver on a phone |
| 6 Release | Partly | One command written; never uploaded |
| 7 Platform | Passes | iOS 26 SDK, no compiler warnings |
| 8 Scale | Not in 1.0 | 1.0 has no server |

## Log

- **2026-12-25, 10:50 pm** Maxi asked for the 19 cancelled runs to be run again. They are the Native runs from `603ed41` (Dec 23) to `ee6385b` (Dec 25) that a later push cancelled under the old rule. Their workflow files put them in one group that cancels its own members, so they go one at a time, about 2 h to 2 h 45 min each, newest first: `gh run rerun <id> --failed`, wait for it to end, then the next. Order and run ids: `ee6385b` 51846247655, `602119f` 51723064838, `debed1f` 51719102003, `c22fc5d` 51714455393, `870a993` 51708252207, `bd97a86` 51704917546, `11a96bf` 51696201962, `bfcc1b9` 51692034720, `df3113c` 51683191723, `dd164c8` 51536486257, `7f060b8` 51525010047, `591654b` 51514089345, `b84e9c8` 51502838485, `e5932af` 51500688220, `3d92f22` 51483455233, `e993d53` 51467194050, `bcada5c` 51453537913, `ece2bb1` 51447833724, `603ed41` 51389638154. A run that is at attempt 2 or more has been done. Some will end red, truthfully: `bfcc1b9` holds the calendar tests written to fail before their fix. Counted the same evening: 86 cancelled Native runs and 34 cancelled CI runs on main in all, back to Dec 7; only these 19 are being run again.

- **2026-12-25, 9:20 pm** `783c816` and `f21f983` are 6 of 6. The evening audit needed no second tap in `f21f983` (no `AUDIT retap` line). `cf9fe9a` (core only): `ios (screens)` failed on two tests, `testASwipeTurnsTheYear` and `testASwipeTurnsTheMonthAndTheWeek`, the first two to run on the iPhone Simulator after it started: the swipe was made and the calendar did not turn. The same tests had passed on the iPad minutes before in that job, the scroll test passed right after, and no Swift had changed since `f21f983`, where they passed. Cause not known; the guess is a synthesized swipe delivered too slowly to be one. The tests now make a swipe again, up to three times, and print `TOUCH again` when they do; a frozen calendar still fails all three. This is the third test in two days to fail once on a Mac for timing (a screen read, a tap, a swipe). Each now reports itself when it happens, so the rate will show in the logs.

- **2026-12-25, 8:30 pm** The safety copy under a kill (decision 29, continued). `tests/killed_mid_copy.rs` kills a process inside a copy at least eight times: the store is whole and the last finished copy brings the days back. Its planted break (the copy written straight under its final name) failed the test in a way that showed a real hole: a damaged store beside an empty copy opened as an empty Kairo and said the days had come back. Fixed: a copy must be a Kairo store (`usable_copy` reads `user_version`), with a failing test first. A second planted break (the unfinished copy not removed first) was not caught by the kill test, since SQLite writes the copy only at its end, so a unit test now leaves a written, unnamed copy in place and makes the next one. All four earlier commits are green: `1f0ebc1`, `783c816`, `9485549` in full, `f21f983` with its audit half still running.

- **2026-12-25, late** `1f0ebc1` is 10 of 10 after its audit half ran again, and `9485549` is 9 of 9 on its first try, with the kill test passing on Linux and on both Macs. The snapshot check is proven there: `AUDIT measured` shows a count on all nineteen screens. It also shows two screens where the largest-text check measures nothing, as before but unseen until now: Share Year (0 of 17, every text is in the picture, the bar or the segments) and Reminder time (0 of 2). A correction to the entry below: a day sheet has ten texts, not hundreds. The cost was about forty reads of a screen that holds the year's hundreds of days. `783c816`: its audit half failed once on a different test, `testEveningReminder`, in the first of its three launches: after the tap on the switch no time showed in 15 s, and the same steps passed in the next launch (run 51878497661). Cause not known: the log does not say whether the tap missed or the app showed no time. The test now waits for the switch to read on, taps once more if it does not, prints `AUDIT retap` and a picture when that happens, and prints a picture if the switch is on with no time. One tap turning it on is still held by `EveningTests`. The retry workflow reran that run because its other half had found no Mac.

- **2026-12-25, night** Data safety on the native store (item 3, decision 29). The audit: a damaged file and an old schema were already tested; a kill mid-write, a full phone and a failed schema step were only promised in comments. Now tested, each with a planted break that failed its test: a real process killed at least eight times while reading in a 2,000-day file (`tests/killed_mid_write.rs`), a full phone (`max_page_count`), and a schema step that fails on its second line. One fix came out of it: a full phone now says "This iPhone is out of space, so that was not saved." where it said "storage failed: database or disk is full" (`CoreError::NoSpace`). One setting changed: `checkpoint_fullfsync` is on, inferred from SQLite's documentation and source, not proven. `783c816`: `ios (screens)` found no Mac in 15 minutes; the retry workflow reruns it when the audit half ends.

- **2026-12-25, evening** `1f0ebc1`: 9 of 10 checks passed; `ios (audit)` failed on one test of twenty. `testADayOverTheYear` ran out of time reading the screen ("Timed out while evaluating UI query", run 51860797263, a slow Mac: the audit half took 76 minutes). Cause: `everyTextIsLarge` asked each text for its frame and label, and each ask read the whole screen again, hundreds of times with the year under a day sheet. It now reads the screen once as a snapshot and walks it, fails if the read holds no text, and prints `AUDIT measured` with how many texts it measured on each screen. Not yet proven on a Mac; the next run's `AUDIT measured` lines are the proof. The retry workflow did not rerun it, correctly: the job had run steps. First `native-measure.yml` run (51860832193) passed, both jobs. Launch in the Simulator against `bfc6a26`, 7 each: first frame 1,096 to 1,280 ms (+16.8 %), usable Today 2,079 to 2,578 ms (+24.0 %), ranges up to 7.5 s on this Mac, so the size of the change is noisy and its direction is not (three runs, +12 to +24 %). Fluid against `b2c7dc7`: picking moods 11.6 to 5.6 s; opening +20.5 % with overlapping ranges; the tab test 8.8 to 10.3 s (+16.3 %), new and unexplained; tab switch in the app 0.408 s. Kairo 2 Look read from this run's screenshots: the large lowercase title on Today and Journal, "share 2026", "settings", clean in light, dark and at the largest text. Journal rows said "Friday 25" beside Today's "friday, december 25"; the row's day is now lowercase in this look (VoiceOver's label is unchanged). The run for `ee6385b` (51846247655) was cancelled by a later push under the old rule; at least 19 older commits carry a cancelled Native run, which can be rerun one at a time at about 2 h 45 min each. Not started; Maxi's call.

- **2026-12-25** First commit under the rebuilt CI, `650c034`: 8 of 8 checks ran and passed (core, the two Mac halves, quality, mutants, supabase-local, and the retry twice). GitHub had no Mac for either half at first; `native-retry.yml` ran them again by itself and both passed on the second attempt. Times on that Mac: `screens` 43 minutes, `audit` 68, so the halves' limit goes from 90 to 120 minutes.

- **2026-12-25** CI rebuilt so a commit's checks all run and all finish (Maxi: the commit list showed 4/9 and 5/9 with red marks). Measured causes: four weekly jobs lived in `ci.yml` and every push listed them as skipped (the best a commit could show was 5 of 9); a newer push cancelled the run before it, which showed red on a commit with nothing wrong; the one Mac job took 2 h 45 min, so most runs were overtaken; and GitHub at times has no Mac to give ("The job was not acquired by Runner of type hosted"). Changes: the weekly jobs moved to `weekly.yml`; no run is cancelled by a newer push; the Mac job is two halves side by side (`screens` and `audit`, about 35 and 50 minutes by the last run's test times); screenshots and the launch and fluidity measurements moved to `native-measure.yml` (weekly and on demand); `native-retry.yml` runs again a job no Mac took. Commits before this keep the marks they have.

- **2026-12-25** Maxi's iPhone at `ee6385b`, five launches (`phone.sh`): usable Today median 185 ms (176 to 333), first frame 75 ms. Gate 3's 1,000 ms passes on this phone with the safety copy in; it was 193 ms at `df3113c`. He saw no redesign: Kairo 2 Look is off by default, and switched on it is a quiet change. Next: a large title on Today and Journal in this look, and a quick compile-only CI job so a Swift error shows in minutes.

- **2026-12-25** Run 51801254885 at `ec5e82c` passed in full (55 UI tests, iPad touch tests, no warnings, no unexcused audit finding). Showing Today's three launch reads together did not clearly help: usable Today was +170 ms (+11.7 %) over `bfc6a26` against +273 ms (+13.4 %) the run before, on a faster Mac, which is inside run-to-run noise, and the day's own content appeared later. Reverted. What the phases show instead: the first read's answer waits about 440 ms behind the first screen's own drawing in both builds, and the month's read then takes about 270 ms that the core does not account for (0.5 ms there). That needs `profile-launch.sh` on a Mac. Kairo 2 Look read on Your Year, Share Year, a first day and the two-pane layout in light and dark: clean; the Share, Habits and Steps sheet titles were still capitalized, fixed.

- **2026-12-25** Final check of Kairo 2 Look. Core checks pass; every Kairo 2 screen from run 51754097250 read and clean; the classic look is unchanged with the switch off. One finding: Today's day, Steps and month were shown one at a time at launch, each read waiting behind the drawing of the last (day at 1,630 ms, Steps at 2,136, month at 2,300, where the core answers each in under 1 ms). They are now read first and shown together; the next run measures it. Screenshots added for this look's sheets, first day and the wide layout.

- **2026-12-25** Run 51754097250 at `2f41152` passed in full after GitHub dropped its first try for want of a Mac: 55 UI tests, the iPad calendar tests, no warnings, no unexcused audit finding. The lowercase fixes show on screen in Kairo 2 Look (the day's date, Settings, Choose; Colors compiled and was not photographed). Launch in the Simulator against `bfc6a26`, 7 each in turns: first frame 1,054 to 1,012 ms, usable Today 2,030 to 2,303 ms (+273 ms, +13.4 %).

- **2026-12-25** Run 51731866382 at `4aa7092` passed in full on CI's Mac: 55 UI tests on an iPhone plus the three calendar touch tests on an iPad, no compiler warnings, Apple's audit on 19 screens (four in Kairo 2 Look). The rescue test now ruins the store as real damage does; with the write-ahead log still there SQLite reads the days from the log and nothing is lost, which the core now holds too. Launch in the Simulator, in turns of 7 against `bfc6a26`: first frame 1,001 to 1,041 ms, usable Today 1,958 to 2,179 ms (+221 ms, +11.3 %). Kairo 2 Look read screen by screen from the screenshots: lowercase was missing on the day's date, Settings, Colors and Choose, fixed after this run.

- **2026-12-24, late** Kairo 2 Look is paper, sheets and lowercase names. The lobed day shapes were removed: Kairo keeps a look of its own (decision 28). The count of what a day holds stays in the core.

- **2026-12-24** Kairo 2 Look joins Day Shapes under one Settings switch: paper, sheets, lowercase names, no wash or glass in the page. Pushed blind (no Swift compiler here); CI's screenshots and audit decide.

- **2026-12-24** Day Shapes behind a Settings switch (decision 28): the core counts what a day holds and says its petals, the year and month draw them.

- **2026-12-24** Kairo 2 design study made: Today, Year in color, Year in ink, Journal. No app code changed for it yet.
- **2026-12-24** A safety copy of the store and a rescue when the store is damaged (decision 27). Core: eight tests, five planted breaks caught. The UI test that ruins the real file has not run on a Mac yet.
- **2026-12-24** The calendar fix passed CI's build step at `11a96bf`, which runs the touch tests on an iPhone and an iPad.

- **2026-12-24** The calendar was frozen under a finger: SwiftUI's press-and-drag took every touch. Found by Maxi on his Duo, reproduced on an iPhone and an iPad by `CalendarTouchTests` at `bfcc1b9`, and read with UIKit's recognizers since. Swiping sideways now turns the year, month or week.
- **2026-12-24** A welcome for a new Kairo and one evening question, off until turned on (decision 26). 46 UI tests passed at `df3113c`, one of them tapping a real banner.

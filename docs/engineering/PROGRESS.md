# Progress and roadmap

Read this first in a new session, then `CLAUDE.md`. Newest entry first. Update it in the same push as the work.

## Only Maxi can do these

1. App Store Connect: make the app record, then run `testflight.sh` (`BETA.md` has the steps).
2. Choose the public name. The bare name "Kairo" is taken on the App Store, which needs each name to be unique; "Kairo: something" is possible, and the name is crowded in wellness (searched 2026-12-25; trademark registers not checked).
3. Sign in, before any code: how a person signs in (Apple, Google, a phone number), and whether journal notes are encrypted end to end (`NOTES_ENCRYPTION.md`, three choices). Then a yes to the privacy review before the first network call, and a yes before anything is deployed to Supabase.
4. Say where the privacy policy will live. Settings links to GitHub today.
5. Try VoiceOver on the phone: pick a mood, add a note, open a day from the year.
6. Decide whether the repository stays public.
7. Run the launch profile on the Mac and send what it prints: `bash native/scripts/measure-launch.sh && bash native/scripts/profile-launch.sh`.
8. Say whether commits should stop being signed (they show "Unverified" under Maxi's name).

## Next, in order

1. Prototype Mode: built, waiting for CI's Mac and for Maxi's eyes on a phone. Then goals and reminders for the made-up person.
2. Kairo 2 Look as the default, the classic look a choice in Settings. Finish it on the journal, the week, the widgets and the shared picture. Screenshots of every screen before it is called done.
3. Sign in and sync in native (decision 30). In this order: Maxi's choices; the privacy review; the merge rules in the core with the two-phone properties ported from `1a1ac8e`; the transport in Swift; then the screens. `SYNC_DESIGN.md` and `AUDIT_2026-11.md` are the blueprint.
4. A finger on every screen: the calendar was frozen once and no test touched it. Drive scroll, swipe and fold on each.
5. Four UI tests each failed once on a Mac for timing (a screen read, a tap, a swipe, a tap on a real notification). Three print a line when it happens (`AUDIT retap`, `TOUCH again`, `AUDIT measured`); if the lines keep coming, warm the Simulator before the tests.
6. Launch: profile where the month's first read spends about 270 ms the core does not account for (item 7 above), then fix that one thing.
7. The first 60 seconds: from the welcome to a first mood with nothing in the way.
8. Split `Timeline` in small steps, every test unchanged.
9. Payments: a proposal with numbers. Nothing is built without Maxi's yes.

The release bar, gate by gate, is `SHIP_BAR.md`.

## Log

Newest first. The detail of each entry is in the commit named and in `DECISIONS.md`.

- **2026-12-26, evening** Prototype Mode (item 1; decision 30). The core simulates one made-up life from a seed (`simulate.rs`): how a day goes leans on the day before, the season, the weekday and what that stretch of life is about (a trip, a new job, an illness, a loss, a move), some days are missed, notes come on about three days in ten, and each habit runs in streaks and starts in its own year. Held over 200 seeds: every grade appears, most days are good or fine, a day follows the day before, summer is lighter than winter, no note repeats within a dozen, every habit runs a week somewhere. Two planted breaks (days that ignore yesterday, no seasons) failed it. The fixed seed's life is 5,427 days of 6,204 with 1,617 notes and 16,082 check-offs, written through the import in one transaction: 154 ms in a release build here. The notes are written for Kairo. In the app: a Settings switch, a store of its own (`prototype.db`), the person's own file not opened while it is on, and the evening question left as it was. A UI test turns it on, sees a full year, turns it off and finds its own one day. The Swift was pushed without a compiler; CI's Mac decides. Not done: goals and reminders for the made-up person, and photos.
- **2026-12-26, afternoon** `af57bc0`, the native-only repo: `docs` and `backend` both passed on the first run.

- **2026-12-26, afternoon** The repo is native Kairo only (decision 30, Maxi's three answers). The React Native app, its toolchain, 39 scripts, four workflows and about fifty docs are out; `1a1ac8e` is the last commit that holds them. Kept: `supabase/` with its two checks, the sync design, the November audit, the decisions. CI is `repo.yml` (`docs`, `backend`) on every push and `native.yml` when `native/` changes. A new docs check (`scripts/check_docs.py`, proven on planted docs) holds the docs a session reads first to files that exist. Given up until ported: the two-phone property tests, the planted sync bugs and the mutation check.

- **2026-12-26, morning** A clean start, at Maxi's word. The queue that ran old cancelled runs again is stopped and out of `native-retry.yml`, which is as it was at `650c034`. Every failed and cancelled run was deleted from GitHub: 54 failed, 85 cancelled and one stopped mid-run, 140 in all. The Actions page now holds 485 runs, none failed or cancelled. What that means for the commit list: a commit whose red run was deleted shows its remaining checks, or no mark at all; the marks are gone, the commits are not fixed, and those logs cannot be had back. Before the stop the queue had run 41 of 43 CI runs again (32 green; 10 red for their own stale doc path) and every iOS build (green); the Native queue had finished one of 83 in seven hours for want of Macs. Also removed: four July baseline docs nothing named (`c985703` had already taken their 744 KB file inventory), and this log was cut down from a night of entries.
- **2026-12-26, 6 am** `c985703`: what nothing used came out of the React Native app and scripts (seven empty modules, two finished scripts, seven dead functions, the July inventory; 23,303 lines). No behavior change: 1,016 tests, the storage stress suite, the mutation check and the iOS bundle pass. The Swift app and the Rust core had nothing dead to find. The core after it: opens ten years of days in 3.4 ms, the year map in 0.4 ms, the safety copy in 5.4 ms. A Mac half's 41 minutes are 8 building Rust, 1 building the app, 30 running UI tests. Left on purpose: the cloud backup prompt nothing mounts (the November audit's open question), the screens barrel, two packages the app does not import, `expo-asset` and `expo-status-bar` (a dependency change is its own change).
- **2026-12-26, 2 am** `600a3e3` failed `quality` on this session's own mistake: a log line named a path that is not there, and the check's exit code had been hidden by a pipe. Fixed in `4455df7`. `.git/hooks/pre-commit` in this clone now runs `npm run check:agent-docs` and refuses the commit; it has refused two since. A versioned hook (`core.hooksPath`) is the durable form and is not done.
- **2026-12-25, night** Data safety on the native store (decision 29, `9485549` and `cf9fe9a`): a real process killed mid-write and mid-copy, a full phone, a schema step that fails, each with a planted break that failed its test. Fixes that came out of it: a full phone says so in plain words (`CoreError::NoSpace`); a safety copy must be a Kairo store, since a damaged store beside an empty copy had opened as an empty Kairo; `checkpoint_fullfsync` is on (inferred, not proven).
- **2026-12-25, evening** Three UI tests failed once each on a Mac and were changed (`783c816`, `f21f983`, `e2c6acb`, `fb87abc`): the largest-text check reads the screen once and fails a screen that measures no text unless it is one of two named; the evening audit waits for the switch and reports a second tap; the calendar tests make an unanswered swipe again and report it. First `native-measure.yml` run: launch in the Simulator against `bfc6a26`, 7 each, usable Today 2,079 to 2,578 ms (+24 %, noisy; +12 to +24 % over three runs); picking moods 11.6 to 5.6 s; the tab test +16 % in one run, unexplained.
- **2026-12-25** CI rebuilt (`650c034`, `1f0ebc1`): no run cancelled by a newer push, the Mac job in two halves (`screens`, `audit`), measurements in `native-measure.yml`, `native-retry.yml` for a job no Mac took.
- **2026-12-25** Maxi's iPhone at `ee6385b`: usable Today median 185 ms of five launches (176 to 333), first frame 75 ms. Reading Today's three launch reads together did not help and was reverted. Open: the first read waits about 440 ms behind the first screen's drawing, and the month's read takes about 270 ms the core does not account for.
- **2026-12-24 and 25** Kairo 2 Look (decision 28): paper, sheets, lowercase names, a large title on Today and Journal, behind a Settings switch that is off. Read from Simulator screenshots on every screen in light, dark and at the largest text. The lobed day shapes were removed: Kairo takes no other app's shapes, type, screens, name or marks.
- **2026-12-24** A safety copy of the store and a rescue when it is damaged (decision 27). The calendar was frozen under a finger (found by Maxi on his Duo): fixed with UIKit's recognizers and held by `CalendarTouchTests` on an iPhone and an iPad. A welcome for a new Kairo and one evening question, off until turned on (decision 26).

# Progress and roadmap, native Kairo

Read this first in a new session, then `NATIVE_REBUILD.md` for detail. Newest entry first. Update it in the same push as the work.

## Only Maxi can do these

1. App Store Connect: make the app record, then run `testflight.sh` (`BETA.md` has the steps).
2. Choose the public name. The bare name "Kairo" is taken on the App Store, which needs each name to be unique; "Kairo: something" is possible, and the name is crowded in wellness (searched 2026-12-25; trademark registers not checked).
3. Say where the privacy policy will live. Settings links to GitHub today.
4. Try VoiceOver on the phone: pick a mood, add a note, open a day from the year.
5. Decide whether the repository stays public. `.env.development` is a tracked file in it; sessions may not read `.env` files, so look that it holds nothing private.
6. Kairo 2: pick a direction of Kairo's own, beyond the quiet page (study: https://claude.ai/artifact/5eUmRcSF2gJP1dqHifW3aq). Turn on Settings → Kairo 2 Look on the phone and say what you see.
7. Run the launch profile on the Mac and send what it prints: `bash native/scripts/measure-launch.sh && bash native/scripts/profile-launch.sh`.
8. Say whether commits should stop being signed (they show "Unverified" under Maxi's name).

## Next, in order

0. Kairo 2 (Maxi, 2026-12-24): a redesign toward one ink on a pale page, lowercase type, days as dots, the mood color the only color. Layout and core stay. Build it behind `-KairoLook two`, apart from the shipping look, once Maxi picks from the study. Not a copy of any other app's screens, name or marks.

1. Launch: profile where the 270 ms of the month's first read goes (`profile-launch.sh`, Mac, by hand), then fix that one thing. Usable Today is 12 to 24 % slower than `bfc6a26` in the Simulator over three runs; on Maxi's phone it is 185 ms at `ee6385b`. Also look at the tab test, 16 % slower than `b2c7dc7` in one run.
1b. A finger on every screen: the calendar was frozen and no test touched it. Drive scroll, swipe and fold on each.
1c. Four UI tests each failed once on a Mac for timing in two days (a screen read, a tap, a swipe, a tap on a real notification). Three now print a line when it happens (`AUDIT retap`, `TOUCH again`, `AUDIT measured`); if the lines keep coming, warm the Simulator before the tests rather than patch each one. The notification test has no such line yet.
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

Newest first. The detail of each entry is in the commit named and in `DECISIONS.md`.

- **2026-12-26, morning** A clean start, at Maxi's word. The queue that ran old cancelled runs again is stopped and out of `native-retry.yml`, which is as it was at `650c034`. Every failed and cancelled run was deleted from GitHub: 54 failed, 85 cancelled and one stopped mid-run, 140 in all. The Actions page now holds 485 runs, none failed or cancelled. What that means for the commit list: a commit whose red run was deleted shows its remaining checks, or no mark at all; the marks are gone, the commits are not fixed, and those logs cannot be had back. Before the stop the queue had run 41 of 43 CI runs again (32 green; 10 red for their own stale doc path) and every iOS build (green); the Native queue had finished one of 83 in seven hours for want of Macs. Also removed: four July baseline docs nothing named (`c985703` had already taken their 744 KB file inventory), and this log was cut down from a night of entries.
- **2026-12-26, 6 am** `c985703`: what nothing used came out of the React Native app and scripts (seven empty modules, two finished scripts, seven dead functions, the July inventory; 23,303 lines). No behavior change: 1,016 tests, the storage stress suite, the mutation check and the iOS bundle pass. The Swift app and the Rust core had nothing dead to find. The core after it: opens ten years of days in 3.4 ms, the year map in 0.4 ms, the safety copy in 5.4 ms. A Mac half's 41 minutes are 8 building Rust, 1 building the app, 30 running UI tests. Left on purpose: the cloud backup prompt nothing mounts (the November audit's open question), the screens barrel, two packages the app does not import, `expo-asset` and `expo-status-bar` (a dependency change is its own change).
- **2026-12-26, 2 am** `600a3e3` failed `quality` on this session's own mistake: a log line named a path that is not there, and the check's exit code had been hidden by a pipe. Fixed in `4455df7`. `.git/hooks/pre-commit` in this clone now runs `npm run check:agent-docs` and refuses the commit; it has refused two since. A versioned hook (`core.hooksPath`) is the durable form and is not done.
- **2026-12-25, night** Data safety on the native store (decision 29, `9485549` and `cf9fe9a`): a real process killed mid-write and mid-copy, a full phone, a schema step that fails, each with a planted break that failed its test. Fixes that came out of it: a full phone says so in plain words (`CoreError::NoSpace`); a safety copy must be a Kairo store, since a damaged store beside an empty copy had opened as an empty Kairo; `checkpoint_fullfsync` is on (inferred, not proven).
- **2026-12-25, evening** Three UI tests failed once each on a Mac and were changed (`783c816`, `f21f983`, `e2c6acb`, `fb87abc`): the largest-text check reads the screen once and fails a screen that measures no text unless it is one of two named; the evening audit waits for the switch and reports a second tap; the calendar tests make an unanswered swipe again and report it. First `native-measure.yml` run: launch in the Simulator against `bfc6a26`, 7 each, usable Today 2,079 to 2,578 ms (+24 %, noisy; +12 to +24 % over three runs); picking moods 11.6 to 5.6 s; the tab test +16 % in one run, unexplained.
- **2026-12-25** CI rebuilt (`650c034`, `1f0ebc1`): weekly jobs in `weekly.yml`, no run cancelled by a newer push, the Mac job in two halves (`screens`, `audit`), measurements in `native-measure.yml`, `native-retry.yml` for a job no Mac took. `ios-build.yml` still cancels an earlier run on a new push; give it `ci.yml`'s rule when it is next touched.
- **2026-12-25** Maxi's iPhone at `ee6385b`: usable Today median 185 ms of five launches (176 to 333), first frame 75 ms. Reading Today's three launch reads together did not help and was reverted. Open: the first read waits about 440 ms behind the first screen's drawing, and the month's read takes about 270 ms the core does not account for.
- **2026-12-24 and 25** Kairo 2 Look (decision 28): paper, sheets, lowercase names, a large title on Today and Journal, behind a Settings switch that is off. Read from Simulator screenshots on every screen in light, dark and at the largest text. The lobed day shapes were removed: Kairo takes no other app's shapes, type, screens, name or marks.
- **2026-12-24** A safety copy of the store and a rescue when it is damaged (decision 27). The calendar was frozen under a finger (found by Maxi on his Duo): fixed with UIKit's recognizers and held by `CalendarTouchTests` on an iPhone and an iPad. A welcome for a new Kairo and one evening question, off until turned on (decision 26).

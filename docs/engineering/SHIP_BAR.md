# Kairo 1.0 ship bar

Kairo ships 1.0 when every gate below passes on the release candidate, on a physical iPhone and in CI. Every change names the gate it moves. Each piece of work ends with a gate report marked PASS, PARTIAL or BLOCKED.

Status as of 2026-12-26. The repo is native Kairo only since that day (`DECISIONS.md` § 30); an earlier version of this file held the React Native app's bar.

| Gate | Target | Check that proves it | Today |
|---|---|---|---|
| 1. No data loss | A person's days survive a kill, a full phone, a damaged file and an update. Once sync exists: every sync rule is a property in a two-phone test, and a ten-year user restores completely on a new phone. | The core's tests, each proven by a planted break (`bash native/scripts/verify.sh`). An iPhone backup restore on a phone. | Partly. On the phone: a real kill mid-write and mid-copy, a damaged store, a failed schema step (decisions 27 and 29). A full phone: on a small disk that is really full (`native/scripts/full-disk.sh`), not on a phone. Not done: a backup restore on a phone. Sync: nothing yet, and no test here holds a sync rule. |
| 2. Stability | At least 99.9 % of sessions crash-free over two weeks of TestFlight. | Xcode Organizer crash data. | No data. Kairo has never been uploaded. |
| 3. Speed | Cold launch to a usable Today in 1 s or less (median of 5) on the oldest supported iPhone. | `phone.sh` prints it from the phone's launch log. | Passes on Maxi's phone: 185 ms median of five. Not measured on the oldest supported iPhone. The Simulator shows 12 to 24 % more than an older build, unexplained. |
| 4. Privacy | Every network call has a written privacy review. Journal notes leave the phone only by explicit opt-in. Row-level security is tested. The privacy manifest and the App Store label are accurate. | The privacy manifest check on each build. `backend` in CI: row-level security and Supabase's advisors against a local Supabase, each with planted holes. | Passes for an app that sends nothing, which is what Kairo is today. Sign in and sync will reopen it: the review, the manifest and the label change before the first call. |
| 5. Accessibility | VoiceOver, the largest text, Reduce Motion and Increase Contrast work on every screen, on a phone. | Apple's audit on every screen in CI (`AccessibilityTests.swift`). A pass by hand on a phone each release. | Partly. The audit passes on nineteen screens in the Simulator. Nobody has used VoiceOver on a phone. |
| 6. Release | One command from a green `main` to TestFlight. | `native/scripts/testflight.sh`. | Partly. The command is written and has never uploaded. It waits for an App Store Connect record and a name. |
| 7. Platform | Built with the SDK Apple requires, no compiler warnings. | The build fails on any warning. | Passes. iOS 26 SDK. |
| 8. Scale | Sync downloads only what changed, in pages. A load test at the target user count. | A load test against the backend. | Not started. The old load test left with the React Native app. |

## What each stage needs

The eight gates stay as they are. A stage needs the gates that can be shown at that stage, so no stage waits on evidence only a later stage can produce, and none is dropped.

| Stage | Needs | Not needed yet, and why |
|---|---|---|
| 1. A commit on `main` | Gate 7. The core's part of gate 1. `verify.sh` and the push checks on that commit. | |
| 2. Maxi's own iPhone | Gate 3 on his phone. By hand: gate 5's VoiceOver pass, the calendar on the Duo opened and closed, the widgets with the lock on and off and with Prototype Mode on, a safety copy brought back with made-up days, a reminder held twenty times without one being marked done. | |
| 3. First TestFlight beta: five to ten people, about two weeks | Stages 1 and 2. `check_ci_evidence.py release` says VERIFIED for the exact commit: the push checks, every UI test, the audit. Gate 4 as an app that sends nothing. Gate 6's script run on a Mac without `--upload`, whose archive is that commit and holds no Prototype Mode. An App Store Connect record and a name for the beta. `BETA.md`. | Gate 2: its two weeks of crash data are what this beta produces. Gate 8 and the sync parts of gates 1 and 4: there is no sync. |
| 4. The App Store | Stage 3. Gate 2 from the beta, reported as sessions, crashes, phones and days, not as a rate alone: a handful of clean sessions does not show 99.9 %. What testers said, answered. Gate 3 on the oldest supported iPhone. Gate 5 by hand again. The public name, the privacy policy's address and the App Store privacy label. An update from the beta build keeps every day. | Gate 8 and the sync parts of gates 1 and 4. |
| 5. Sign in and sync | Stage 4's bar again, and: the written privacy review, gate 1's two-phone properties and a ten-year restore on a new phone, gate 4's row-level security, gate 8. | |

## Speed budgets, and when to stop

Measured on a phone, on ten years of days. A budget that is met is not worked on again unless a phone measures it over.

| What | Budget | Today |
|---|---|---|
| Cold launch to a usable Today | 1 s | 185 ms median of five on Maxi's iPhone |
| Opening the store, ten years of days | 50 ms | 3.4 ms in the core (measured on Linux, not a phone) |
| Reading a year for the year map | 16 ms, one frame | 0.4 ms in the core (the same) |
| A tap on a mood showing as chosen | 100 ms | not measured on a phone |
| Switching tabs | 100 ms | not measured on a phone; 0.4 s in the Simulator's own test, which times the test as well |
| Scrolling the year | no dropped frames a person can see | not measured on a phone |

The steps only Maxi can take are at the top of `PROGRESS.md`. The first beta is in `BETA.md`.

## Open questions

- Which iPhone is the oldest Kairo supports? Guess: iPhone 13.
- Do mood grades count as Health data on the App Store label? Guess: yes, until Maxi decides.
- Do synced journal notes need end-to-end encryption? `NOTES_ENCRYPTION.md` sets out three choices. It waits for Maxi, and it comes before any sync code.
- How does a person sign in? `ACCOUNTS.md` has the plan written for 1.1; Maxi's earlier word was Apple, Google or a phone number.

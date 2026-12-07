# Kairo 1.0 ship bar

Kairo ships 1.0 when every gate below passes on the release candidate, on a physical iPhone and in CI. The targets are proposed until Maxi confirms them. Every change names the gate it moves. Each phase of work ends with a gate report marked PASS, PARTIAL or BLOCKED.

The plan is also laid out on the [Kairo 1.0 ship plan whiteboard](https://claude.ai/artifact/3P9HCWzKeieiQ1ZEfDsGdg), which holds the open questions below.

Status as of 2026-12-06, after that evening's Simulator checks of `480cf2e`.

| Gate | Target (proposed) | Check that proves it | Today |
|---|---|---|---|
| 1. No data loss | No open data-loss row in the audit. Every fixed sync bug is a property in a two-device model test. A 10-year user (3,650 entries) restores completely on a new phone. | Property tests in CI, each shown to fail when its fix is reverted (`npm run check:planted-bugs`). A restore test against a local Supabase on default settings. | Passes locally at the row 54 fix (2026-12-06), which CI runs once it is pushed. Otherwise passes in CI at `7a03742`. Still to check: an iPhone backup restored on a device (row 38), and the live Supabase project still needs the new migrations (`npx supabase db push --remote`). The two-phone property test (`src/cloud/sync/twoDevices.property.test.js`) covers moods, habit check-offs, goals, reminders and a first sign-in, with reads and writes failing at random, reads paging two rows at a time, logins revoked and signing out and back in (row 33), quick changes right after an access token expired (row 36), and the account's note switch turned on and off from either phone (rows 47 and 51 to 53). Every fixed sync bug is now a property in it, and reverting each fix makes a property fail (the planted bugs are listed with each audit row). No open audit row loses data. Fixed on 2026-12-06: row 54, an open editor's older text replaced a newer note (saves pass the text the editor opened with); rows 51 to 53, a note lost or replaced by an older one between two phones (a day's note keeps its own time, and note sync is one choice for the account, `docs/DECISIONS.md` § 20; the live project needs the migration); row 50, the other phone undid a settings change (settings sync per setting); row 49, a change made while signed out held back the other phone's for good; row 48, a first sign-in undid another phone's unsynced change; row 46, two phones changing reminders on the same day kept one phone's (reminders sync as items); Fixed on 2026-12-06: row 45, a goal changed on two phones kept the last upload and a deleted goal could come back; row 44, a cleared habit check-off came back (check-offs sync as changes with tombstones); row 43, two phones syncing at once kept different moods (a database trigger keeps the newer change; the live project needs the migration); row 37 (`a8b44c9`), reads page past the 1,000-row cap and a ten-year restore passes, also against a real local Supabase in CI; row 38, iPhone backups keep reminders, the habits list and settings (checked in the Simulator, no device restore yet); row 39, an edit saved during a pull's merge stays; row 40, deletes are explicit; row 41, a first sign-in keeps the device's data. |
| 2. Stability | At least 99.9% of sessions crash-free over two weeks of TestFlight. | Xcode Organizer crash data. | No data. Kairo has never shipped to TestFlight or the App Store (Maxi, 2026-12-06). |
| 3. Speed | Cold launch to a usable Today in 1 s or less (median of 5 runs) on the oldest supported iPhone. No blank frames in the year view or Journal. | The release harness on a physical iPhone. | Unproven. 2.26 s median of 3 runs (2.24–2.26) on the iPhone 17 Pro Simulator, Release build of `480cf2e`, harness overhead included (audit, Release measurements). November's 1.85–2.02 s came from another build and day without alternating runs, so the gap is inconclusive. The harness is in the repo (`npm run measure:launch`). No physical iPhone run. |
| 4. Privacy | Every network call has a privacy review. Journal notes leave the phone only by explicit opt-in. Row-level security is tested. The App Store privacy label and the privacy manifest are accurate. | Row-level security tests in CI against a local Supabase. Xcode's privacy report. | Partly. Notes are opt-in for the account, off by default, and turning it off removes them from the cloud while each phone keeps its own (`src/cloud/sync/notePolicy.js`, `docs/DECISIONS.md` § 20). Another phone's older settings can't turn it back on (audit row 47), and the cloud check confirms the removal touches only the caller's rows. CI checks row-level security against a local Supabase (`scripts/check-supabase-local.mjs`). Another user reads none of a user's entries, and can't add, change or delete their rows in the three tables tried. No broken policy has been planted to show these checks fail. No privacy manifest declared in `app.config.js`. |
| 5. Accessibility | The `docs/ACCESSIBILITY.md` matrix passes on a physical iPhone each release. | A recorded pass per release. | Never run on a device. |
| 6. Release | One command from a green `main` to TestFlight. Phased App Store release. A tested hotfix path. | A TestFlight build from CI. | Fails. The EAS submit profile is empty and the EAS CLI on the Mac isn't logged in. |
| 7. Platform | A supported Expo SDK, built with the SDK Apple requires for uploads. | `npm run validate:release`, then EAS Build. | Fails. Expo gives each SDK about a year of critical fixes, which ended for SDK 54 around September or October 2026 (Expo SDK 57 changelog). Xcode 26.3 meets Apple's rule, in force since April 28, 2026, that uploads use Xcode 26 and an iOS 26 SDK. |
| 8. Scale | Sync downloads only what changed, in pages. A load test at the target user count. Point-in-time recovery on the database. | Paged-download tests, a load test report, the Supabase setting. | Partly. Every synced table now downloads only what changed since the last pull, from a server watermark that can't skip a late commit, in pages (`docs/engineering/SYNC_DESIGN.md` §14, migration `20261207060000`; checked against a real Postgres in CI). No load test yet. Point-in-time recovery is a Supabase setting for Maxi. |

The audit is `docs/engineering/AUDIT_2026-11.md`. The sync design is `docs/engineering/SYNC_DESIGN.md`.

## Open questions

Working guesses stand until Maxi answers.

- Has Kairo ever shipped to TestFlight or the App Store? Answered 2026-12-06: never.
- Are the targets above right? Guess: yes, as written.
- Which iPhone is the oldest Kairo supports? Guess: iPhone 12.
- What is the production Supabase row limit? It no longer decides correctness, because reads page past any limit (row 37). Guess: 1,000, the default.

## Order of work

1. Done 2026-12-06. This file, the decision to run work through the poteto and cinna skills (`docs/DECISIONS.md` § 17), audit rows 37–39, the release harness and a feature map in the repo (`ae36c8b`), and a Simulator check of which stores iPhone backups include.
2. Data at scale (gates 1 and 8). Done: paged reads and the 10-year restore test (`a8b44c9`), a CI job with a local Supabase, reminders and settings in iPhone backups, and rows 39–41. Next: a load test (gate 8), then the platform upgrade.
3. Platform and release (gates 6 and 7). The current Expo SDK, one version per change, then EAS Build and Submit to TestFlight.
4. Real device (gates 2, 3 and 5). Speed and accessibility on a physical iPhone, then a crash-free TestFlight cohort.
5. Privacy at scale (gate 4). Row-level security tests, the privacy manifest, and whether notes sync needs end-to-end encryption before launch.

Data comes first because lost entries can't be recovered. The platform upgrade comes before device testing so nothing is measured twice.

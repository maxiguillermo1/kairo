# Kairo 1.0 ship bar

Kairo ships 1.0 when every gate below passes on the release candidate, on a physical iPhone and in CI. The targets are proposed until Maxi confirms them. Every change names the gate it moves. Each phase of work ends with a gate report marked PASS, PARTIAL or BLOCKED.

The plan is also laid out on the [Kairo 1.0 ship plan whiteboard](https://claude.ai/artifact/3P9HCWzKeieiQ1ZEfDsGdg), which holds the open questions below.

Status as of 2026-12-06 (`bd689da`).

| Gate | Target (proposed) | Check that proves it | Today |
|---|---|---|---|
| 1. No data loss | No open data-loss row in the audit. Every fixed sync bug is a property in a two-device model test. A 10-year user (3,650 entries) restores completely on a new phone. | Property tests in CI, each shown to fail when its fix is reverted. A restore test against a local Supabase on default settings. | Fails. Audit row 37: a new phone restores about 1,000 rows per table. Audit row 38: a phone restore drops reminders and settings. |
| 2. Stability | At least 99.9% of sessions crash-free over two weeks of TestFlight. | Xcode Organizer crash data. | No data. Kairo has no TestFlight build. |
| 3. Speed | Cold launch to a usable Today in 1 s or less (median of 5 runs) on the oldest supported iPhone. No blank frames in the year view or Journal. | The release harness on a physical iPhone. | Unproven. 1.85–2.02 s on the simulator with harness overhead included (audit, Release measurements). The harness isn't in the repo yet. |
| 4. Privacy | Every network call has a privacy review. Journal notes leave the phone only by explicit opt-in. Row-level security is tested. The App Store privacy label and the privacy manifest are accurate. | Row-level security tests in CI against a local Supabase. Xcode's privacy report. | Partly. Notes are opt-in (`src/cloud/sync/notePolicy.js`). No row-level security tests. No privacy manifest declared in `app.config.js`. |
| 5. Accessibility | The `docs/ACCESSIBILITY.md` matrix passes on a physical iPhone each release. | A recorded pass per release. | Never run on a device. |
| 6. Release | One command from a green `main` to TestFlight. Phased App Store release. A tested hotfix path. | A TestFlight build from CI. | Fails. The EAS submit profile is empty and the EAS CLI on the Mac isn't logged in. |
| 7. Platform | A supported Expo SDK, built with the SDK Apple requires for uploads. | `npm run validate:release`, then EAS Build. | Fails. Expo gives each SDK about a year of critical fixes, which ended for SDK 54 around September or October 2026 (Expo SDK 57 changelog). Xcode 26.3 meets Apple's rule, in force since April 28, 2026, that uploads use Xcode 26 and an iOS 26 SDK. |
| 8. Scale | Sync downloads only what changed, in pages. A load test at the target user count. Point-in-time recovery on the database. | Paged-download tests, a load test report, the Supabase setting. | Fails. Every sync downloads whole tables with no paging (`src/cloud/sync/cloudPull.js`, audit row 37). |

The audit is `docs/engineering/AUDIT_2026-11.md`. The sync design is `docs/engineering/SYNC_DESIGN.md`.

## Open questions

Working guesses stand until Maxi answers.

- Has Kairo ever shipped to TestFlight or the App Store? Guess: never, since the iOS build number is still 1.
- Are the targets above right? Guess: yes, as written.
- Which iPhone is the oldest Kairo supports? Guess: iPhone 12.
- What is the production Supabase row limit? Guess: 1,000, the default. `supabase/config.toml` doesn't raise it for local development.

## Order of work

1. Now. This file, the decision to run work through the poteto and cinna skills (`docs/DECISIONS.md` § 17), audit rows 37–39, the release harness and a feature map in the repo, and a simulator check of which stores iPhone backups include.
2. Data at scale (gates 1 and 8). Paged, incremental download in sync, the 10-year restore test, the two-device property test, and a decision on backing up reminders and settings.
3. Platform and release (gates 6 and 7). The current Expo SDK, one version per change, then EAS Build and Submit to TestFlight.
4. Real device (gates 2, 3 and 5). Speed and accessibility on a physical iPhone, then a crash-free TestFlight cohort.
5. Privacy at scale (gate 4). Row-level security tests, the privacy manifest, and whether notes sync needs end-to-end encryption before launch.

Data comes first because lost entries can't be recovered. The platform upgrade comes before device testing so nothing is measured twice.

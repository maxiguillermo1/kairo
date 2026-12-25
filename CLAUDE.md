# Kairo

Expo SDK 58, React Native 0.88, React 19.3. Plain JavaScript since v0.6.0: there is no TypeScript and no typecheck step.
Local-first. Data lives on device in SQLite and AsyncStorage. Supabase sync turns on only when `EXPO_PUBLIC_SUPABASE_*` is set.

## The product

The yearly mood color map is the product. Today, journal, habits, goals and reminders exist to give that timeline context.
Before adding anything, ask whether it strengthens the emotional timeline. Keep it calm, minimal and iOS-native. No dashboards.
The full constitution is `docs/AGENTS.md`. Read its section for the area you are about to touch.

## How work runs

Engineering follows the `poteto` skill, and questions that need sources go to the `cinna` skill (`docs/DECISIONS.md` § 17). Where a skill and this file disagree, this file wins.
The 1.0 release bar is `docs/engineering/SHIP_BAR.md`. Every change names the gate it moves.

## Commands

| Purpose | Command |
|---|---|
| Install (Node version in `.nvmrc`) | `npm ci` |
| Lint | `npm run lint` |
| All tests (pins `TZ` and `NODE_ENV`) | `npm test` |
| One test file | `npm test -- src/lib/goals/goalMath.test.js` |
| Storage stress suite | `npm run test:storage-stress` |
| The two-phone sync properties at 3,000 cases each instead of 300 (gate 1, about ten minutes; CI runs it weekly) | `npm run test:property-soak` |
| Sync reads and row-level security against a local Supabase (CI starts it with `supabase start`) | `npm run test:supabase-local` |
| Row-level security on every table and client-callable function, with planted holes it must catch (gate 4, about a minute; `DATABASE_URL` is the local `DB_URL`) | `npm run check:rls` |
| Supabase's advisors (splinter) on every migration, failing on findings not reviewed in `scripts/advisor-exceptions.json`, with planted findings they must catch (gate 4; `DATABASE_URL` is the local `DB_URL`) | `npm run check:advisors` |
| Database load from sync at 10,000 seeded accounts, with pgbench (gate 8, about five minutes; `docs/engineering/LOAD_TEST.md`) | `npm run load-test` |
| iOS bundle compiles (Metro, no Xcode needed) | `npm run export:ios-check` |
| Agent docs still match the code | `npm run check:agent-docs` |
| Every network call the app can make has a privacy review in `docs/engineering/NETWORK_CALLS.md` (gate 4) | `npm run check:network-calls` |
| Each fixed sync bug, planted back, fails a test (gate 1, about 20 minutes; CI runs it weekly). Other test runs fail while a bug is planted | `npm run check:planted-bugs` |
| Each planted bug still matches the code it breaks, once (a moment; part of validate, since a later edit to a planted line otherwise shows only in the weekly run) | `npm run check:plant-patterns` |
| How many planted sync bugs the two-phone properties catch on their own, one run each (gate 1, a measurement, about a minute a plant; CI runs it weekly in twelve shards, three runs a plant; `--shard k/n`; `--repeat N --only <title>` to compare two versions of a property) | `npm run measure:plant-properties` |
| Every flip of a comparison or operator in sync's merges, models, first sign-in and push rows fails a unit test, unless `scripts/check-merge-mutants.mjs` lists it as equivalent with its reason (gate 1, a few minutes; CI runs it on every push in its own job) | `npm run check:mutants` |
| Dependencies match the installed Expo SDK (offline) | `npm run check:deps` |
| Cold launch to Today, 3 runs, Release build in a booted Simulator (gate 3) | `npm run measure:launch` |
| Build the committed revision as Release, install it on the iPhone Xcode sees (cable or Wi-Fi) and open it, then print how long Today took to draw from the phone's launch log (gate 3; Mac only; exit 3 means no phone) | `npm run phone` |
| Turn the phone auto-updater on or off: every five minutes a new origin/main goes onto the iPhone when it is in reach (`.tmp-phone/auto-update.log`) | `npm run phone:auto -- --on` |
| Pre-commit gate (lint, agent docs, network calls, plant patterns, tests) | `npm run validate` |
| CI gate (adds storage stress, deps, iOS and Android bundles, notices) | `npm run validate:ci` |
| Release gate (adds online `expo-doctor`) | `npm run validate:release` |
| Production dependency audit, failing on anything not reviewed in `scripts/audit-exceptions.json` (iOS release gate) | `npm run audit:prod` |
| Open source notices for Settings → Acknowledgements, from both bundles' source maps; run after any dependency change (gate 6) | `npm run notices` |
| Every shipped package has its notice (CI and the release gates; needs a prior export with source maps) | `npm run check:notices` |

CI runs `validate:ci` on every push and PR. The weekly `expo-drift` job (`.github/workflows/weekly.yml`) runs `expo-doctor` against Expo's live SDK data. When that job goes red, align versions with `npx expo install --fix`, then clean-install and rerun `npm run validate:ci`.

Tests sit beside their module as `*.test.js`. UI tests use `@testing-library/react-native` with the `jest-expo` preset (`jest.config.js`, with `jest.resolver.js` for Reanimated and Worklets). A test that renders gestures wraps them in `GestureHandlerRootView`, as `RootApp` does.

## Running the app

Only on a Mac with Xcode 26.4 or later, which the SDK requires. The repo path must not contain spaces (`scripts/lib/dev-environment.mjs` refuses to start).
Kairo runs as its own development build (`expo-dev-client`), not in Expo Go. See `docs/DECISIONS.md` § 16.
- `npm run run:ios` builds Kairo Dev and installs it in the iOS Simulator. Run it the first time, and again after any native change: a new native package, `app.config.js`, or an SDK upgrade.
- `npm run phone` puts a Release Kairo on the iPhone itself, built in `../kairo-phone` from the committed revision, so it opens without the Mac and keeps its data across updates. It is Media Vault's `phone.sh` method. `npm run phone:auto -- --on` keeps the phone on the newest origin/main.
- `npm start` serves JavaScript to the installed build. Press `i` to open it in the simulator. Use `npm run start:clear` after moving the folder.
- If an iOS build fails with `cannot find 'exsqlite3_open' in scope`, a build ran while expo-sqlite's copied sources were missing and Xcode cached a broken module. Run `npm ci` (its postinstall restores the sources), delete `~/Library/Developer/Xcode/DerivedData/ModuleCache.noindex/*/ExpoSQLite-*.pcm` once, and rebuild.
A Linux or cloud session cannot build or run iOS. There, the strongest evidence is `npm run validate:ci`, plus the iOS build workflow (`.github/workflows/ios-build.yml`). When native inputs change, it compiles a Release Simulator build on GitHub's macOS runner and launches it to Today three times with the release harness. Say that, and leave the rest of the app to a Mac session; `docs/engineering/MAC_SESSION.md` lists what waits for one, in order.

## Native Kairo (`native/`)

Decision 25: Kairo is being rebuilt as a native iPhone app, Swift screens over a Rust core, beside the React Native app, which stays until the native one does what it does. Plan and status: `docs/engineering/NATIVE_REBUILD.md`. Where work stands and what comes next: `docs/engineering/PROGRESS.md`.

| Purpose | Command |
|---|---|
| Every native check in one command: Rust format, Clippy, tests with a floor on how many ran, and the palette, privacy-manifest, entitlement, launch-line, phone-script and bindings checks; on a Mac also the app and every UI test, each of which must have run. CI's core job runs this script | `bash native/scripts/verify.sh` |
| The core's tests, lint and format (any machine) | `cd native && cargo test --workspace && cargo clippy --workspace --all-targets -- -D warnings && cargo fmt --all -- --check` |
| A test run's log holds every declared test, none failed and none skipped that may not (`--self-test` judges planted logs) | `python3 native/scripts/check_test_log.py --self-test` |
| Build the core for iPhone, generate the Swift API and the Xcode project, build the app and run its UI tests in a Simulator (Mac only; CI runs it in `.github/workflows/native.yml`, in two halves side by side: `KAIRO_TESTS=screens` and `KAIRO_TESTS=audit`) | `bash native/scripts/build.sh` |
| Apple's accessibility audit on every native screen, in light, dark and at the largest text (gate 5; Mac only; part of `build.sh`, whose log prints each finding as an `AUDIT` line) | `native/ios/KairoUITests/AccessibilityTests.swift` |
| Cold launch to a usable Today, seven times, Release in a Simulator, on ten years of days: first frame, each step, and Today with its day read, from the app's launch log (gate 3; Mac only; a measurement; `--against <rev>` launches both builds in turns on one store; CI runs it against `native/scripts/launch-baseline` weekly and on demand, `.github/workflows/native-measure.yml`). The core's own part of it on any machine: `cargo run --release -p kairo-ffi --example launch_reads` | `bash native/scripts/measure-launch.sh` |
| Where a cold launch spends the main thread: Instruments' Time Profiler recorded headless with xctrace on the store `measure-launch.sh` left installed, the top functions printed inclusive and self, the trace kept in `native/build/reports/profile` (gate 3; Mac only; a measurement, run by hand) | `bash native/scripts/profile-launch.sh` |
| Update native Kairo on the iPhone and open it, in one command from any folder, as Media Vault's `scripts/ios/phone.sh` does: gets the newest `main`, builds, installs, opens, prints the launch time (Mac only; `--no-pull` builds what is there) | `bash ~/Developer/kairo/scripts/ios/phone.sh` |
| That script proven on any machine with stand-ins for Xcode, cargo and the phone, through each state the Mac can be in (CI runs it) | `bash native/scripts/phone-selftest.sh` |
| Send native Kairo to TestFlight from a clean Mac at origin/main: archive (build number = commit count), check the privacy manifest, upload with Xcode's signed-in team (gate 6; Mac only; `--dry-run` exports without uploading; Maxi runs it, since it publishes) | `bash native/scripts/testflight.sh` |
| In each of the five palettes Settings → Colors offers (the first Kairo's blooms and four solid ones, `MoodPalette`), the six moods are far enough apart for typical vision, no worse than now for red-blind, green-blind and blue-blind vision, and a letter on each can be read; what sits on the app's tint can be read in light and dark, and no screen draws in a fixed white or black (gate 5; any machine; `--self-test` runs its rules against planted palettes). After changing a color, `python3 native/scripts/make_icon.py` redraws the app icon | `python3 native/scripts/check_palette.py` |
| The privacy manifest check's own rules against planted manifests (gate 4; any machine). `build.sh` runs the check itself on the built app | `python3 native/scripts/check_privacy_manifest.py --self-test` |
| Every entitlement is one Xcode's automatic signing profile can carry, since CI's unsigned build can't tell (any machine; `--self-test` runs its rules against planted files) | `python3 native/scripts/check_entitlements.py` |

The core decides, Swift draws: no day math, grade rules or storage in Swift. The core reads no clock and no network; `kairo-ffi` passes the time in. A fix lands as a failing test first, and a new check is proven by a planted break, as everywhere else here.

## Where things live

| Concern | Location |
|---|---|
| Entry | `App.js` → `src/App.jsx` → `src/bootstrap/RootApp.jsx` |
| Navigation | `src/navigation/` (`RootNavigator.jsx`, `FloatingTabBar.jsx`) |
| Screens | `src/features/<area>/screens/` for today, calendar, journal, goals, habits, reminders, settings, account |
| Persistence API for UI | `src/storage/`, the only storage import UI may use |
| Repositories, storage, migrations | `src/data/repositories/`, `src/data/storage/`, `src/data/persistence/` |
| Pure logic | `src/lib/`, reached from UI through `src/utils/` |
| Theme tokens | `src/theme/` (`useAppTheme`) |
| Logger | `src/security/` |
| Cloud sync | `src/cloud/` |
| Import aliases | `@/`, `@features/`, `@repositories/`, `@shared/` (`jsconfig.json` and the jest `moduleNameMapper`) |

## Invariants ESLint enforces

A PostToolUse hook (`.claude/hooks/lint-edited-file.mjs`) lints every JS file you edit and reports errors back to you.

- ESLint's recommended rules run on every file, with that folder's runtime globals: React Native for `src` (no DOM), Node for scripts and configs, Jest and Node for tests. An undefined name or unreachable code fails lint (audit row 68).
- UI code never imports AsyncStorage, `src/data/*` or `src/lib/*`. Use `src/storage` and `src/utils`.
- Sync reads Supabase tables only through `src/cloud/sync/cloudRead.js`. A bare `.from(...).select(...)` returns at most 1,000 rows and drops the rest without an error.
- No `console.*` in UI code. Use `logger` from `src/security` with metadata only. Never log note text or settings blobs.
- Calendar day keys are local `YYYY-MM-DD`. Never `toISOString().slice(...)`.
- Every `Pressable` or `Touchable` has an `accessibilityRole` and a name VoiceOver can read, an `accessibilityLabel` or text inside it, unless it is hidden from VoiceOver (`kairo/pressable-has-name`, `docs/ACCESSIBILITY.md`).
- A screen writes one change, applied to what the phone holds now: `setHabitChecked` with the state it showed, flipped, `setHabitTracked`, `createGoal`, or a goal change by id. It doesn't hear about a pull, so a flip, a whole list or a whole goal from it undoes the other phone's change. UI code can't import `toggleHabitForDate`, `setTrackedHabitIds` or `upsertGoal`, or call them as a property of any object (audit rows 65 and 66).
- `src/data`, `src/cloud`, `src/lib` and `src/storage` read the clock through a named clock, never `Date.now()`: `nextChangeTime()` (`src/data/sync/changeClock.js`) for a time a merge orders by, which orders after every change the phone has stamped or pulled whatever its clock reads (audit row 86), and `wallClockMs()` (`src/lib/utils/wallClock.js`) for an id, a backup key, or a log or report time.
- No `InteractionManager`: React Native 0.87 removes it. Defer work with `afterCurrentWork` from `src/utils` (the next `setImmediate`, the timing the stub gave), or `afterNextFrame` for work that must wait for layout.

When the hook reports an error, fix the code. Do not disable the rule.

## Rules that need judgment

- Do not change flows, layouts, spacing, animation or navigation unless the task asks for it.
- A new persisted key or migration updates `src/data/DATA_CONTRACT.md` in the same change. Migrations are forward-only and back up first (`docs/DATA_SAFETY.md`).
- Changes to date math, persistence, recurrence or calendar navigation ship with tests.
- Lint can't tell which clock a time needs. A time a merge orders by, a new reminder's or goal log's created time included, comes from `nextChangeTime()`, and a new one is also taken in on pull (`src/cloud/sync/pulledChangeTimes.js`).
- Deferred loads run through `afterCurrentWork` (`src/utils`): the next `setImmediate`, which does not wait for animations or touches, as `InteractionManager` didn't on React Native 0.81. Don't rely on it to protect transitions. To run work after layout, use `afterNextFrame`. Add no synchronous work to calendar or journal scroll handlers.
- A day's photo stays on the phone (`docs/DECISIONS.md` § 24). Don't add `Documents/day-photos` to sync, export, the outbox or any network call, and don't let a sync merge or a sign-out remove a photo, without a product decision. The picker stays the system one, which needs no permission.
- A screen that hides the tab bar also calls `useShowTabBarOnScreenBlur(showTabBar)`.
- A screen that loads on focus also reloads when a sync pull lands, with `useReloadAfterPull` (row 67). Its reload compares a cache generation first, a heavy one checks focus, and an editor reloads only while the person hasn't touched it.
- The user-facing name is Reminders. The route stays `Todo`. Reminder times are in-app cues. No OS notifications without a product decision. The one there is: native Kairo's evening question, local and off until turned on (`docs/DECISIONS.md` § 26).
- No new network calls without a privacy review: its row in `docs/engineering/NETWORK_CALLS.md` says what it sends, when and why, and `npm run check:network-calls` fails until it has one. No raw journal upload without explicit opt-in (`docs/AGENTS.md`). Mood entry notes upload only while the user has turned on Account → Sync journal notes (`syncJournalNotes`, off by default, one choice for the account; turning it off removes notes from the cloud; `src/cloud/sync/notePolicy.js`, `docs/DECISIONS.md` § 20). Goal progress notes and reminder titles still sync. Don't widen what sync uploads without a product decision.

## Done means

1. `npm run validate` passes.
2. Storage work also passes `npm run test:storage-stress`.
3. Dependency, Metro or native-entry work also passes `npm run validate:ci` after a clean `npm ci`.
4. UI work states what was checked on a device, or says plainly that it was not.

If you rename a script or move a file that this file or `docs/AGENTS.md` names, update the doc in the same change. `npm run check:agent-docs` fails until you do.

## Read before touching

| Area | Read |
|---|---|
| Anything | `docs/AGENTS.md` |
| Storage and migrations | `src/data/DATA_CONTRACT.md`, `docs/DATA_ARCHITECTURE.md` |
| UI and accessibility | `docs/DESIGN_SYSTEM.md`, `docs/ACCESSIBILITY.md` |
| Calendar and scroll performance | `docs/perf-calendar.md`, `docs/PERFORMANCE.md` |
| Release | `docs/RELEASE_CHECKLIST.md`, `docs/DEPLOYMENT.md` |

## Ask first

EAS build and submit, `expo prebuild --clean`, `npm run configure:oauth` and `npm run fix:dev-path` reach outside the working tree. `.claude/settings.json` makes them prompt. Reading `.env` files is denied.
- Deploying anything to Supabase (migrations, functions, settings) changes the live backend. Ask first.
- When GitHub or any service refuses a push or a credential, stop and tell the owner. Don't retry with a different key, login or remote.

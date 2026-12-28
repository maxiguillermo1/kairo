# Kairo

A native iPhone app: Swift screens over a Rust core (`native/`). Everything a person enters lives on the phone in SQLite. Nothing leaves the phone today.
The React Native app this repo used to hold was removed on 2026-12-26 (decision 30). Its last commit is `1a1ac8e`; read old code there with `git show 1a1ac8e:<path>`.

## The product

The yearly mood color map is the product. Today, journal, habits, goals and reminders exist to give that timeline context.
Before adding anything, ask whether it strengthens the emotional timeline. Keep it calm, minimal and iOS-native. No dashboards.
The constitution is `docs/AGENTS.md`.

## How work runs

Engineering follows the `poteto` skill, and questions that need sources go to the `cinna` skill. Where a skill and this file disagree, this file wins.
Where work stands and what comes next: `docs/engineering/PROGRESS.md`. Read it first. The release bar is `docs/engineering/SHIP_BAR.md`; every change names the gate it moves. Plan and history of the native build: `docs/engineering/NATIVE_REBUILD.md`.

## Commands

| Purpose | Command |
|---|---|
| Every native check in one command: Rust format, Clippy, tests with a floor on how many ran, and the palette, privacy-manifest, entitlement, launch-line, phone-script and bindings checks; on a Mac also the app and every UI test, each of which must have run. CI's core job runs this script | `bash native/scripts/verify.sh` |
| The core's tests, lint and format (any machine) | `cd native && cargo test --workspace && cargo clippy --workspace --all-targets -- -D warnings && cargo fmt --all -- --check` |
| The store on a disk with no room left, as on a full phone: it opens, refuses what does not fit, and leaves nothing half made (gate 1; Linux, as root or with sudo; `verify.sh` runs it) | `bash native/scripts/full-disk.sh` |
| Clear All Data with each file operation made to fail, one and two at a time, then opened again and held to what the person was told (gate 1; Linux with strace; `verify.sh` runs it) | `native/crates/kairo-ffi/tests/failing_files.rs` |
| Two made-up people use Kairo for twelve years, with kills, damaged files, old exports, new phones and clears, against a model that shares no code with the store (gate 1; any machine; part of the core's tests; `KAIRO_LIVES=50` runs more, `KAIRO_LIFE=<number>` one again) | `native/crates/kairo-core/tests/a_lifetime.rs` |
| A test run's log holds every declared test, none failed at any point (a pass on a second run does not undo a failure), none unfinished and none skipped that may not; `names` judges a hand-written list of tests by exit status (`--self-test` judges planted logs and lists) | `python3 native/scripts/check_test_log.py --self-test` |
| Whether GitHub verified one exact commit, read from that commit's own check runs: `nightly` (did every UI test and the audit pass on it) and `release` (did everything a release needs) (`--self-test` judges planted check runs) | `python3 native/scripts/check_ci_evidence.py --self-test` |
| Build the core for iPhone, generate the Swift API and the Xcode project, build the app and run its UI tests in a Simulator (Mac only; `KAIRO_TESTS=smoke` is the six tests a push runs, `screens` and `audit` are the two full halves a night runs) | `bash native/scripts/build.sh` |
| Apple's accessibility audit on every native screen, in light, dark and at the largest text (gate 5; Mac only; part of `build.sh`, whose log prints each finding as an `AUDIT` line) | `native/ios/KairoUITests/AccessibilityTests.swift` |
| Cold launch to a usable Today, seven times, Release in a Simulator, on ten years of days: first frame, each step, and Today with its day read, from the app's launch log (gate 3; Mac only; a measurement; `--against <rev>` launches both builds in turns on one store; CI runs it against `native/scripts/launch-baseline` weekly and on demand, `.github/workflows/native-measure.yml`). The core's own part of it on any machine: `cargo run --release -p kairo-ffi --example launch_reads` | `bash native/scripts/measure-launch.sh` |
| Where a cold launch spends the main thread: Instruments' Time Profiler recorded headless with xctrace on the store `measure-launch.sh` left installed, the top functions printed inclusive and self, the trace kept in `native/build/reports/profile` (gate 3; Mac only; a measurement, run by hand) | `bash native/scripts/profile-launch.sh` |
| Update native Kairo on the iPhone and open it, in one command from any folder, as Media Vault's `scripts/ios/phone.sh` does: gets the newest `main`, builds, installs, opens, prints the launch time (Mac only; `--no-pull` builds what is there) | `bash ~/Developer/kairo/scripts/ios/phone.sh` |
| That script proven on any machine with stand-ins for Xcode, cargo and the phone, through each state the Mac can be in (CI runs it) | `bash native/scripts/phone-selftest.sh` |
| Archive native Kairo for TestFlight from a clean Mac at origin/main, after GitHub's checks on that exact commit are read and found passed: build number = commit count, privacy manifest checked, exported with Xcode's signed-in team. It uploads only with `--upload` (gate 6; Mac only; Maxi runs it, since it publishes) | `bash native/scripts/testflight.sh` |
| That script's command line and its refusal of a file git does not have, on any machine with stand-ins for git and Xcode: nothing is built or sent (`verify.sh` runs it) | `bash native/scripts/testflight-selftest.sh` |
| In each of the five palettes Settings → Colors offers (the first Kairo's blooms and four solid ones, `MoodPalette`), the six moods are far enough apart for typical vision, no worse than now for red-blind, green-blind and blue-blind vision, and a letter on each can be read; what sits on the app's tint can be read in light and dark, and no screen draws in a fixed white or black (gate 5; any machine; `--self-test` runs its rules against planted palettes). After changing a color, `python3 native/scripts/make_icon.py` redraws the app icon | `python3 native/scripts/check_palette.py` |
| The privacy manifest check's own rules against planted manifests (gate 4; any machine). `build.sh` runs the check itself on the built app | `python3 native/scripts/check_privacy_manifest.py --self-test` |
| Every entitlement is one Xcode's automatic signing profile can carry, since CI's unsigned build can't tell (any machine; `--self-test` runs its rules against planted files) | `python3 native/scripts/check_entitlements.py` |
| The docs a session reads first name only files that are there (any machine; `--self-test` judges planted docs; CI's `docs` job) | `python3 scripts/check_docs.py` |
| Row-level security on every table and client-callable function, with planted holes it must catch (gate 4; `DATABASE_URL` is a local Supabase's `DB_URL`; CI's `backend` job) | `node scripts/check-rls-policies.mjs` |
| Supabase's advisors (splinter) on every migration, failing on findings not reviewed in `scripts/advisor-exceptions.json` (gate 4; same `DATABASE_URL`) | `node scripts/check-supabase-advisors.mjs` |

CI, by how often: every push runs `docs` and `backend` (`repo.yml`), and when `native/` changes `core` and `ios (smoke)`, which builds the app and runs six UI tests in about twenty minutes (`native.yml`). Each night, and by hand before a release, every UI test and Apple's accessibility audit run as `full (screens)` and `full (audit)` (`native-nightly.yml`); a night is skipped only when that exact commit has already passed both. Screenshots and speed are weekly and on demand (`native-measure.yml`). `native-retry.yml` runs again a job GitHub says no runner took, and no other job.

## Rules

- Work has a stopping condition. Before a change: the problem, the evidence it exists, and what will show it is solved. When that shows, stop. "No change is needed" is a finding. A gate that passes on the phone (`SHIP_BAR.md`) is not worked on again without evidence a person is hurt by it.
- One design: Kairo has one look. An experiment lives in Debug builds until Maxi approves it, and the one it replaces is deleted in the same change.
- A test of a touch (`CalendarTouchTests`) fails when the first touch does not work, whatever a second one does. A helper that only gets a test to a screen may make a tap again; it prints a line each time, the run counts them, and the cause is written down as not known unless there is evidence of it. A failed test is never run again to get a pass.
- Commits are `type(scope): summary` or, where no one part is the subject, `type: summary`, with the why and the evidence in the body. Types: feat, fix, perf, test, refactor, ci, docs, chore, build, revert. `.githooks/commit-msg` checks it only in a clone where `git config core.hooksPath .githooks` has been run; nothing checks it on GitHub.
- A count or a result in a report names the commit and the machine it is from. A local run with unpublished work and a published CI run are two candidates, not one.
- The repo holds what stays true. Status of a run, a queue or a session goes in the reply to Maxi, not in a file.
- The core decides, Swift draws: no day math, grade rules or storage in Swift. The core reads no clock and no network; `kairo-ffi` passes the time in.
- A fix lands as a failing test first. A new check is proven by a planted break.
- Calendar days are local `YYYY-MM-DD`.
- Do not change flows, layouts, spacing, animation or navigation unless the task asks for it.
- A day's photo stays on the phone (`docs/DECISIONS.md` § 24). It is never synced, exported or sent, and the picker stays the system one, which needs no permission.
- No OS notifications beyond the one evening question, local and off until turned on (§ 26).
- No network call without a privacy review written down first: what it sends, when and why. The app makes none today, and its privacy manifest says so. Sign in and sync are being built (decision 30); journal notes leave the phone only by explicit opt-in.
- Kairo's look is its own. It takes no other app's shapes, type, screens, name or marks (§ 28).
- No Swift compiler runs in a Linux or cloud session. There the evidence is `verify.sh` plus CI's Mac jobs; say that plainly, and say what was not seen on a screen or a phone.

## Running the app

Only on a Mac with Xcode 26.4 or later. `bash ~/Developer/kairo/scripts/ios/phone.sh` gets the newest `main`, builds, installs on the iPhone, opens it and prints the launch time.

## Done means

1. `bash native/scripts/verify.sh` passes, and `python3 scripts/check_docs.py` passes.
2. A change to Swift says what CI's Mac jobs showed, or that they have not run yet.
3. UI work says what was seen on a screen or a device, or says plainly that it was not.
4. `docs/engineering/PROGRESS.md` is changed only when what is next, or what waits on Maxi, changed.

## Ask first

- `native/scripts/testflight.sh` publishes. Maxi runs it.
- Deploying anything to Supabase (migrations, functions, settings) changes the live backend.
- When GitHub or any service refuses a push or a credential, stop and tell the owner. Don't retry with a different key, login or remote.
- Reading `.env` files is denied.

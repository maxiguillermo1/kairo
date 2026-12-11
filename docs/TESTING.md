# Testing

## Commands

From the repo root (requires Node/npm; no `.env` files are used):

```bash
npm install
npm test
```

Other quality gates:

```bash
npm run validate
npm run test:storage-stress
```

Opt-in long-running soak test:

```bash
npm run test:soak
```

`test:soak` is intentionally **not** part of CI or `validate:release`. It loops until manually stopped with `Ctrl-C`, writes a live `SOAK_TEST_REPORT.md`, and uses Jest's AsyncStorage mock so it does not mutate simulator/device/user data. For a bounded smoke run, use:

```bash
SOAK_MAX_LOOPS=25 SOAK_INTERVAL_MS=10 npm run test:soak
```

For hot-path profiling that separates user-facing loads/writes from full validation scans:

```bash
SOAK_PROFILE=hot-path SOAK_MAX_LOOPS=700 SOAK_INTERVAL_MS=1 SOAK_CLEANUP=1 npm run test:soak
```

Useful environment options:

- `SOAK_MAX_LOOPS=<n>` stops after `n` loops; omit for an overnight/manual-stop run.
- `SOAK_INTERVAL_MS=<n>` controls the wait between loops; default is `250`.
- `SOAK_CHECKPOINT_EVERY=<n>` controls report/memory checkpoint frequency; default is `5`.
- `SOAK_CLEANUP=1` clears the isolated mock storage at shutdown and removes any previous report at startup.
- `SOAK_PROFILE=hot-path` skips full validation passes and keeps app hot-path timings separate from harness overhead in `SOAK_TEST_REPORT.md`.

**Release validation (matches CI):**

```bash
npm run validate:release
```

This release command includes:

- `npm run lint`
- `npm test`
- `npm run test:storage-stress`
- `npm run doctor`
- `npm run export:bundles-check`

Faster check (**iOS** bundle only):

```bash
npm run export:ios-check
```

Outputs land in **`.tmp-expo-export/`** (gitignored). For a **sequenced web roadmap** (export, hosting, PWA), see **`docs/WEB_DEPLOYMENT_CHUNKS.md`**.

### Two-phone property test (sync)

`src/cloud/sync/twoDevices.property.test.js` runs two phones on one account against an in-memory Supabase. Each phone loads its own copy of the storage and sync modules (`jest.isolateModules`), so its storage, caches and outbox are its own. fast-check generates what the person does on moods, habits, goals and reminders (changes, syncs, changes during a sync, both phones syncing at once) mixed with failed reads and writes and with what happens to a phone outside its screens: a revoked login, a sign-out and back in, and a relaunch, which kills the phone's app and opens it again with only what it kept on disk, its AsyncStorage and database (`relaunchDevice`). Its scheduler orders the cloud requests. Each run is a list of up to 10 commands, the most fast-check's default size generates. After the phones sync until quiet, every day must match its writes on both phones and in the cloud: the grade of its last save and the note of its last save that changed the note (`lastChanges`, decision 20). Each save passes the text its editor opened with, read before a sync that runs with it, so a sync can bring a newer note while the editor is open (row 54), and with note sync off no note may reach the cloud. A note-switching property turns Sync journal notes on and off from either phone and checks the same once it is on. The settings properties also check two session guarantees after every step: a phone shows its own setting change with that change's time, and the time it holds for a setting never goes back. A pull that takes an older value breaks them for a moment even when the phones agree at the end. The first sign-in property makes one change on the signing-in phone while its sign-in runs, wherever the scheduler puts it: a grade, a check-off, a reminder added or deleted, or a goal logged or deleted. The phone must show it when the sign-in ends, and it must stand after syncing (row 84). The clock property gives each change a clock up to a day off either way, which that phone keeps for its syncs (`clockOffsets`), makes every change on a phone that has synced everything before it, and checks both phones and a new one against a single phone that made the same changes in order on a right clock (row 86). Among its changes the server can expire a phone's access token, which the fake cloud then turns away until the phone refreshes it (row 87). Half its runs put every change on one day and one habit, so a change on a clock behind the change before it comes up often. Each change then comes after all the ones before it, so whichever clock runs ahead must not decide. Sixteen examples beside it put one phone an hour behind for one kind of change each. The check-off and tracked-habit properties check read your writes after every step too: the phone that made the newest change to a check-off, or to a habit's switch, shows it until it signs out, so a pull that undoes it fails even when a later sync brings it back. Three runs of each, with and without (2026-12-10): plant H1 went from 0 to 3 caught in the check-off property and I7 from 0 to 1 in the tracked one, and H2, S3, B1, B3, B7, B8, I6, I9, I10 and CK14 stayed at 0. The mood properties check the same for days, part by part: the phone that made a day's newest change shows it, as no day after a delete, and with the grade or note it chose when it also made that part's newest change. A sign-out starts a new session, counted in writes rather than time, since a write's time can run a few milliseconds past its command's. One case is excepted while it is open: a day a delete removed, brought back by a save that left the grade as its editor opened, shows that grade until the phone syncs, though the queue sends the newer one (audit row 88, found by this check at case 2,651 of a 3,000-case CI run). Two runs of the notes-syncing property against 16 mood plants it had missed caught 4 without the check and 9 with it, N4, N6, N8, E1, T2 and D2 among the gains. With the checks, the five properties pass 3,000 cases each. The reminders and goals properties check it too, part by part: a reminder's existence, done and time of day, and a goal's existence, name, status, length and each day's value. An earlier try on those two was not kept, on a count from a script that could read a previous run's result. Measured again with the fixed tool against plants they had missed, J7 went from 0 to 1 caught in three runs of the reminders property, and in two runs of the goals property K5 went from 0 to 2 and K6 and CK10 from 0 to 1, 5 catches against 2 across twelve plants. A 3,000-case run of the goals check found that the in-memory SQLite the tests use kept one `goal_progress` row whatever its day, because it keyed that table by a column it doesn't have, so after a relaunch a phone's goal held only its last logged day. The app's schema keys that table by goal and day, so no phone did this. The fake now takes each table's key from the migrations' own `CREATE TABLE` statements and refuses an insert into a table that declared none (`src/data/persistence/sqlite/habitsGoalsSqlite.test.js` fails on the old fake). The reminders and goals properties end with a third phone that signs in fresh and must hold the same, since both phones can agree while the cloud keeps an older change. The two mood properties start one day on both phones, crowd a run's changes onto that day in half the runs, keep an editor open on a day across other steps and save it later, and check when each day's grade last changed. The goals property starts one goal on both phones, lets a log complete a goal, and checks when each part of a goal last changed as well as its value, because a part with the right value and a wrong time loses to an older change later (rows 72 and 77). A failure prints the seed, the path and the shortest command list it found; `KAIRO_PROPERTY_SEED` and `KAIRO_PROPERTY_PATH` replay it (see Property soak). A settings property checks that both phones end with the last Sync journal notes choice, that a note reaches the cloud only from a phone whose switch reads on, which the fake cloud's write observer (`setWriteObserver`) sees as each upload lands, and that the cloud holds no note once the choice is off. The fake cloud refuses a bulk upsert whose rows name different columns or the same row twice, as Postgres would (PostgREST gives a column a row lacks null). It keeps a day's grade and note apart by their own times, as the database does (`supabase/migrations/20261207070000_mood_note_time.sql`); `npm run test:supabase-local` checks that rule against real Postgres. The mood and goal properties include two quick changes right after a phone's access token expired, with the scheduler deciding when each session read finishes (row 36). The fake cloud models transactions: a write takes its id when its request starts and lands when it ends, and `rpc('sync_watermark')` returns the oldest one still in progress, so the incremental download (gate 8) runs under every interleaving; `rowsServed` counts what each table sent. Each property also mixes in account events: a revoked login, after which the phone keeps its data and outbox and its person signs in again a few actions later, and signing out and back in once every change is uploaded. Step-by-step tests next to the properties cover races a random run rarely reaches: `holdQueueing(phone)` holds a phone's outbox writes, so a pull runs while a change is made but not yet queued, and `device.signOut()` does what the app does at sign-out, wipe included. Ship bar gate 1 asks that every fixed sync bug is a property here (`docs/engineering/SHIP_BAR.md`). `npm run check:planted-bugs` (`scripts/check-planted-sync-bugs.mjs`) puts each fixed sync bug back, one at a time, runs the tests that must catch it, and restores the file. A plant counts only when a deterministic test catches it, because a property can miss on another seed. So it shows each fix has a test, not that a property covers it; `npm run measure:plant-properties` counts what the properties catch alone (101 of 171 in CI on 2026-12-10, run 48625419692; a single run moves by a few plants either way). It exits 1 if any goes uncaught. While a bug is planted, any other test run fails at once, and Ctrl-C stops only after the file is back. `npm run check:plant-patterns`, part of `npm run validate`, checks in a moment that every plant still matches its file once: on 2026-12-10 a full CI run (48625419692) found three plants whose lines a later change had moved, which nothing had noticed before it.

### Property soak (gate 1)

Each two-phone property runs 300 cases in `npm test`. `npm run test:property-soak` runs them at 3,000 (`KAIRO_PROPERTY_RUNS`), with timeouts to match, and CI runs it weekly and on demand (`property-soak` in `.github/workflows/ci.yml`). A run of 300 rarely draws some interleavings. Rows 48 and 49 were found at run 132 of 3,000. On 2026-12-10, before the mood properties started with a shared day, the notes property passed a run of 300 with plant D11 put back and failed at case 1,551 of 3,000.

A failing property prints `{ seed, path }`. To replay that one case, choose the property with `-t` and set both. This is a D11 case on the generators as of the held-open editor:

```
KAIRO_PROPERTY_SEED=-2085234493 KAIRO_PROPERTY_PATH="215:1:0:2:2:2:3:3" npm test -- src/cloud/sync/twoDevices.property.test.js -t "with notes syncing"
```

It fails at once with D11 in and passes with it out. A replay holds only while the property's generators stay the same: after a change to them, fast-check reports that it can't replay the path, and the example needs a new case.

### Which planted bugs the properties catch alone (gate 1)

`npm run check:planted-bugs` counts a plant only when a deterministic test catches it. `npm run measure:plant-properties` measures the properties on their own. It puts back each plant in the storage, model and sync layers, runs every two-phone property once at its usual size, and names the property that caught it. One run can miss what the next catches, so it reports and doesn't fail. CI runs it weekly in twelve shards, three runs a plant (`plant-properties`), with each shard's count in the run summary, and a shard fails when a plant can't be measured. One run a plant moved by a few plants either way between runs, more than most changes to the properties do: at `8b45b7d` six plants were newly caught and seven newly missed, for 110 of 171 against 111 the run before. A single run is noisy, so to judge a change to a property's commands or checks, run the plants it targets several times before and after: `node scripts/check-planted-sync-bugs.mjs --properties --repeat 5 --only "row 86: with clocks" CK11 CK13` reports how many of the five runs caught each. Use it rather than a script of your own: it writes each run's results to a file of its own and treats a missing one as an error, where a script written for the experiments of 2026-12-10 could read a previous run's results.

### Mutation check of the merge modules (gate 1)

`npm run check:mutants` (`scripts/check-merge-mutants.mjs`) checks that sync's rules are pinned by unit tests: pull's merges, the mood and goal models they read, a first sign-in's merge and push's rows. In a copy of the working tree in the temp folder, it flips each comparison, logical operator, `Math.min` or `Math.max`, boolean and negation in those modules, one at a time, and runs the module's unit tests. A flip no test notices is a rule nothing checks, unless the script lists it as equivalent with the reason no input can show it. It exits 1 on an unexplained survivor or a listed one that no longer exists. CI runs it on every push and PR, in its own job beside `quality`.

Its first run, on 2026-12-10, found 20 flips no test noticed, all about ties and part times. No test checked that a cloud tombstone loses a tie of the day, or that a queued delete wins one. None checked that a pull takes a newer part time when the part's value stays the same, or that the later of two queued changes made at the same time wins. Nor did one check that a queued delete brings back the parts it removed, or that an op counts as superseded only when the cloud is strictly newer. Each now has a unit test. The check then took in the mood and goal models, whose part times the merges compare and whose checks run on every load and pull. No test would have noticed if goal normalization dropped every milestone or a logged day's note, gave a reminder a new id or flipped its switch on every load, or dropped Sunday from its weekdays. `src/data/model/goal.test.js` now pins every field and each edge. A first sign-in's ties between the device and the account, and the habits it adds to the tracked list, had no test either; they do now. Across thirteen modules, 291 of 307 flips fail a test, and the other 16 are listed as equivalent. The change clock and the times a pull takes in joined on 2026-12-10 (row 86); their first run left five flips no test noticed. Three changed nothing (two ties and a redundant check), so the code no longer has them; two were real gaps, a fresh launch that saved before its kept time loaded and a tracked habits row whose times are null, and each now has a test.

### The login on a phone whose clock is set wrong (gate 1)

`src/cloud/supabase/clockBehindLogin.test.js` drives the real supabase-js client, as the app ships it, against a fake Supabase that keeps the real time and turns away a token past its expiry as PostgREST does (PGRST303). With the phone's clock an hour behind, reads an hour and a minute after sign-in are turned away and the client asks for no new token, because it judges expiry by the phone's clock; `refreshSession` gets past it; with a right clock the client renews by itself. It pins the library behaviour that audit row 87's fix rests on, so an upgrade of supabase-js that changes it fails here. The fix's own tests are in `src/cloud/sync/syncEngine.test.js` and `src/cloud/auth/authService.test.js`.

### Row-level security (gate 4)

`npm run check:rls` (`scripts/check-rls-policies.mjs`) runs against a local database with Kairo's migrations. CI runs it in the local Supabase job with `DATABASE_URL="$DB_URL"`, and the script refuses any host but this machine because it changes policies. As another signed-in user (the `authenticated` role with that user's JWT claims) and as a signed-out client (`anon`), it tries to read, add, change, take, hand over and delete a user's rows in every table, and calls each function a client may call. Every probe must also work on the user's own rows, so a table that refuses everything can't pass. It fails when a table, view or client-callable function in `public` has no probe, and when any function there can be called signed out: Supabase grants every new function in `public` to `anon`, and row-level security doesn't apply to functions. Then it plants holes one at a time, and each must be caught: row-level security turned off, policies that open one command of a table to another user or to signed-out clients, the two functions that run as their owner without their user filter, the watermark returning rows, a function granted to `anon`, and a table and a function nobody probes. Every probe runs in a transaction that is rolled back, and each plant is undone before the next.

### Continuous integration

On **GitHub**, pushes and pull requests to **`main`** run **`npm run validate:ci`** and the local Supabase job (see `.github/workflows/ci.yml`). CI sets **`TZ=America/Los_Angeles`** for Jest and uses a **20-minute** job timeout to cover Metro export.

## Configuration

- **Preset**: `jest-expo` (see `package.json` → `jest`).
- **Hook tests**: **`@testing-library/react-native`** + **`react-test-renderer`** (dev) for `renderHook` / `act` / `waitFor` on hooks such as **`useDayTodos`**.
- **TZ**: npm script sets `TZ=America/Los_Angeles` so date-heavy tests behave consistently on CI and local machines.
- **Watchman**: `watchman: false` in Jest config to avoid Watchman permission issues on macOS.

## Layout

- Co-located `*.test.ts` files live next to the modules under test (storage, utils, fault injection, demo seed, etc.).
- **`jest.setup.js`**: shared setup (`<rootDir>/jest.setup.js`).

## Scope

Tests focus on:

- Local date helpers and ISO key validation (`src/lib/utils/date.test.js`).
- Calendar day-key helpers (`src/lib/utils/dateKeys.test.js`).
- Month model + mood mapping (`src/lib/calendar/monthModel.test.js`).
- Entry record validation (`src/data/model/entry.test.js`).
- Calendar snapshot loader (`src/data/storage/calendarSnapshot.test.js`).
- **`src/hooks/useDayTodos.test.jsx`**: `renderHook` (**`@testing-library/react-native`**) + AsyncStorage reset + **`resetDayTodosStorageSessionStateForTests`** — parallel adds, focus gating, serialized mutations.
- **`src/lib/todos/taskModel.test.js`**: `nextRecurrenceDate` month-end, daily, weekdays, weekly + `weekdays[]`, biweekly interval.
- Goals/tasks foundation storage (`src/data/storage/goalsStorage.test.js`, `src/data/storage/tasksStorage.test.js`) covers defensive copies, progress/streaks, lightweight summaries, day Reminder shards, bounded recurrence generation, restart duplicate prevention, and legacy day-todo migration.
- Storage parsing, corruption quarantine, write ordering, storage fault injection (`src/data/storage/*.test.ts`).
- Storage stress: defensive cache copies, warmed derived caches, future-schema write blocking, dense day-todo preservation (`npm run test:storage-stress`).
- Long-running soak harness (`npm run test:soak`) repeatedly simulates Today, Goals, Reminders/To-Do, Journal, Calendar, Settings, storage reloads, recurrence generation, and data validation while tracking memory, app hot-path timings, validation harness timings, slow calls, and failures in `SOAK_TEST_REPORT.md`.
- Utilities such as frame coalescing / debounce helpers where present.

React screens are exercised manually and via lint/tsc rather than snapshot-heavy component tests today. Hooks with storage side effects use **`renderHook`** in a small number of focused tests (see **`useDayTodos`**).

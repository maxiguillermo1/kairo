## Kairo — Owner Decisions (5-year mindset)

> A record from when this repo also held the React Native app. That app was removed on 2026-12-26 (`DECISIONS.md` § 30). Paths under `src/`, `scripts/` and `npm` commands named here are in its last commit, `1a1ac8e`: read one with `git show 1a1ac8e:<path>`.

This doc captures *implicit decisions* that are easy to accidentally break as the codebase grows.
If you change one of these, update this doc and the relevant module comments.

### 1) Date keys are **local** `YYYY-MM-DD` (not UTC)

- **Decision**: The canonical day identifier is a local date key string `YYYY-MM-DD`.
- **Where enforced**:
  - `src/lib/utils/date.js` (`toLocalDayKey`, `formatDateToISO`, `parseISODate` — rejects malformed keys and impossible calendar dates)
  - `src/lib/utils/dateKeys.js` (strict `YYYY-MM-DD` string helpers for calendar mapping)
  - `src/data/model/entry.js` (`isValidISODateKey`)
- **Why**: Product semantics are “how was *my day*”, which is naturally local time.
- **Failure mode**: using `toISOString().slice(0,10)` (UTC) can shift days near midnight and break streaks/history.
- **Do not change casually**: switching to UTC keys is a migration-level decision.

### 2) Month indexing is **0-based** in UI components

- **Decision**: Calendar UI components use `monthIndex0` (`0..11`) because JS `Date` does.
- **Where**:
  - `src/components/calendar/MonthGrid.jsx`
  - `src/features/calendar/screens/CalendarView.jsx`, `src/features/calendar/screens/CalendarScreen.jsx`
- **Failure mode**: off-by-one month bugs when mixing with `YYYY-MM` strings (which are 1-based).

### 3) “Today” is a **single source of truth** that updates across midnight (no polling)

- **Decision**: Calendar screens own `todayKey` via `useTodayKey()` (one timer to next local midnight + AppState “active” resync).
- **Where**:
  - `src/hooks/useTodayKey.js`
  - `src/features/calendar/screens/CalendarScreen.jsx`, `src/features/calendar/screens/CalendarView.jsx` (pass `todayKey` to `MonthGrid`)
- **Why**: fixes “app open across midnight” staleness **without polling** and without putting `new Date()` calls in hot loops.
- **Failure mode**: stale “today” highlight/title until remount if this hook is bypassed.
- **Enforcement**: keep `todayKey` a primitive string; avoid propagating new objects/arrays that could cause rerenders during scroll.

### 4) Storage is treated as untrusted input (quarantine on corruption)

- **Decision**: AsyncStorage values are runtime-validated; corrupt values are quarantined to a backup key and the primary key is reset to a safe default.
- **Where**:
  - `src/data/storage/*` (current implementation)
  - `src/storage` (facade used by UI)
  - contract: `src/data/DATA_CONTRACT.md`
- **Why**: local storage can be partially written, manually edited in dev, or corrupted; the app must never crash.
- **Failure mode**: removing validation/quarantine can turn one bad write into a crash loop.

### 5) Session caches are allowed (performance), but must be invalidated on writes

- **Decision**: data layer uses in-memory caches and derived caches (group-by-month, sorted lists).
- **Where**: `src/data/storage/moodStorage.js`
- **Invariant**: *all writes must be immutable-on-write and must invalidate/update derived caches*.
- **Failure mode**: stale derived caches causing UI to show outdated data until restart.

### 6) Screens should not import AsyncStorage or deep storage modules

- **Decision**: Screens/components/hooks import persistence APIs from `src/storage` (facade), never AsyncStorage or deep data modules directly.
- **Where enforced**: `eslint.config.cjs` (`no-restricted-imports`)
- **Why**: prevents bypassing caches/validation and keeps persistence changes localized.

### 6.1) UTC date-key derivation is blocked

- **Decision**: The codebase bans deriving date keys from UTC (`toISOString().slice(...)`).
- **Where enforced**: `eslint.config.cjs` (`no-restricted-syntax`)
- **Why**: prevents subtle day-shift bugs near midnight/DST.

### 7) UI must never log sensitive payloads

- **Decision**: UI code must not call `console.*`; use `logger` which redacts and is production-safe.
- **Where**:
  - `src/security/*` facade (impl: `src/lib/security/logger.js`)
  - console patch: `src/lib/logging/patchConsole.js`
  - enforced in UI: `eslint.config.cjs` (`no-console`)
- **Failure mode**: leaking notes/entries into device logs or crash reports.

### 8) Performance guardrails: lists/grids are hot paths

- **Decision**: Calendar grids and year/month lists avoid per-cell/per-item allocations where possible.
- **Where**:
  - `src/components/calendar/MonthGrid.jsx`
  - `src/features/calendar/screens/CalendarView.jsx`, `src/features/calendar/screens/CalendarScreen.jsx`
- **If you change**: re-check scroll smoothness and navigation transitions; prefer memoized callbacks and stable styles.

### 9) Dev-only fail-fast at module boundaries

- **Decision**: In development, invalid inputs to data-layer boundaries should throw early (faster debugging).
- **Where**:
  - `src/data/storage/moodStorage.js` (`getEntry`, `upsertEntry`, `createEntry`, range helpers)
  - `src/data/storage/settingsStorage.js` (settings invariants)
- **Production behavior**: remains resilient (logs metadata and uses safe fallbacks instead of crashing).

### 10) Writes are serialized (no lost updates)

- **Decision**: Overlapping writes must not race. Storage uses a simple promise “tail” lock per key to serialize mutations.
- **Where**:
  - `src/data/storage/moodStorage.js`
  - `src/data/storage/settingsStorage.js`
- **Failure mode**: two saves overlap → last writer wins → silent data loss.

### 11) Deterministic fault injection exists (dev/test only)

- **Decision**: Storage has a deterministic chaos injector (seeded) to reproduce AsyncStorage failures/delays.
- **Where**:
  - injection point: `src/data/storage/asyncStorage.js`
  - fault injection config: `src/data/storage/storageFaultInjection.js`
  - dev runner: `src/dev/debugScenarios.js` (installed in dev by `src/bootstrap/RootApp.jsx`)
- **Why**: reliability issues must be reproducible, not “it happened once”.

### 12) Runtime appearance follows persisted settings (`system` \| `light` \| `dark`)

- **Decision**: Users can pin **Light**, **Dark**, or follow **System** (`AppearancePreference` → `appearance` field in persisted settings).
- **Where resolved**: `src/theme/AppThemeContext.jsx` (`useAppTheme()`), UI `SettingsScreen` Appearance segmented capsule (persists via `setAppearancePreference`).
- **`app.config.js` note**: Expo `userInterfaceStyle` is **`automatic`** so native chrome follows the OS scheme. **Launch splash**: light `#F2F2F7`, dark `#000000` via **`expo-splash-screen`** (`app.config.js` + `plugins`). **`AppThemeProvider`** + persisted **`appearance`** still override in-app UI when the user locks Light or Dark (splash vs first React frame can differ briefly).
- **Failure mode**: reading settings after first paint defaults briefly to **`system`** until AsyncStorage hydrate completes (potential one-frame/theme tick on cold boot if we don’t gate UI — known trade-off).

### 13) Native-first ship; web is optional

- **Decision**: CI and release discipline target **iOS + Android** bundles first. **Web** is supported via Expo but not the primary product until explicitly invested in (see **`docs/WEB_DEPLOYMENT_CHUNKS.md`**).
- **Where**: `npm run export:bundles-check` (`expo export -p ios -p android`) validates native JS output; There is no web script. `react-native-web` isn't installed, so `expo start --web` couldn't run (audit row 26). Web work starts with `docs/WEB_DEPLOYMENT_CHUNKS.md`. The platforms are named because Expo CLI 54.0.28 started failing `-p all` when `react-native-web` is not installed.

### 14) Day-scoped **Reminders** (`kairo.dayTodos`) — in-app times, not push by default

- **Decision**: Per local **`YYYY-MM-DD`**, users get a **Reminders** list (user-facing name). Optional **`reminderMinutes`** (`0..1439`, local wall clock) drives **UI** ordering/teasers/overdue styling on **that day** only. **No OS notification** is scheduled unless a future feature adds **`expo-notifications`** (or similar) with explicit permission UX.
- **Where**: `src/data/storage/dayTodosStorage.js`, `src/types/todo.types.js`, `src/lib/todos/reminderTime.js`, `src/features/reminders/screens/TodoScreen.jsx`, `DayExtensionsHostContext` for modal → stack navigation.
- **Route naming**: Stack route stays **`Todo`** for stability; UI strings say **Reminders**.
- **Failure mode**: Marketing or copy that promises alarms without implementing scheduling — keep docs and in-app hints honest.

### 15) CI gates only on what the commit controls; upstream drift is checked on a schedule

- **Decision**: Every push and PR runs **`npm run validate:ci`**: lint, agent-doc check, tests, storage stress, an offline dependency check against the installed SDK (**`npm run check:deps`**), and iOS + Android bundles. **`expo-doctor`** compares against Expo's live version data, so it runs in the weekly **`expo-drift`** CI job and in the release gates (`validate:release`, `validate:ios-release`), not on every push.
- **Why**: On 2026-11-28 CI went red on a docs-and-tooling commit only because Expo had published SDK 54 patch releases since July. A gate that fails without a code change teaches everyone to ignore red builds.
- **Where**: `.github/workflows/ci.yml`, `package.json` scripts, Node version in `.nvmrc`.
- **Dependency note**: `expo-font` and `expo-sqlite` load `expo-asset` at runtime without declaring it. An incremental install once nested `expo-asset` under `node_modules/expo`, and both failed to resolve. `expo-asset` is now a direct dependency so its placement can't break them.
- **Failure mode**: putting a network-dependent check back in the push gate, or ignoring a red `expo-drift` run. To fix drift, run `npx expo install --fix`, clean-install with `npm ci`, and rerun `npm run validate:ci`.

### 16) Development builds replace Expo Go

- **Decision**: Kairo runs as its own development build (`expo-dev-client`). `npm run run:ios` builds **Kairo Dev** (`APP_VARIANT=development`) for the iOS Simulator; `npm start` serves JavaScript to it. EAS's `development` profile builds the same client in the cloud.
- **Why**: The App Store's Expo Go supports only the newest SDK, so it stops loading Kairo whenever the store version moves past Kairo's SDK. Expo Go also runs Kairo inside Expo's app identity, so Sign in with Apple and the `kairo://` scheme can't be tested there. A development build is Kairo's own binary, with the same fast reload.
- **Verified in the generated iOS project** (`expo prebuild`, 2026-11-28): bundle ID `com.maxiguillermo.kairo`, display name `Kairo Dev`, URL schemes `kairo`, `com.maxiguillermo.kairo` and `exp+kairo`, the Sign in with Apple entitlement, and the dev launcher and dev menu modules autolinked.
- **Open**: the development variant shares the production bundle ID, so it replaces an installed App Store build on the same device. A separate ID needs its own App ID with Sign in with Apple and a Supabase client ID entry.
- **Failure mode**: adding a native package or changing `app.config.js` without rebuilding with `npm run run:ios`. The installed client then runs JavaScript against stale native code.

### 17) The poteto and cinna skills run Kairo work

- **Decision**: engineering work follows the `poteto` skill. Questions that need sources go to the `cinna` skill, and nothing below its SOURCE-VERIFIED level is stated as fact. Kairo's decisions stay in this file, not in `~/local-ai/DECISIONS.md`. Where a skill and `CLAUDE.md` disagree, `CLAUDE.md` wins, and Maxi's direct instructions win over both.
- **Why**: the updated skills add what Kairo's harness lacked. They name problems with the field's term, check a proposed charter against the running system before adopting it, hand Mac-only steps over as one Terminal block with preflight checks and a return list, and rate research claims on a maturity ladder.
- **Checked against the repo** (2026-12-06, `bd689da`):
  - Already in place: telling the cloud VM apart from the Mac (`.nvmrc`, the case-exact docs check, the Linux limits in `CLAUDE.md`).
  - Contradicted by evidence then, closed since: poteto's reproducible launch, drive and capture harness with a feature map. Both are in the repo as of `ae36c8b` (`npm run measure:launch`, `docs/engineering/FEATURE_MAP.md`).
  - New and adopted: expert terms in goals and audit rows, the charter check, the Mac handoff format, cinna's maturity ladder.
  - Not needed yet: a cinna state doc. It starts with the first research question that spans sessions.
- **Verify**: a session's report gives the SHA-256 prefix of each skill copy it loaded and of the newest copy synced to that machine, and they match. The 2026-12-06 Mac session loaded poteto `2efa9a0fa3a7f99d` and cinna `e8fa6adfe328d8dc`, while a newer poteto (`54da1b3ff0d58d59`, which adds a Text audit section) synced mid-session. That section doesn't bear on a measurement run.
- **Failure mode**: a session working from an older copy than the newest, as that one did. Prefixes pinned in this file can't catch it, because every skill edit breaks them. The two pinned here before went stale the day they were written.

### 18) iPhone backups include all of Kairo's local data

- **Decision** (Maxi, 2026-12-06): iPhone backups keep everything Kairo stores, not only `kairo.db`. `app.config.js` sets `RCTAsyncStorageExcludeFromBackup` to false, so AsyncStorage (reminders, the tracked-habits list, settings, sync state) is backed up alongside the mood entries.
- **Why**: AsyncStorage leaves its folder out of backups unless that key is false (`@react-native-async-storage/async-storage` 2.2.0, `RNCAsyncStorage.mm:521-526`). A restored iPhone got its mood timeline back and lost every reminder, the habits list and its settings (audit row 38).
- **What else comes back**: the sync link and the outbox. A restored device resumes sync if the Keychain login came back with it (`expo-secure-store`), and otherwise moves to "sign in again" and keeps its data (`src/cloud/sync/syncLink.js`). A restored queued change deletes only the removals the user made, and only cloud rows older than them (audit row 40), so it can't erase what other devices added since the backup. Journal notes were already in backups through `kairo.db`, so no new kind of data enters them.
- **Verify**: `app.config.test.js`; `npx expo config --type introspect` shows the key as false in both variants; in the Simulator, once the build has run (AsyncStorage applies the key at its first read), `xattr -l` shows no `com.apple.metadata:com_apple_backup_excludeItem` on the AsyncStorage folder (`Library/Application Support/<bundle ID>/RCTAsyncLocalStorage_V1`) or on `Documents/SQLite/kairo.db`. That passed on 2026-12-06 for a Release build of `480cf2e`, and the build before it had the flag on the folder. Foundation's `isExcludedFromBackup` read on the Mac is no check, because it reads true for every path in the Simulator folder.
- **Failure mode**: the key dropped from `app.config.js`, or a build made without prebuild picking it up. The test catches the first; the Simulator check catches the second.

### 19) The consent switches belong to each phone

- **Superseded for Sync journal notes by § 20** (2026-12-06). Local-only mode and the cloud backup prompt's state still belong to each phone.
- **Decision** (2026-12-06, under Maxi's standing go-ahead): Sync journal notes, local-only mode and the cloud backup prompt's state never sync (`DEVICE_ONLY_SETTINGS` in `src/data/storage/settingsStorage.js`). Each phone's person decides whether that phone uploads journal notes or syncs at all. The other settings still sync.
- **Why**: settings synced as one blob and the phone that uploaded last won, so the other phone's older copy turned note sync back on and the phone uploaded a note its person had chosen to keep (audit row 47). An older copy must not undo a consent choice.
- **What changes**: turning note sync on applies to that phone only. A second phone needs its own switch. The Account copy doesn't say "on this iPhone" yet.
- **Verify**: the row 47 test in `src/cloud/sync/twoDevices.property.test.js`; the device-only tests in `src/data/storage/settingsStorage.test.js`.
- **Failure mode**: a new consent or privacy switch added to settings without adding it to `DEVICE_ONLY_SETTINGS`.

### 20) A day's note syncs on its own time, and Sync journal notes is one choice for the account

- **Decision** (2026-12-06, under Maxi's standing go-ahead; replaces § 19 for the notes switch):
  - A day's note keeps the time it last changed, apart from the time of the day's grade, on the phone and in the cloud (`note_at_ms`). The grade and the note each keep their newer value, on the phone and in the database.
  - A save moves the note's time only when the person changed the note: its text differs from the text the editor opened with (Today, the calendar sheet and Journal pass it; audit row 54). A grade saved on a phone that never got the day's note, or got a newer one while the editor was open, leaves that note alone.
  - Sync journal notes is one setting for the account. It syncs like the other settings, each with the time it changed (§ 13 of `docs/engineering/SYNC_DESIGN.md`, row 50), so an older copy can't undo a newer choice (row 47).
  - On: every phone uploads its notes, and the cloud keeps each day's newest. A phone with note sync on that holds a newer note than the cloud uploads it.
  - Off: no phone uploads note text, and each phone that turns it off or hears it was turned off removes all note text from the cloud. Every phone keeps the notes it has. Turning it on again brings each day's newest note back from whichever phone holds it.
- **Why**: rows 51, 52 and 53 in `docs/engineering/AUDIT_2026-11.md`. With one time for the whole day, a phone could not order two notes when the day's last grade change came from another phone, or from a phone that never had the note. And with one switch per phone (§ 19), "off removes the notes from the cloud" could not hold: one phone's removal took the other phone's backup with it, or the other phone put it back. A Kairo account holds one person's timeline, so one choice fits it.
- **What changes for the person**: turning note sync on or off on one phone turns it on or off on every phone signed in to the account, once they sync. Notes written on any of them while it was off upload when it's turned on. A phone signing in to an account with note sync on uploads the notes it already holds. The Account copy says this.
- **Verify**: the journal notes tests and the note properties in `src/cloud/sync/twoDevices.property.test.js`; `npm run test:supabase-local` runs the database rule and the removal against real Postgres.
- **Addendum** (2026-12-07, audit row 64): the grade follows the note's rule. Editors pass the grade they opened with, an untouched grade keeps the one the phone holds, and a save that changes neither part writes nothing (`docs/engineering/SYNC_DESIGN.md` §17). The grade still has no time of its own on the phone: a note-only save moves the day's time.
- **Failure mode**: a new part of a day that can change on its own (a photo, a tag) added under the day's one time instead of its own; a new editor that saves without the grade and text it opened with.

### 21) The app's privacy manifest says only what Kairo does

- **Decision** (2026-12-07, under Maxi's standing go-ahead): `pod install` no longer copies every pod's required reasons into the app's privacy manifest. `app.config.js` sets `apple.privacyManifestAggregationEnabled` to false. The app ships the manifest `app.config.js` declares, and each pod keeps its own manifest in its bundle.
- **Why**: Apple asks for reasons that "accurately reflect" the app's use and fit what the app does for the person (Describing use of required reason API). The copy added two that don't fit Kairo, both from `expo-file-system` (iOS build run 47785159350). One is 0A2A.1, which only a third-party SDK may give. The other is 85F4.1, which says the app shows the person free disk space. Expo's guide says Apple doesn't always read the manifests of static CocoaPods libraries (docs.expo.dev/guides/apple-privacy), so the app's manifest declares every category they use, which `app.config.test.js` checks. With that in place the copy adds nothing Kairo needs.
- **Verify**: the iOS build workflow keeps the manifest prebuild writes and fails when the built app's manifest differs from it (`scripts/check-privacy-manifest.mjs`, tests in `scripts/lib/privacyManifest.test.js`).
- **Failure mode**: a new native module that uses a category the app doesn't declare. `app.config.test.js` fails on it before App Store Connect would.

### 22) Supabase's advisors run on every migration, with reviewed exceptions

- **Decision** (2026-12-07, under Maxi's standing go-ahead): CI runs splinter, the lints behind the Security and Performance Advisors in Supabase's dashboard, against a local Supabase with every migration (`npm run check:advisors`). Any finding at WARN or ERROR fails the build unless `scripts/advisor-exceptions.json` covers it with a reason and a review date. The copy is splinter `cc529aa`, pinned by hash in `scripts/vendor/splinter/`.
- **Why**: on a fresh database, splinter found a function with a mutable search_path and a `SECURITY DEFINER` function the API roles could execute (measured, audit row 61). With Supabase's default grants, GraphQL would also show every table's name and columns to the anon key (inferred). Nothing ran these lints before a deploy. Splinter rather than `supabase db advisors`: the CLI 3.5.0 that CI pins embeds an older set of lints, without 0026 to 0029, so a planted `SECURITY DEFINER` function went unreported (measured by running the CLI's `issues` command on one, and by the lint names its binary holds).
- **Verify**: each run plants a function with a mutable search_path, a `SECURITY DEFINER` function, a table without row-level security and, where pg_graphql is available, a table GraphQL shows, in a transaction it rolls back, and fails if splinter misses any. In CI a skipped plant fails too. `scripts/lib/advisorFindings.test.js` covers the exceptions rules.
- **Failure mode**: an exception outlives its reason. Each has a review date, and an exception the advisors no longer need fails the build until it is removed.

### 23) The app carries the notices of the open source packages it ships

- **Decision** (2026-12-07, under Maxi's standing go-ahead): Settings → Privacy & support → Acknowledgements lists every open source package in the iOS and Android bundles, each with its license and notice. `npm run notices` exports both bundles with source maps and writes `assets/legal/third-party-notices.json` from them, so the list is what ships, not what is installed. CI fails when a shipped package lacks its notice, a notice no longer matches the package's license, or a package's license is outside the set the app can carry as written (`npm run check:notices`).
- **Why**: the MIT and ISC licenses ask that their copyright and permission notice go with every copy of the software, and the app's JavaScript bundle is a copy. On 2026-12-07 the bundles held 81 packages, 78 under MIT, 2 under ISC and 1 under 0BSD (measured), and the app carried none of their notices (audit row 70).
- **Verify**: `scripts/lib/thirdPartyNotices.test.js` covers nested packages, packages that take their license from their repository's main package, Apache NOTICE files, a copyleft license and drift. Plants Z5 to Z9 each fail a test.
- **Failure mode**: native code a pod brings without a JavaScript part is not in the source maps. Kairo has none today besides React Native and Expo modules, which ship JavaScript too; a new native-only dependency needs its notice added by hand and a line here.

### 24) A day can hold one photo, kept on the phone and never synced

Native Kairo keeps several photos a day. The rest of this holds.

- **Decision** (Maxi, 2026-12-11: "yes build the best way possible", to photos kept only on the phone, never synced, through Apple's photo picker): each calendar day can hold one photo. It shows under the note in the day's editor on Today, in the Calendar sheet and in the Journal editor. It is the day's reflection in picture form (product hierarchy, level 2), not a gallery.
- **Where it lives**: `Documents/day-photos/<YYYY-MM-DD>.<stamp>.jpg` (`src/data/storage/dayPhotosStorage.js`). The files are the store. Sync, export and import never read them, and no code path sends one anywhere. iPhone backups include them, as they include everything in the app's Documents folder.
- **How it gets there**: the system photo picker (`PHPickerViewController`, through expo-image-picker with editing off; read in `ImagePickerModule.swift` at ~58.0.10). It runs outside the app, so Kairo asks for no photo permission and sees only the picked photo. Kairo keeps a copy re-encoded from pixels as a JPEG with a long edge of at most 2,048 px (expo-image-manipulator saves with `UIImage.jpegData`), about half a megabyte a day (guess, from the size and quality). The original stays in the photo library, unchanged.
- **Why the label does not change**: Apple counts data as collected when it leaves the device, and says data processed only on the device is not collected (App privacy details, read 2026-12-11). The Info.plist carries a photo library and a camera purpose string because the picker module's code references both permission APIs and App Store Connect refuses a binary without them (ITMS-90683); Kairo never asks for either. No microphone string (inferred safe: the module only reads that key; the first upload settles it).
- **Who can remove a photo**: the person, from the photo's own menu. Clear All Data and Delete account remove every photo. Sign-out keeps them, since the phone holds the only copy and the cloud has nothing to restore them from. A deleted day keeps its photo, and so does a day another phone deleted: no sync merge touches the folder.
- **Verify**: `dayPhotosStorage.test.js` (replace, relaunch, a kill at each step of a write, two picks at once), `dayPhotoFiles.test.js` (the real adapter on a scratch folder), `dayPhotoPicker.test.js`, `useDayPhoto.test.jsx`, `DayPhoto.test.jsx`, and the sign-out, account deletion and Clear All Data tests. Twelve planted breaks in the storage each fail a test.
- **Failure modes and limits**: not checked on a device yet (the picker, the saved copy's orientation and missing location data, the layout with the keyboard up, VoiceOver). A sign-out interrupted by a crash and finished at the next launch keeps photos even when it began as an account deletion after the photos step failed. The year map does not mark days with photos: that touches the calendar's cells, which need a device check first. Photos do not move to a new phone except through an iPhone backup. Android keeps the picker module's CAMERA permission in its manifest; iOS ships first.

### 25) Kairo is rebuilt as a native iPhone app: Swift screens over a Rust core

- **Decision** (Maxi, 2026-12-11, after the first run on his iPhone Duo): "Rebuild native: Swift + Rust". He found everything slow to the touch and the layout wrong for the Duo. The React Native app stays in this repo, working and tested, until the native one does what it does; nothing is deleted before then.
- **What was measured first**: on the iPhone Duo (iPhone19,4) the React Native build `e6e58fd` drew Today 580 ms after the Mac asked the phone to open it, and 69 ms after its JavaScript began to run (one launch, `npm run phone`). Of 25,000 lines of app code, 469 are in files that never ship. So launch time and dead code were not the problem. What a rebuild changes is the screen layer: SwiftUI draws and animates on the system's own path, lays itself out again when the Duo folds, and gets the system's tab bar and glass.
- **What it costs**: the sync engine and its checks (89 audit rows, 219 planted bugs, the two-phone properties) were written for the JavaScript app. The native core has to earn each of them again, and Android is dropped. The audit and `docs/engineering/SYNC_DESIGN.md` are the specification for that work, not history.
- **Shape**: `native/crates/kairo-core` (days, moods, notes, SQLite; no UI, no clock, no network), `native/crates/kairo-ffi` (the Swift API, through UniFFI), `native/ios` (SwiftUI, project generated by xcodegen), as in Maxi's Media Vault. The plan and its checks are in `docs/engineering/NATIVE_REBUILD.md`.
- **Verify**: `cargo test` in `native/` on any machine; `.github/workflows/native.yml` builds the app on a Mac runner and drives it in an iPhone Simulator; `bash ~/Developer/kairo/scripts/ios/phone.sh` puts it on the iPhone beside the React Native Kairo.
- **Failure mode**: two apps for a while. The native one has its own app id (`com.maxiguillermo.kairo.native`) and its own data until it takes over the real id, which is when the React Native app's data is read in.

### 26) Native Kairo may ask once in the evening, off until turned on

- **Decision** (2026-12-24, by the lead under Maxi's "You are the lead now … do what you think is best", in answer to this exact question): the native app has one notification, "How was today?", at a time the person picks (8:30 PM to start). It is off until they turn it on, in the welcome or in Settings, which is when iOS asks for permission. The reminders on a day stay in-app and send nothing.
- **Why**: the year map is only worth having after months of days, and nothing brought a person back to add one (inferred; no retention data exists yet).
- **What keeps it calm**: a day that has a mood is not asked about. Fourteen evenings are set ahead and set again on each opening, so a person who stops opening Kairo stops being asked. The words never hold a mood or a note, so a locked phone shows nothing private. No badge.
- **Privacy**: the iPhone schedules and shows it (`UNUserNotificationCenter`, local requests only). There is no push token, no server and no network call.
- **Shape**: the core says which evenings (`kairo-core/src/evening.rs`), `EveningReminder.swift` hands them to iOS. A tap opens the day that was asked about, which by the next morning is yesterday.
- **Verify**: the core's tests and property (three planted breaks each failed one), and `EveningTests.swift`: iOS's own queue follows today's mood, a refusal says where to change it, and a real banner arrives and opens Today.
- **Failure mode**: a mood added anywhere but in the app (a future widget button, or sync in 1.1) would not take tonight's question away until Kairo next opens. Whoever adds one sets the evenings again there.

### 27) Native Kairo keeps one safety copy of its store, and opens from it when the store is damaged

- **Decision** (2026-12-24, by the lead under Maxi's go-ahead to harden data integrity and recovery): the core keeps a whole copy of the store beside it (`kairo.db-copy`), made when the person leaves the app and something has changed. Each launch reads every page of the store. If it is damaged, the copy takes its place, the damaged file is set aside, and Kairo says so, with the time of the copy.
- **Why**: 1.0 has no account, so the phone holds the only copy of someone's days. A damaged file left them at "Kairo can't open your days" with no way on.
- **Cost** (measured in the cloud session, ten years of days, 380 KB): 3 ms more to open, 5 ms to copy. Not measured on a phone.
- **What it does not do**: it is on the same phone, so it does not help with a lost phone. Photos are files of their own and are not in it. A newer Kairo's file and a locked phone are not damage and never fall back to the copy.
- **Privacy**: deleting a day and Clear All Data also remove the copy and any damaged file set aside, so nothing deleted outlives them there. A note that was edited, not deleted, can stay in the copy until the next time the person leaves the app.
- **Verify**: `kairo-core/src/rescue.rs`, with five planted breaks that each failed a test. One of them showed that SQLite copies a damaged store without an error, which is why the check comes first. `DayTests.testDaysComeBackWhenTheStoreIsDamaged` ruins the real file between two launches.

### 28) Kairo 2 Look: a quiet page where the moods are the only color

- **Decision** (2026-12-24): Settings → Kairo 2 Look lays every page on gray paper with near-white sheets for rows, sets titles, tabs and section names in lowercase, and drops the day's color wash and the glass in the page. Layout, controls and every feature are unchanged. Off by default until it has been seen on a phone.
- **Its own look**: Kairo 2 takes no other app's shapes, type, screens, name or marks. An experiment that drew each day as a lobed shape was removed the same evening for that reason. Kairo's mark is the year in its bloom colors.
- **Kept from the experiment**: the core counts what a day holds besides its mood (`Store::moments`: a note, each habit done that still shows, each reminder done, each goal shown up for, each photo), and in this look VoiceOver reads it on each day of the year.
- **Verify**: two core tests and one through the Swift API with a goal and a photo; `DayTests.testADayHoldsMoreAsItFillsInKairoTwo`; Apple's audit on Today, Year, Journal and a day sheet in this look; CI's `phone-two` screenshots.
- **A day's shape is how much is in it** (Maxi, 2026-12-28; replaces one squared corner for each kind of thing): a day with only a mood is a dot. The first thing makes it a page. More lay pages under it, up to four: 1, then 2 to 3, 4 to 5, and 6 or more things (`kairo_core::pages`). Steps, because one page a thing is full at four, where 57 % of a made-up busy year's days already are. The corners pointed every way and read as random; five drawings were compared on one month before choosing. What the things are is read by opening the day. In the year a day stays a dot, too small for a shape.
- **Open**: what else Kairo's second version should change.

### 29) Native Kairo's store: what a kill, a full phone and a dead battery leave

- **Decision** (2026-12-25, by the lead under Maxi's go-ahead to harden data integrity): three things about the native store are now held by tests, and one setting changed.
- **A kill**: a second process writes to a store and is killed with no warning at different moments, until eight kills have landed while a file was being read in (`kairo-core/tests/killed_mid_write.rs`). Every change it had finished is there, a file being read in is there whole or not at all, the store opens with no rescue, and the next change orders after the file. A planted break, the import committing halfway, left 1,000 of 2,000 days and failed it.
- **A full phone**: a change that needs room the phone does not have is refused whole, and the person reads "This iPhone is out of space, so that was not saved. Free some space and try again." Before this they read SQLite's own words, "storage failed: database or disk is full". The clock does not move for a refused change, what was there reads as it did, and with room again the same change goes in. A planted break, the clock saved apart from the note, failed the test.
- **A step to a newer schema that fails** leaves the file at the schema it was, with none of the step's changes. A planted break, the step run outside its transaction, left half of it and failed the test.
- **A dead battery**: the store now asks for a real flush to the drive (`PRAGMA checkpoint_fullfsync`) when the write-ahead log is folded into the file. Kairo builds its own SQLite, so it has none of Apple's changes, and on an iPhone a plain `fsync` can leave bytes in the drive's cache. A commit is not slowed: the flush happens only at a checkpoint.
- **Evidence for the last one**: read at the source, sqlite.org/pragma.html and the bundled `sqlite3.c` (`F_FULLFSYNC` is used when the flag is set). It is inferred, not proven: proving it means cutting power to a phone mid-checkpoint. A test holds that the setting is on.
- **A kill while the safety copy is made** (added the same night): a second process changes a note and copies, over and over, and is killed inside a copy at least eight times (`kairo-core/tests/killed_mid_copy.rs`). The store is whole, and when it is then ruined the days come back from the last copy that was finished. A planted break, the copy written straight under its final name, failed it.
- **Found by that planted break and fixed**: an empty file is a database SQLite calls whole. A damaged store beside an empty copy opened as a Kairo with no days and said they had come back. A copy now has to be a Kairo store to be used. With no store at all, an empty copy is ignored and a new Kairo opens.
- **A phone that is really full** (2026-12-28, the way Course Hub proves its own store): `native/scripts/full-disk.sh` fills a small disk and runs the store and the app's own calls on it. It found two faults. Kairo did not open at all, since SQLite makes a small index file beside the store at the first read; with no room for it the index is now kept in memory. And a safety copy that did not fit left half of itself in the last room the phone had. Each fix taken out again fails a test.
- **Clear All Data is one transaction** (2026-12-28; replaces the mark beside the store): the days go, and the photos still to be removed are noted, together or not at all. Before this a file marked a clear under way, and one that could be neither replaced nor removed cleared at the next open what had been written since. `kairo-ffi/tests/failing_files.rs` makes each file operation fail in turn, alone and with every other: on the old version 17 of 2,001 runs lost a day kept after Clear All, on this one none of 1,515. A photo added since never takes a name still on the list to remove, whatever the clock says; the first version of this let it, and an independent review found it. A kill before the transaction now leaves every day there, and the person asks again.
- **What nobody can promise**: when the drive refuses the flush at the end of a change, SQLite reports a failure and cannot know whether the change was kept. All of it is there at the next open, or none.
- **Not covered**: a real iPhone's own full disk, which is not Linux's. An iPhone backup restore has not been tried.

### 30) The repo is native Kairo only; sign in and sync are built into it now; the quiet look is the look

- **Decision** (Maxi, 2026-12-26, three answers to three questions asked together).
- **The React Native app is removed.** Decision 25 kept it until the native app did everything it did. Maxi chose to delete it now, knowing it was the only place sign in and sync worked: the repo held two apps, and that was the weight he wanted gone. Out: `src/` (26,588 lines), its 138 test files, its toolchain and 39 of its scripts, four workflows and about fifty docs. Its last commit is `1a1ac8e`.
- **What was kept from it, and why.** `supabase/`, with the row-level security and advisor checks: it is the backend native sign in and sync will use. The sync design and the November audit: every sync bug that was found and fixed is a rule the native build has to hold. The decisions above this one.
- **What was given up.** The two-phone property tests, the planted sync bugs and the mutation check ran against the JavaScript. They are in `1a1ac8e` to be ported, not in CI. Until the native core has its own, no test here holds a sync rule.
- **The order changed the same day** (Maxi, 2026-12-26): a TestFlight beta of Kairo as it is, on the phone only, comes first, and sign in and sync after it (`engineering/PROGRESS.md`). The rest of the next point holds.
- **Sign in and sync are built into native now**, before any TestFlight. This reverses "1.0 is local only" (2026-12-13). It is weeks of work, and it changes Kairo's promise: today the app makes no network call and its privacy manifest says so. Before the first call exists there is a written privacy review, and Maxi's answers to the open choices in `engineering/ACCOUNTS.md` and `engineering/NOTES_ENCRYPTION.md`. Nothing is deployed to Supabase without his yes.
- **Kairo 2 Look becomes the default**, with the classic look kept as a choice in Settings (decision 28 holds: the look is Kairo's own).
- **A prototype mode** (Maxi, the same day): a switch in Settings that shows Kairo as it would look after years of use, with a made-up person's days back to 2010. It reads from a store of its own and never touches the person's days. The days are simulated in the core from a seed; the notes are written for Kairo, not quotes from anyone.

### 31) Sync is through an account that Kairo runs, sealed on the phone

- **Decision** (Maxi, 2026-12-28): a person signs in, and Kairo keeps the storage, the sync, the backups, recovery and deletion. A private iCloud Drive folder, which had been proposed the same day, is not the way.
- **Kept as it was**: the beta is on the phone only and comes first. Notes need their own consent (decision 20). Photos stay on the phone (decision 24).
- **What is private is sealed on the phone**, mood values included, with a key the server never has. This settles the open choice in `engineering/ACCOUNTS.md` and goes further than it: that plan left grades and times readable so the server could merge them. Here the server merges nothing.
- **What that replaces**: the tables and merge triggers in `supabase/` were built for the React Native app, which sent readable rows. They are not used by this design. The live project was not changed.
- **Where it is**: `cloud/`, which nothing under `native/` depends on. `cloud/DESIGN.md` lists what is not built. Nothing is deployed, and nothing goes into the app, without Maxi's yes.

### 32) What is sealed and what signing in brings back

- **Decision** (Maxi, 2026-12-28): Kairo protects a personal life, Course Hub an academic journey, and they recover differently.
- **Kairo is end-to-end encrypted**: moods, notes, habits, goals and reminders. Without a trusted device or the recovery key nobody can open it, Kairo included.
- **Course Hub's progress, results and grades come back with signing in alone.** A student who loses a phone the night before a final must be able to go on. The service can read them, and that is used for nothing else: no routine access by staff, no advertising, no training of AI, no data that is not needed. A student's written answers, private notes and files are end-to-end encrypted.
- **Five things block a release until they hold**: a password alone must not delete an account, a revoked device must cost it its key, notes must leave the server when consent is taken back, a restored backup must undo nothing, and the history must not grow for ever. `cloud/DESIGN.md` 9, 11 to 13, 15 and 18 is how each is met in the lab, and "Limits that stay" is where each ends.

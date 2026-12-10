# The next Mac session

What only Maxi's Mac, phones and accounts can do, in the order that unblocks the most of the ship bar (`docs/engineering/SHIP_BAR.md`). Each step names its gate, gives one block to paste into Terminal from `~/Developer/kairo`, about how long it takes, and what to send back. Times are guesses until a step has run once.

## 1. Bring the Mac copy up to date (every gate)

```bash
cd ~/Developer/kairo && git pull --ff-only && echo "node $(node -v), .nvmrc $(cat .nvmrc)" && xcodebuild -version && npm ci && npm run validate
```

About five minutes. Node must match `.nvmrc`, and Xcode must be 26.4 or later (Expo SDK 58). Send back the last ten lines.

## 2. Apply the database migrations to the live project (gates 1, 4 and 8)

Supabase changes the live backend, so this is Maxi's call each time.

```bash
npx supabase@3.5.0 db push --remote=zmdmfjneqxrromayqhzw --dry-run
```

About a minute. Supabase CLI 3 targets the local stack unless it gets `--remote`, and naming the project keeps the push off any other project the folder is linked to (`db push --help`, CLI 3.5.0 and 3.6.0). 3.5.0 is the version CI tests the migrations with. If it says you aren't logged in, run `npx supabase@3.5.0 login` first. The dry run lists the migrations the project lacks, ending with `20261210050000_goal_part_times.sql`. If the list looks right, run the same command without `--dry-run` and confirm at its prompt. A database password, if it asks for one, goes in at the prompt, never with `-p`. Send back both outputs.

`docs/SUPABASE.md` says what each migration does. A build from this branch needs them before it syncs. Rows 86 and 87 add none.

## 3. Build Kairo Dev (gate 7)

```bash
npm run run:ios
```

Ten to twenty minutes the first time. It builds Kairo Dev with the Mac's Xcode and installs it in the Simulator. Kairo Dev syncs only when `.env.development` holds the two `EXPO_PUBLIC_SUPABASE_*` values. If the build fails with `cannot find 'exsqlite3_open' in scope`, follow CLAUDE.md's note on the module cache. Send back the last lines if it fails, or a screenshot of Today if it runs.

## 4. Time a cold launch to Today (gate 3)

This builds the Release app the way CI does, in a separate copy so step 3's Kairo Dev project stays as it is, and times five launches in the Simulator. Boot exactly one iPhone Simulator first; the harness refuses otherwise.

```bash
git worktree add /tmp/kairo-release HEAD && cd /tmp/kairo-release && npm ci && \
npx expo prebuild --platform ios --no-install && (cd ios && pod install) && \
xcodebuild -quiet -workspace ios/Kairo.xcworkspace -scheme Kairo -configuration Release \
  -sdk iphonesimulator -destination 'generic/platform=iOS Simulator' -derivedDataPath build CODE_SIGNING_ALLOWED=NO build && \
xcrun simctl install booted build/Build/Products/Release-iphonesimulator/Kairo.app && \
npm run measure:launch -- --runs 5
```

Twenty to forty minutes. Results land in `/tmp/kairo-release/.tmp-release-measure/`. Send back the five times and the results file there, then remove the copy with `cd ~/Developer/kairo && git worktree remove --force /tmp/kairo-release`.

This gives the trend. The gate asks for one second on the oldest supported iPhone, and the harness drives only the Simulator, so the gate's own number needs a way to time a launch on a phone. None exists yet. A first try, untested here: with a build installed on a connected iPhone, `xcrun xctrace record --template 'App Launch' --device <UDID> --launch -- <app>` records a launch into a trace Instruments opens (the `xctrace` manual's `record` options). It shows the launch, not the moment Today is usable, which Kairo marks nowhere a trace can see yet.

## 5. Checks with the iPhone (gates 1 and 5)

Connect the iPhone by cable, turn on Developer Mode (Settings → Privacy & Security), and install Kairo Dev on it:

```bash
npm run run:ios -- --device
```

Pick the iPhone from the list. Xcode's automatic signing needs your Apple ID under Xcode → Settings → Accounts. Kairo Dev loads its JavaScript from the Mac, so keep the phone on the Mac's Wi‑Fi and the command running. The Simulator's Kairo Dev from step 3 is the second phone. Sign both in to one test account, and turn on Account → Sync journal notes.

- **A restore (row 38).** Back up the iPhone in Finder and restore that backup onto a spare iPhone, since a restore erases the phone it goes onto first. The feature map's iPhone backup row (`docs/engineering/FEATURE_MAP.md`) says what should come back.
- **An editor opened before the other phone's note (row 54).** On the iPhone, open a day in the Journal and change its grade without saving. In the Simulator, change that day's note. On the iPhone, leave Kairo and come back so it syncs, then save. Both phones show the Simulator's note with the iPhone's grade.
- **A save with nothing changed (row 64).** In the Simulator, give a day grade A. On the iPhone, leave Kairo and come back, then change that day to grade B. In the Simulator, without leaving Kairo, open the day and tap Save without changing anything, then leave Kairo and come back. Both phones end on grade B.
- **A clock set wrong (rows 86 and 87).** On the iPhone, turn off Settings → General → Date & Time → Set Automatically and set the time an hour back. Change a day in the Simulator, let the iPhone sync, then change the same day on the iPhone: its change stays on both phones. An hour and a few minutes later, change another day on the iPhone: it still reaches the Simulator. Turn Set Automatically back on afterwards. Authenticator codes on the phone are wrong while its clock is.
- **VoiceOver, Dynamic Type and Reduce Motion (gate 5).** The matrix in `docs/ACCESSIBILITY.md`.

Send back what didn't hold, with the phone model and iOS version.

## 6. The first TestFlight build (gates 6 and 7)

First give EAS the two `EXPO_PUBLIC_SUPABASE_*` values with `eas env:create` (`docs/SUPABASE.md`), using the project's own URL and never a read replica load balancer's. Without them the build has sync off.

```bash
npm install -g eas-cli && eas login && eas whoami && npm run build:ios:production
```

The build runs on EAS, about twenty minutes. Submitting it needs the App Store Connect app for `com.maxiguillermo.kairo`, and its id as `ascAppId` under `submit.production.ios` in `eas.json`, which is empty. Send back the build page's link and that id.

## 7. Point-in-time recovery (gate 8)

The last part of gate 8 is Supabase's point-in-time recovery add-on, turned on in the project's dashboard. It costs $100 a month for seven days of history, and the spend cap doesn't cover it (Supabase's "Manage Point-in-Time Recovery usage" page). That makes it a spending call, so it's yours. Send back whether it's on.

## Decisions waiting on Maxi

The product calls no experiment can settle are the ship bar's open questions and the audit's "Needs a product decision, not a fix" (`docs/engineering/AUDIT_2026-11.md`). None of them blocks the steps above.

## Kairo — App Store readiness checklist (Expo / local‑first)

This document defines the **minimum bar** for “App Store–ready” quality for Kairo while preserving constraints:
- No new features / no removed features
- No navigation/flow changes
- No new network calls without a privacy review (`CLAUDE.md`); optional Supabase sync is the only backend
- AsyncStorage keys/semantics unchanged
- Runs as its own development build, not in Expo Go (`docs/DECISIONS.md` § 16)

---

## 1) iOS UI polish checklist (no redesign)

### Typography + spacing
- Use the shared type ramp (`src/theme/typography.js`) consistently.
- Maintain an 8pt-ish rhythm via `spacing` tokens (`src/theme/spacing.js`).
- Avoid ad-hoc font weights/sizes in screens unless there’s a documented exception.

### Tap targets
- All tappables meet iOS minimum target: **44×44pt**.
- If a control is visually smaller, use `hitSlop` to reach 44pt without changing layout.

### Hairlines + grouped surfaces
- Prefer `StyleSheet.hairlineWidth` with subtle separators.
- Grouped sections should have:
  - inset separators aligned to label baseline
  - subtle “card stroke” on section container

### Sheets/modals
- Use iOS conventions:
  - `presentationStyle="pageSheet"` where already used
  - clear header affordances (Cancel / Save)
  - no layout jumps on open/close

### Motion + micro-interactions
- Press feedback is iOS-like (highlight/scale) and consistent.
- Avoid jank:
  - no white flashes on transitions
  - defer heavy work using `afterCurrentWork` (or `afterNextFrame`) from `src/utils` where appropriate

---

## 2) Accessibility (must-pass)

### VoiceOver metadata
- Icon-only buttons have:
  - `accessibilityRole="button"`
  - `accessibilityLabel`
  - `accessibilityHint` where helpful
- Tabs have labels/hints (VoiceOver should announce which tab and selected state).

### Dynamic Type
- Ensure text in shared components enables scaling (`allowFontScaling`) where sensible.
- Prefer `numberOfLines` + truncation for long note previews in lists.

### Reduce Motion
- Respect “Reduce Motion”:
  - disable nonessential scale/transition animations
  - keep core interactions functional

---

## 3) Performance (60fps target on hot paths)

### Lists / grids
- Stable `renderItem` / `keyExtractor` (memoized) for all virtualized lists.
- Avoid per-cell allocations in calendar hot paths unless memoized.
- Prefer passing **sliced** data to calendar month components (already done via month index).

### Navigation + screen focus loads
- Use `useFocusEffect` only for data loads.
- Defer heavy work until after interactions when it affects transition smoothness.

---

## 4) Reliability (local storage treated as untrusted)

- All AsyncStorage reads are:
  - safe-parsed
  - validated
  - corruption-quarantined (reset to safe defaults)
- Dev should fail fast on invariant violations where safe, but production must recover.

---

## 5) Privacy posture (what we do + what we defer)

### What we do today
- **Local-first.** Data lives on the device. Signing in is optional and turns on Supabase sync, which keeps the account (email, the name Sign in with Apple shares, the account id) and the person's mood grades, habits, goals with their notes, reminders and settings in the cloud. Journal notes go only while Sync journal notes is on (`docs/PRIVACY.md`, `docs/DECISIONS.md` § 20).
- **Row-level security** on every table, and no function a signed-out client can call, checked with planted holes (`npm run check:rls`).
- **Privacy manifest** declared in `app.config.js` (`ios.privacyManifests`): the required-reason APIs the native modules use, no tracking, and the data sync collects. `app.config.test.js` checks it covers every module's declared APIs. The built app ships this declaration and nothing else: React Native's copy of pod reasons is off (`docs/DECISIONS.md` § 21), and the iOS build fails if the built manifest differs.
- **Structured logger** with redaction:
  - metadata-only logs
  - no notes / full entry payloads / settings blobs
  - a database error keeps its code and message, never the refused row (audit row 57)
- Console is hardened (`installSafeConsole`) to avoid accidental leakage.

### What we intentionally defer (explicitly)
- **Encryption at rest**: not implemented (would require key management decisions and careful UX).
- **End-to-end encryption of synced data**: not implemented. Sync is encrypted in transit (TLS). Whether notes need it before launch is open (`docs/engineering/SHIP_BAR.md`, gate 4).
- **PII classification**: we treat all journal notes as sensitive and avoid logging them entirely.

---

## 6) Release sanity checklist (2–5 minutes)

- **Cold start**: open app → no white flash / no layout jumps (**native splash** respects system light/dark in standalone/dev builds; Expo Go launcher is not a reliable splash reference)
- **Today**: select mood + note + Save → relaunch → persists
- **Journal**: scroll smooth → edit → Save → persists → long-press delete works
- **Calendar**: year scroll smooth → open month → tap day → edit/save works
- **Settings**: stats load; **Appearance** segmented control persists (Auto/Light/Dark); **Theme** toggle (calendar dot vs fill) persists
- **Accessibility quick pass**:
  - VoiceOver: tabs + icon buttons announce correctly
  - Dynamic Type up: text remains readable (no major clipping)
  - Reduce Motion on: interactions still feel smooth

---
## Quality gates (must pass)

```bash
npm run validate:ios-release
npm run validate:release
```

`validate:ios-release` is the fastest iOS submission gate: ESLint, full Jest,
focused storage/persistence stress, Expo Doctor, iOS bundle export, and production audit.
`validate:release` adds Android export coverage.

Production dependency hygiene:

```bash
npm run audit:prod
```

It must pass before submission. It fails on any moderate or worse advisory in production dependencies that `scripts/audit-exceptions.json` doesn't cover with a reason and a review date, on an exception past that date, and on one the audit no longer needs.

Latest iOS gate:

| Gate | Result |
|---|---|
| `npm run validate:ios-release` | Passed |
| Jest | `30` suites, `130` tests passed |
| Storage stress | `5` suites, `39` tests passed |
| Expo Doctor | `17/17` checks passed |
| iOS export | Passed |
| Production audit | `0 vulnerabilities` |

## Physical-device evidence still required

Automated gates cannot prove frame pacing, haptic feel, keyboard animation, VoiceOver focus order,
or iOS low-memory/background lifecycle behavior. Before App Store submission, complete the device
matrix in [`RELEASE_CHECKLIST.md`](./RELEASE_CHECKLIST.md) on at least one older physical iPhone
and one current physical iPhone using a TestFlight or release-style EAS build.

## Final release blockers (external / account-owned)

- Confirm `com.maxiguillermo.kairo` is owned and reserved in Apple Developer and App Store Connect.
- Run `eas init` / project linking before relying on EAS submit; do not commit guessed project IDs.
- Provide final icon/adaptive icon assets and verify App Store asset requirements.
- Decide whether the current minimal splash asset is acceptable for public launch branding.
- Complete App Store Connect metadata: screenshots, support URL, privacy nutrition labels, age rating,
  copyright, review notes, and export compliance.

`app.config.js` declares bundle IDs, icons, build numbers, and `ios.config.usesNonExemptEncryption: false` (Expo writes it to Info.plist as `ITSAppUsesNonExemptEncryption`).
Production EAS profile uses `autoIncrement`; otherwise increment `ios.buildNumber` / `android.versionCode` per submit.
See [`DEPLOYMENT.md`](./DEPLOYMENT.md).

## App Store Connect Answers

Use this as the review packet unless product scope changes:

| App Store field | Kairo answer |
|---|---|
| Data collection | Collected only when the person signs in to sync, which is optional. Every type is linked to the user, not used for tracking, and collected for App Functionality: **Contact Info** Name (what Sign in with Apple or Google shares) and Email Address; **Identifiers** User ID; **Health & Fitness** Health (mood grades; the working answer until Maxi decides, `docs/engineering/SHIP_BAR.md`); **User Content** Other User Content (habits, goals and their notes, reminders, settings, and journal notes while Sync journal notes is on). Keep it matched to `ios.privacyManifests` in `app.config.js`. |
| Label checks (2026-12-10) | Checked against every call in `docs/engineering/NETWORK_CALLS.md`. A Google sign-in stores the name, email and profile picture link Google shares with the account: Supabase Auth maps them in `internal/api/provider/google.go` and saves them as the user's metadata in `internal/api/external.go` (supabase/auth at `825170f`). So Name stays on the label even if Sign in with Apple stops asking for it. Two answers need a decision: whether the profile picture link counts as Photos, and whether `insights_reflection_timing` (when insights were last shown) counts as Usage Data, Product Interaction. Working answers, not yet in the row above or in `ios.privacyManifests`, which change together once Maxi decides: the timing is Usage Data, Product Interaction, collected for App Functionality (the safer side, as with Health); the picture link isn't Photos, since it points at Google's copy and nothing in `src` fetches or shows it. |
| Day photos (2026-12-11) | A photo added to a day stays in the app's Documents folder and is never sent anywhere (`docs/DECISIONS.md` § 24), so the label does not gain Photos or Videos: Apple's App privacy details page says data processed only on the device is not collected. The Info.plist has `NSPhotoLibraryUsageDescription` and `NSCameraUsageDescription`, each saying what Kairo does, because the picker module references both permission APIs (ITMS-90683). Kairo shows neither prompt. To confirm at the first TestFlight upload: no purpose-string email from App Store Connect, and no permission prompt when adding a photo. |
| To look at before the first upload (found 2026-12-11) | A project generated for the production variant carries `NSLocalNetworkUsageDescription` with Expo Dev Launcher's wording, and the Face ID string is the template's default (measured: `expo prebuild` output's Info.plist). Neither prompt shows in a Release build (inferred), but App Review reads purpose strings. Decide whether production builds should drop expo-dev-client's string and give Face ID a sentence of Kairo's own, or drop it if nothing uses it. |
| Tracking | No tracking. No ATT prompt. No third-party analytics or advertising SDK. |
| Account requirement | No account required. Signing in is optional and turns on sync. The account can be deleted in the app: Settings → Account → Delete account. |
| Network/backend | Optional sync to Kairo's Supabase project over TLS. Core use works offline, with no account. |
| Encryption/export compliance | Uses only standard platform/transport encryption; `usesNonExemptEncryption` is `false`. |
| Notifications | No OS notifications are scheduled. Reminders are in-app time cues only. |
| Location/camera/microphone/photos/contacts | Not used; no permissions requested. |
| Medical claims | None. Kairo is a journaling/productivity app, not medical advice or diagnosis. |
| Review notes | “Kairo is a local-first mood journal. No login is required. To test: open Today, select a mood, add a note, save, then use Calendar/Journal/Goals/Reminders/Settings from the tab bar. Signing in (Settings → Account) is optional and syncs entries to Kairo's backend; a demo account is in the review information. All sample data is user-created; the app has no tracking.” Before submitting, create that demo account and enter it in App Store Connect. |

## References (where the “rules” live)

| Topic | Doc |
|--------|-----|
| Architecture + boundaries | `docs/architecture.md` (with `eslint.config.cjs`) |
| Design tokens + appearance runtime | `docs/DESIGN_SYSTEM.md` |
| Reusable UI | `docs/COMPONENTS.md` |
| Decisions/invariants | `docs/DECISIONS.md` |
| Logging contract | `docs/logger.md` |
| Security checklist | [`SECURITY_CHECKLIST.md`](./SECURITY_CHECKLIST.md) |
| Testing | `docs/TESTING.md` |
| Web roadmap (chunked) | `docs/WEB_DEPLOYMENT_CHUNKS.md` |
| Performance | `docs/PERFORMANCE.md` |


## Native Kairo 1.0 (local only)

Maxi chose on 2026-12-13 that the native app's 1.0 keeps everything on the iPhone, with accounts and sync in 1.1 (`engineering/ACCOUNTS.md`). The answers below are for that build. They replace the React Native answers above for the native app only.

### App Privacy ("nutrition label")

**Data Not Collected.** Apple counts data as collected when it leaves the device; native 1.0 makes no network calls (no networking code in `native/`; the privacy manifest declares no collected types and no tracking, and `build.sh` checks the built app against it).

### Review notes to paste in App Store Connect

- Kairo keeps every day, note, habit, reminder and photo on the iPhone. There is no account, so there is no sign-in to review.
- HealthKit: the optional Steps habit reads today's step count to color the habit when the person's goal is reached. Nothing is written to Health, and no step count is stored or sent. To see it: Today → Habits → Choose → Steps.
- Face ID: used only for the optional Lock with Face ID in Settings.

### Listing

- Name: Kairo. Subtitle: "Your year in color".
- Category: Lifestyle (secondary Health & Fitness).
- Age rating: 4+ (no user-generated content shared, no web access).
- Privacy policy: `docs/PRIVACY.md` on GitHub until Maxi picks a site (open decision).
- Screenshots: 6.9-inch iPhone at 1320 × 2868 is the required set; the CI screenshot step still shoots one iPhone size and needs a Pro Max run added.

### Still Maxi's to do

App Store Connect record for the bundle id `com.maxiguillermo.kairo.native`, then `bash native/scripts/testflight.sh` on the Mac, then a TestFlight round on his iPhone before submitting.

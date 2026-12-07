# Kairo — production deployment guide

Deploy Kairo as a **standalone** iOS / Android app via **EAS Build**. Core journaling is **local-first** (no backend, no required `.env`).

---

## Prerequisites

| Requirement | Notes |
|-------------|--------|
| [Node.js](https://nodejs.org/) 22 | The version in `.nvmrc`, which CI uses |
| Xcode 26.4 or later on a Mac | Builds Kairo Dev with `npm run run:ios`. Kairo doesn't run in Expo Go (`docs/DECISIONS.md` § 16) |
| [Expo account](https://expo.dev) | For EAS |
| [EAS CLI](https://docs.expo.dev/build/setup/) | `npm install -g eas-cli` |
| Apple Developer Program | For App Store / TestFlight (`com.maxiguillermo.kairo`) |
| Google Play Console | For Play Store (`com.maxiguillermo.kairo`) |

### Local development (development build)

Kairo runs as its own development build (`expo-dev-client`), not in Expo Go (`docs/DECISIONS.md` § 16). The entry is `App.js` → `src/App.jsx` → `src/bootstrap/RootApp.jsx`, not Expo Router, so don't create an `app` folder under `src`: Expo CLI would treat it as Expo Router.

```bash
npm run run:ios   # builds and installs Kairo Dev in the iOS Simulator; rerun after any native change
npm start         # serves JavaScript to the installed build; press i to open it
```

- **Project path must not contain spaces.** `scripts/lib/dev-environment.mjs` refuses to start. Fix: `npm run fix:dev-path` (moves to `~/Desktop/kairo`), then `npm run start:clear`.
- After **moving or renaming** the project folder, clear Metro's transform cache with `npm run start:clear`. `metro.config.js` also keys `cacheVersion` to the project path.
- If the iOS Simulator fails with *Invalid device or device pair*, pick a device in **Simulator → File → Open Simulator** or reset `CurrentDeviceUDID` in Simulator preferences.
- After an Expo SDK upgrade, run `npm run run:ios` again: the installed Kairo Dev carries the old native code.
---

## Configuration source of truth

| File | Purpose |
|------|---------|
| **`app.config.js`** | App name, version, bundle IDs, icons, splash, permissions |
| **`eas.json`** | Build profiles (`development`, `preview`, `production`) |
| **`src/constants/app.js`** | Marketing version `APP_RELEASE_VERSION` (keep in sync with `app.config.js` `version`) |
| **`.env.example`** | Optional `APP_VARIANT` and public legal URLs |

After `eas init`, set `extra.eas.projectId` in `app.config.js` (do not guess UUIDs).

---

## Environment variables

| Variable | Required | Purpose |
|----------|----------|---------|
| *(none)* | No | Core app runs without secrets |
| `APP_VARIANT` | No | `development` \| `preview` \| `production` (EAS profiles set this) |
| `EXPO_PUBLIC_PRIVACY_POLICY_URL` | No | HTTPS privacy policy for store + Settings link |
| `EXPO_PUBLIC_TERMS_URL` | No | HTTPS terms URL |
| `EXPO_PUBLIC_SUPPORT_URL` | No | Support / feedback URL |

Copy `.env.example` → `.env` locally only; **never commit** `.env`.

---

## Release gates (run before every store build)

```bash
npm ci
npm run validate:release
```

iOS-focused gate:

```bash
npm run validate:ios-release
```

---

## EAS build commands

Login once:

```bash
eas login
eas init   # links project; then add projectId to app.config.ts
```

**Production store builds:**

```bash
npm run build:ios:production
npm run build:android:production
# or
npm run build:all:production
```

`production` profile uses:

- `distribution: store`
- `autoIncrement: true`, with `cli.appVersionSource: "remote"`: EAS keeps `ios.buildNumber` and `android.versionCode` on its servers and raises them each production build. EAS can't write a number back into `app.config.js`, so a local source stops the build (audit row 69). The numbers in `app.config.js` only feed local builds.
- `APP_VARIANT=production`

**Internal testing:**

```bash
eas build --platform ios --profile preview
eas build --platform android --profile preview
```

**Dev client:**

```bash
eas build --platform ios --profile development
```

---

## Submit to stores

After a successful production build:

```bash
npm run submit:ios
npm run submit:android
```

Configure App Store Connect API key / Play service account in EAS credentials (`eas credentials`).

---

## Versioning checklist (each release)

1. Bump `version` in **`app.config.js`**, **`package.json`**, and **`APP_RELEASE_VERSION`** in `src/constants/app.js`.
2. EAS raises the build number itself (`appVersionSource: "remote"`, `autoIncrement` on `production`) and ignores the numbers in `app.config.js`. To start its count from a number already uploaded, sync it first, as Expo's [App version management](https://docs.expo.dev/build-reference/app-versions/) page describes. Kairo has uploaded none.
3. Run `npm run validate:release`.
4. Complete physical-device QA per [`RELEASE_CHECKLIST.md`](./RELEASE_CHECKLIST.md).

---

## Icons & splash

| Asset | Path | Store note |
|-------|------|------------|
| App icon | `assets/images/icon.png` | Replace with final **1024×1024** before marketing launch |
| Adaptive foreground | `assets/images/adaptive-icon.png` | Android adaptive icon |
| Splash | `assets/images/splash-icon.png` | Native splash |

Current icons are **placeholders** duplicated from splash — acceptable for internal TestFlight, **not** final App Store creative.

---

## Permissions (foundation release)

| Platform | Declared | Used |
|----------|----------|------|
| iOS | None beyond defaults | No camera, photos, location, mic, notifications |
| Android | `permissions: []` | No optional dangerous permissions |

Reminders use **in-app** time cues only — no `expo-notifications`.

---

## Authentication & accounts

**Optional.** Kairo works fully offline without an account. When `EXPO_PUBLIC_SUPABASE_URL` and `EXPO_PUBLIC_SUPABASE_ANON_KEY` are set at build time:

- Users may sign in via Settings → **Account** (Apple, Google, or email)
- Session tokens persist in **Expo SecureStore**
- Journal data syncs to **Supabase Postgres** with RLS

Setup: [`SUPABASE.md`](./SUPABASE.md). Apply schema from `supabase/migrations/` before enabling auth in production.

**Data deletion (store compliance):**

- **Local only:** Settings → **Clear All Data**
- **Cloud account:** Settings → Account → **Delete account** (RPC `delete_own_account`)

---

## Legal URLs for App Store Connect

Default in-app links point to GitHub-hosted `docs/PRIVACY.md` and `docs/TERMS.md`.  

Before public launch, host copies at stable HTTPS URLs and set:

```bash
EXPO_PUBLIC_PRIVACY_POLICY_URL=https://your-domain.com/privacy
EXPO_PUBLIC_TERMS_URL=https://your-domain.com/terms
EXPO_PUBLIC_SUPPORT_URL=https://your-domain.com/support
```

---

## Signing

- **iOS:** EAS manages certificates / provisioning with your Apple team (configure via `eas credentials`).
- **Android:** EAS generates or uses your upload keystore (`eas credentials`).

Never commit `.p12`, keystores, or App Store Connect API keys.

---

## Deep links

URL scheme: **`kairo://`** (see `scheme` in `app.config.js`). No universal links configured in the foundation slice.

---

## CI alignment

GitHub Actions runs `npm run validate:release` on `main` — see [`.github/workflows/ci.yml`](../.github/workflows/ci.yml).

---

## Related docs

- [`RELEASE_CHECKLIST.md`](./RELEASE_CHECKLIST.md) — device QA matrix  
- [`APP_STORE_READINESS.md`](./APP_STORE_READINESS.md) — polish + Connect answers  
- [`SECURITY_CHECKLIST.md`](./SECURITY_CHECKLIST.md) — logging and secrets  
- [`PRIVACY.md`](./PRIVACY.md) / [`TERMS.md`](./TERMS.md) — policy text  

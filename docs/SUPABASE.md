# Kairo — Supabase cloud architecture

> A record from when this repo also held the React Native app. That app was removed on 2026-12-26 (`DECISIONS.md` § 30). Paths under `src/`, `scripts/` and `npm` commands named here are in its last commit, `1a1ac8e`: read one with `git show 1a1ac8e:<path>`.

**Status:** Implemented (v1.x). Supabase Postgres is the **cloud source of truth** when the user is signed in. Local SQLite + AsyncStorage remain a **cache** for fast UI, offline viewing, and pending sync.

## Quick setup

1. Create a [Supabase](https://supabase.com) project.
2. Apply every file in `supabase/migrations/`, oldest first: `npx supabase db push --remote` from the repo folder (check first with `--dry-run`), or paste each into the SQL editor. Supabase CLI 3 pushes to the local stack unless you pass `--remote` (`npx supabase db push --help`). `20260520100000_kairo_cloud_schema.sql` is the schema. `20261207013000_mood_entries_keep_newer.sql` makes the cloud keep the newer of two phones' changes to a day (audit row 43); without it, two phones syncing at once can keep different moods. `20261207020000_habit_selections_as_changes.sql` keeps a cleared habit check-off as a tombstone and applies the same rule to check-offs (row 44). The app needs the column it adds before it can sync habits. `20261207030000_goals_keep_newer.sql` applies the rule to both goal tables and adds `deleted_at` to `goal_progress` (row 45). `20261207040000_reminder_items.sql` adds the `reminder_items` table the app now syncs reminders through, and copies in any reminders in `task_day_items` (row 46). `20261207050000_setting_items.sql` adds the `setting_items` table the app now syncs settings through, one row per setting, and copies in the settings in `app_settings` without the device-only switches (row 50). `20261207060000_changed_xid_cursor.sql` stamps every synced row with the transaction that last wrote it and adds the `sync_watermark()` function, so a sync downloads only what changed (gate 8). The app reads everything, as before, until it is applied. `20261207070000_mood_note_time.sql` gives each day's note its own time (`note_at_ms`), keeps the newer grade and the newer note of a day apart, and adds `remove_journal_notes()`, which turning Sync journal notes off calls (audit rows 51 to 53, `docs/DECISIONS.md` § 20). The app reads `note_at_ms`, so apply it before running a build from this commit on. `20261207080000_delete_own_account_signed_in_only.sql` revokes `delete_own_account()` from signed-out clients (audit row 55). Supabase grants every new function in `public` to `anon`, and the earlier revoke from `PUBLIC` left that grant in place. `20261210010000_mood_grade_time.sql` gives each day's grade its own time (`mood_at_ms`), keeps whether a day exists, its grade and its note each by its own time, and keeps the grade a delete removed (audit row 71, `docs/engineering/SYNC_DESIGN.md` §21). The app reads and sends `mood_at_ms`, so apply it before running a build from this commit on, and update the app on every phone: a build from before leaves the column out, and its uploads still replace the grade. The migration fails, and changes nothing, if its backfill of the grade times skipped a row. `20261210020000_goal_fields_time.sql` gives each goal's fields their own time (`fields_at_ms`), which a log doesn't move, and keeps whether a goal exists and its fields each by its own time (audit row 72, `docs/engineering/SYNC_DESIGN.md` §22). The app reads and sends `fields_at_ms`, so apply it with the one before and update the app on every phone. `20261210030000_reminder_parts_time.sql` keeps each part of a reminder (done, its time of day, its place in the order) by its own time inside the item, so a reorder on one phone no longer undoes the other phone's change (audit row 74, `docs/engineering/SYNC_DESIGN.md` §23). It adds no column. `20261210040000_tracked_habit_times.sql` keeps each tracked habit's newer switch: `tracked_habits` gains `habit_times`, and a trigger merges habit by habit (audit row 76, `docs/engineering/SYNC_DESIGN.md` §25). The app reads and sends `habit_times`, so apply it before the app update. `20261210050000_goal_part_times.sql` keeps a goal's status, its length and its details each by its own time inside `payload_json` (audit row 77, `docs/engineering/SYNC_DESIGN.md` §26). It adds no column.
3. Enable Auth providers in Supabase Dashboard → Authentication → Providers:
   - **Email** (password)
   - **Apple** (iOS — configure Services ID + redirect `kairo://auth/callback`)
   - **Google** (OAuth client + redirect `kairo://auth/callback`)
4. Set env (copy from `.env.example`):

```bash
EXPO_PUBLIC_SUPABASE_URL=https://YOUR_PROJECT.supabase.co
EXPO_PUBLIC_SUPABASE_ANON_KEY=your-anon-or-publishable-key
```

   Use the project's own URL, never a read replica load balancer's (`YOUR_PROJECT-all.supabase.co`). That endpoint sends GET requests, which are a pull's table reads, to read replicas, while the pull's watermark comes from the primary (Supabase's Read Replicas guide). A replica that lags would let a pull move its cursor past rows it hasn't received yet, and those rows would never download (`docs/engineering/SYNC_DESIGN.md` §14).

**CLI workflow (recommended for this repo):**

```bash
npx supabase login
npx supabase link --project-ref YOUR_PROJECT_REF
npx supabase db push --remote # applies supabase/migrations/ to the linked project; without --remote, CLI 3 targets the local stack
npx supabase config push      # auth redirect kairo://auth/callback, email signup
```

Auth redirect and email settings live in [`supabase/config.toml`](../supabase/config.toml).

**EAS builds:** set the same two `EXPO_PUBLIC_*` vars via `eas env:create` for `production`, `preview`, and `development` (project `@habibeatsteam/kairo`).

**Cursor MCP (optional):** project-scoped Supabase MCP is configured in [`.cursor/mcp.json`](../.cursor/mcp.json). On first use, Cursor prompts Supabase OAuth (Settings → Tools & MCP). Scoped to `zmdmfjneqxrromayqhzw` only.

5. Rebuild native app after adding `expo-apple-authentication` (EAS / dev client).

Without these env vars, Kairo runs **local-only** (existing behavior).

## Architecture

```
UI (screens/hooks)
  → src/storage (unchanged façade)
  → src/data/storage/* (local cache — SQLite + AsyncStorage)
  → src/data/sync/syncBridge (after local persist)
  → src/cloud/sync (outbox → push / pull)
  → Supabase Postgres (RLS per user)
```

| Layer | Role |
|-------|------|
| **Supabase Auth** | Session in SecureStore; Apple / Google / email |
| **Postgres + RLS** | Private journal rows per `auth.uid()` |
| **Local cache** | Instant UI; offline reads; outbox for writes |
| **Sync engine** | Pull on login/launch; push outbox; retry on failure |

## Postgres schema

See `supabase/migrations/20260520100000_kairo_cloud_schema.sql`.

| Table | Contents |
|-------|----------|
| `profiles` | User profile (auto-created on signup) |
| `mood_entries` | One row per local calendar day (mood + note) |
| `habit_selections` | `(date, habit_id)` marks |
| `goals` + `goal_progress` | Goal metadata + daily progress |
| `setting_items` | one row per shared setting: `key`, `value_json`, `updated_at_ms` (row 50) |
| `app_settings` | `AppSettings` JSON, no longer read or written since row 50 |
| `tracked_habits` | Habit strip config |
| `tasks_records` + `task_day_items` | Reminders metadata + day shards |
| `insights_reflection_timing` | Insight cooldown bookkeeping |

**RLS:** every table uses `auth.uid() = user_id` policies — users cannot read or write other accounts’ data. Row-level security doesn't apply to functions, so each function revokes execute from `anon` itself. `npm run check:rls` checks both on every table and function, and proves it with planted holes (`docs/TESTING.md`).

## Auth flows

| Method | Implementation |
|--------|----------------|
| Email/password | `signInWithPassword` / `signUp` |
| Sign in with Apple | `expo-apple-authentication` → `signInWithIdToken` |
| Sign in with Google | OAuth via `expo-web-browser` + `exchangeCodeForSession` |

**Session:** persisted in **Expo SecureStore** via Supabase auth storage adapter.

**UI:** Settings → **Account** (`AccountScreen`).

## Sync behavior

### Write path (signed in)

1. User saves mood/journal → local SQLite row (instant UI).
2. `syncBridge` enqueues operation in AsyncStorage outbox (`kairo.sync.outbox`). Mood notes upload only while Account → Sync journal notes is on (off by default, one choice for the account); otherwise no note text is sent, and turning it off removes the notes from the cloud.
3. Background push to Supabase (debounced ~400ms).
4. Status: `syncing` → `saved` / `offline` (Settings + Account).

**Domains wired to `syncBridge` (incremental push after local persist):** mood/journal, habit selections, tracked habits, goals, settings, reminders/tasks (metadata + day shards), insights reflection timing.

**First sign-in snapshot** (`cloudSnapshotEnqueue`): uploads all domains above including every reminder day shard from `dayIndex`.

### Read path / recovery

1. App launch, sign-in, a return from the background, a change on this phone, or Account's Sync button → `pullCloudDataToLocal` reads the rows changed since the last pull and merges cloud into local cache. Open screens then reload what they show (`useReloadAfterPull`, audit row 67). Reads go through `src/cloud/sync/cloudRead.js`, which pages past the project's API row cap (Max rows, 1,000 by default), so that setting can stay at its default.
2. **Conflict policy:** per mood row, higher `updated_at_ms` wins. Deletes count: a delete still queued on this device keeps an older cloud row from coming back, and a cloud tombstone (`deleted_at`) newer than the local entry removes it.
3. Reinstall / new device → sign in → full cloud restore.
4. First sign-in on device with existing local data → full local snapshot enqueued, then merge + push.

### Sign out, revoked logins and account switches

The sync link (`kairo.sync.link`, `src/cloud/sync/syncLink.js`) records whether this device's data belongs to an account. See `docs/engineering/SYNC_DESIGN.md` §1.

- **User taps Sign out:** Kairo first tries one upload. If changes are still queued, the alert says how many and defaults to Stay Signed In. On confirm, the Supabase session is cleared; **local journal cache and outbox wiped** (privacy on shared devices). Cloud copy preserved in Postgres.
- **Login revoked or expired** (password change, revoke from another device): supabase-js deletes the saved login and fires `SIGNED_OUT`. The device keeps its data and outbox, keeps queueing edits, and Account shows "Sign in again to keep syncing". Signing in as the same account resumes sync. Account also offers Sign out, through the same confirmation: it says how many changes would be deleted and that signing in again would upload them.
- **Offline with an expired token:** supabase-js keeps the saved login. The device stays linked and the app stays open.
- **A different account signs in** on a linked device: Kairo asks first (Cancel, Delete Entries, Add to This Account). Cancel is the default; nothing moves to the new account unless the user picks Add.

### Delete account

- RPC `delete_own_account()` removes `auth.users` row (cascade deletes all user tables). Only a signed-in user can call it (`20261207080000`).
- Supabase's advisors run against every migration in CI (`npm run check:advisors`). `20261207090000` pins `touch_changed_xid()`'s search_path, revokes EXECUTE on the signup trigger function `handle_new_user()` and drops pg_graphql, which Kairo doesn't use, so `/graphql/v1` shows nothing. At WARN or worse, the dashboard's database advisors should then list only the two reviewed exceptions in `scripts/advisor-exceptions.json` (inferred). Auth settings have advisors of their own, which this check doesn't run.

## Privacy & security

- Journal text transits over TLS; stored in your Supabase project (you control region & retention).
- Anon key is public by design; **RLS** enforces row isolation.
- No service-role key in the app.
- Metadata-only logs in app (`logger`) — never note bodies.

## Code map

| Path | Purpose |
|------|---------|
| `src/cloud/config.js` | Env + redirect URI |
| `src/cloud/supabase/client.js` | Supabase singleton |
| `src/cloud/auth/` | Auth service + `AuthProvider` |
| `src/cloud/sync/` | Outbox, push, pull, engine, status |
| `src/cloud/sync/cloudRead.js` | The only table reads sync makes, paged past the row cap |
| `src/data/sync/syncBridge.js` | Storage → outbox hooks |
| `src/data/sync/cloudPullApplier.js` | Pull → local storage |
| `src/features/account/screens/AccountScreen.jsx` | Account UI |

## Verification

After setup, run it with a test account of your own (the repository is public, so its password never goes in a file here):

```bash
KAIRO_SUPABASE_VERIFY_EMAIL=… KAIRO_SUPABASE_VERIFY_PASSWORD=… npm run verify:supabase
```

Checks: env vars, all 12 Kairo tables via PostgREST, RLS (anon sees no rows), email sign-in, and that a signed-out `delete_own_account` call is refused (`42501` once migration `20261207080000` is applied).

**CLI checks:**

```bash
npx supabase migration list --linked   # local === remote
npx supabase inspect db table-stats --linked
```

**Cursor MCP:** [`.cursor/mcp.json`](../.cursor/mcp.json) — complete OAuth in Settings → Tools & MCP if tools are missing.

## Apple & Google sign-in

App code is wired (`authService.js`, `AccountAuthForm`). Providers must be enabled in Supabase with OAuth credentials.

Redirect URI for all OAuth: **`kairo://auth/callback`** (matches `app.config.js` `scheme`).

### Google

1. [Google Cloud Console](https://console.cloud.google.com/) → APIs & Services → Credentials.
2. Create **Web application** OAuth client:
   - Authorized redirect URI: `https://zmdmfjneqxrromayqhzw.supabase.co/auth/v1/callback`
3. (Optional) Create **iOS** client with bundle ID `com.maxiguillermo.kairo`.
4. Supabase Dashboard → Auth → Google → enable, paste Web client ID + secret.
   - Client IDs field: `WEB_ID,IOS_ID` (Web first). Enable **Skip nonce check** for mobile.
5. Or add to `.env` and run `npm run configure:oauth` (see `.env.example`).

### Apple

**iOS (native — recommended):**

1. Apple Developer → Identifiers → App ID `com.maxiguillermo.kairo` → enable **Sign in with Apple**.
2. Supabase Dashboard → Auth → Apple → enable.
3. **Client IDs:** `com.maxiguillermo.kairo`. Kairo Dev uses the same bundle identifier, so it needs no other.
4. No OAuth secret needed for native-only iOS (`signInWithIdToken` via `expo-apple-authentication`).
5. `app.config.js` sets `ios.usesAppleSignIn: true`.

**Android (OAuth fallback):**

Uses browser OAuth when Apple provider is enabled. Requires Apple Services ID + secret in Supabase (same as web OAuth setup).

### Verify providers

```bash
npm run verify:supabase   # reports Apple/Google enabled status
npm run configure:oauth   # push credentials from .env via Management API
```

UI only shows Apple/Google buttons when the provider is enabled on your Supabase project (`/auth/v1/settings`).

## Auth providers status

| Provider | App support | Supabase config |
|----------|-------------|-----------------|
| **Email** | Ready | Enabled via `supabase/config.toml` |
| **Apple** | iOS native + Android OAuth | **Enabled** — `com.maxiguillermo.kairo`, `host.exp.Exponent` (run `npm run configure:oauth`) |
| **Google** | OAuth (all platforms) | Web client ID + secret in Dashboard |

## Testing

```bash
npm test                    # unit tests (outbox, existing storage)
npm run validate            # typecheck + lint + test
```

Configure test env with mock Supabase client in future CI jobs; storage tests remain local-only.

## App Store notes

- Declare account creation and cloud storage in App Privacy questionnaire.
- Update hosted `docs/PRIVACY.md` before release.
- Apple Sign In required if other third-party sign-in is offered.

See also: [`CLOUD_BACKUP_DESIGN.md`](./CLOUD_BACKUP_DESIGN.md), [`DATA_ARCHITECTURE.md`](./DATA_ARCHITECTURE.md), [`DEPLOYMENT.md`](./DEPLOYMENT.md).

# Network calls

Every network call the app can make, what it sends, when and why. Ship bar gate 4 asks for a privacy review of each, and CLAUDE.md allows no new one without it. `npm run check:network-calls` (`scripts/check-network-calls.mjs`, part of `npm run validate`) scans `src` for call sites. It fails when one has no row here, or when a row names a call the code no longer makes.

Kairo has no analytics, crash reporting, ads, remote config or over-the-air updates. Every call below goes to the Supabase project in `EXPO_PUBLIC_SUPABASE_URL` over HTTPS, and only when the build sets it; without it, sync and accounts are off and the app makes none of them. The exceptions are Sign in with Apple, which iOS runs, and pages a person opens in the browser. Calls with a session reach only that person's rows: row-level security is checked on every table and function (`npm run check:rls`, `docs/DECISIONS.md` § 22).

## Accounts

| Call | Code | Sends | When | Why, and the review |
|---|---|---|---|---|
| `fetch:auth/v1/settings` | `src/cloud/auth/authProviders.js` | The project's public anon key. No user data. | The sign-in screen opens, once per launch. | Learns whether Apple and Google sign-in are on, so only working buttons show. |
| `auth:signUp` | `src/cloud/auth/authService.js` | The email and password the person typed. | They create an account. | Supabase Auth keeps the email and a password hash. |
| `auth:signInWithPassword` | `src/cloud/auth/authService.js` | The email and password the person typed. | They sign in with email. | Returns a session. |
| `apple:signInAsync` | `src/cloud/auth/authService.js` | Nothing from the app: iOS shows Apple's sheet and talks to Apple. | They tap Sign in with Apple. | Apple returns an identity token, and on the first sign-in the name and email the person chose to share. |
| `auth:signInWithIdToken` | `src/cloud/auth/authService.js` | Apple's identity token and the sign-in's nonce. | Right after Apple's sheet. | Supabase checks the token with Apple and returns a session. |
| `auth:updateUser` | `src/cloud/auth/authService.js` | The full, given and family name Apple shared. | The first Apple sign-in, only when Apple gave a name. | Kept in the account's user metadata, since Apple shares the name only once. Nothing else is sent this way. |
| `auth:signInWithOAuth` | `src/cloud/auth/authService.js` | The provider (Google) and the app's redirect address. | They tap Sign in with Google. | Gets the address of the provider's sign-in page. |
| `browser:openAuthSessionAsync` | `src/cloud/auth/authService.js` | Nothing from the app: the system browser sheet loads Supabase, then Google. | Right after the call above. | The person signs in with Google in the browser, which hands back a one-time code. |
| `auth:exchangeCodeForSession` | `src/cloud/auth/oauthCallback.js` | That one-time code. | The browser hands it back. | Returns a session. |
| `auth:setSession` | `src/cloud/auth/oauthCallback.js` | The access and refresh tokens the redirect carried. | A redirect carries tokens instead of a code. | Sets the session and checks it with Supabase. |
| `auth:getSession` | `src/cloud/auth/authService.js` | The stored refresh token, only when the access token has expired. | A sync or a screen needs the session. | Renews the access token. |
| `auth:refreshSession` | `src/cloud/auth/authService.js` | The stored refresh token. | The database turned a sync's access token away as expired or not valid, at most once a sync (audit row 87). A phone whose clock runs behind sends a token the server has expired, since the auth client judges expiry by the phone's clock. | Renews the access token, as `getSession` does when the phone's clock says it has expired. |
| `auth:onAuthStateChange` | `src/cloud/auth/authService.js` | Nothing by itself. While the app is open, Supabase's client renews the access token with the refresh token before it expires. | Always, while signed in. | Keeps the session alive. |
| `auth:signOut` | `src/cloud/auth/authService.js` | The session. | They sign out. | Revokes the refresh token on the server. The phone's data is then wiped (`clearLocalUserDataOnLogout`). |
| `rpc:delete_own_account` | `src/cloud/auth/authService.js` | The session. | Account → Delete account, and once more with a new token if the database turned the first away (audit row 87). | Deletes the account and every row it owns. Signed-out callers are refused by its grant (audit row 55). |

## Sync

Each sync reads the person's rows changed since the last pull, in pages, and uploads what the phone changed. Clear All Data with an account also deletes the person's rows from every synced table except the settings (`wipeCloudUserJournalData`). Deleting the account deletes every row it owns, since each table's rows go with their user (`on delete cascade`).

| Call | Code | Sends | When | Why, and the review |
|---|---|---|---|---|
| `rpc:sync_watermark` | `src/cloud/sync/cloudRead.js` | The session. Returns one number. | Each pull. | How far the database's transactions have come, so a pull reads only what changed and misses no late commit (gate 8, `SYNC_DESIGN.md` §14). Names no row. |
| `rpc:remove_journal_notes` | `src/cloud/sync/cloudPush.js` | The session. | Sync journal notes is turned off on any phone. | Clears every note from the account's mood rows (decision 20). |
| `table:mood_entries` | `src/cloud/sync/cloudPull.js`, `cloudPush.js` | Per day: the date, the grade, when each part changed, and when the day was made, changed or deleted. The note and its time only while Sync journal notes is on; otherwise an empty note. | Each sync. | The mood timeline is the product. Notes leave the phone only by opt-in (`src/cloud/sync/notePolicy.js`, decision 20, audit row 47). |
| `table:habit_selections` | `cloudPull.js`, `cloudPush.js` | Per check-off: the date, the habit's id and when it changed. A cleared one is kept as a deleted row. | Each sync. | Habit ids come from the app's own list, not the person's words. |
| `table:tracked_habits` | `cloudPull.js`, `cloudPush.js` | The ids of the habits shown, and when each was switched. | Each sync. | As above. |
| `table:goals` | `cloudPull.js`, `cloudPush.js` | Each goal's fields: title, type, category, color, target, unit, frequency, reminder time, milestones, notes, length and status, with when each part changed. A deleted goal is kept as a deleted row with its fields. | Each sync. | A goal's title, milestones and notes are the person's words. They sync without the journal notes switch, which covers mood notes only (CLAUDE.md). |
| `table:goal_progress` | `cloudPull.js`, `cloudPush.js` | Per goal and day: the logged value, its note and its times. | Each sync. | The progress note syncs like goal notes, above. |
| `table:reminder_items` | `cloudPull.js`, `cloudPush.js` | Per reminder: its date, title, whether it's done, its time of day, its place in the day, and when each changed. A deleted one is kept as a deleted row. | Each sync. | Reminder titles are the person's words and sync with reminders (CLAUDE.md). |
| `table:setting_items` | `cloudPull.js`, `cloudPush.js` | Each shared setting's value and when it changed, such as the appearance and the Sync journal notes choice. | Each sync. | Device-only settings never leave the phone (audit row 47). |
| `table:tasks_records` | `cloudPull.js`, `cloudPush.js` | The older reminders record (tasks, lists, tags and repeats) as one row. | Each sync. | Nothing in the app writes it now; it syncs what an older version left. |
| `table:insights_reflection_timing` | `cloudPull.js`, `cloudPush.js` | When insights were last shown and reflected on. | Each sync. | Timing only, no content. |
| `table:task_day_items` | `src/cloud/sync/wipeCloudUserJournalData.js` | The session. Deletes only. | Clear All Data with an account. | An older table no version writes now; the wipe still clears it. |

## Leaving the app

| Call | Code | Sends | When | Why, and the review |
|---|---|---|---|---|
| `link:openURL` | `src/lib/utils/openExternalUrl.js` | Nothing from the app: the browser opens the page. | The person taps a link, such as the privacy policy, the terms or the source code (`src/constants/legal.js`). | The page's site sees the visit, as with any link. |

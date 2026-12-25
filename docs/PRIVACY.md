# Kairo Privacy Policy

**Last updated:** 2026-12-24  
**Applies to:** Kairo mobile app (iOS / Android), version 0.6.x and later unless superseded.

## Summary

Kairo is **local-first**. Your mood entries, journal notes, habits, goals, and reminders are stored **on your device** by default.

**Optional cloud sync:** If you sign in (Settings → Account), your mood grades, habits, goals (including progress notes) and reminders are stored in **Kairo's Supabase project** (Postgres with row-level security). **Journal notes stay on your device** unless you turn on **Sync journal notes** in Account. The choice applies to every device signed in to your account. Turning it off removes them from the cloud, and each device keeps the notes it has. Sign-out clears this device; cloud data remains until you delete your account, and notes that were never synced are deleted with the device copy.

Kairo **does not**:

- Require an account for core journaling
- Sell your data or use third-party advertising SDKs in the foundation product
- Send push notifications or read your contacts, location, or microphone (foundation release)
- Read your photo library. A photo you add to a day comes through the iPhone's own photo picker, so Kairo receives only that photo. Kairo keeps a copy **on this device only**: it is never synced or uploaded, even when you are signed in

## Kairo for iPhone (the native app)

The native iPhone app sends nothing anywhere. It has no account and no sync yet, and makes no network calls.

- **Days, notes, habits, reminders and photos** stay in the app's own storage on your iPhone. Photos come through the iPhone's photo picker, so Kairo receives only the ones you choose, and keeps copies on this iPhone only.
- **Steps.** If you turn on the Steps habit, Kairo asks to *read* your step count from the Health app. It reads the count for the day it shows, compares it with your goal, and keeps nothing: no step count is stored, synced or sent. Kairo never writes to Health. You can turn it off in Settings → Health → Data Access & Devices.
- **Evening Reminder.** Off unless you turn it on. Your iPhone then shows one question in the evening on days you have not logged. The iPhone schedules it itself: no server is involved, and it never shows a mood or a note.
- **Widgets.** The app writes this month's colors and today's grade to a file the Kairo widgets read, inside a folder only Kairo and its widgets can open.
- **Sealed while locked.** Kairo's files use iOS Data Protection: they can't be read while your iPhone is locked, except the small widget file, so the Lock Screen widget can draw.
- **Lock with Face ID.** If you turn it on in Settings, Kairo asks for Face ID, Touch ID or your passcode each time you come back to it, and the app switcher shows none of your days. iOS does the check; Kairo never sees your face or passcode.
- **Safety copy.** Kairo keeps a second copy of its own file beside it on this iPhone, in case the first is damaged. Deleting a day or clearing all data removes that copy too.
- **Export My Data.** Settings → Export My Data saves a file of your days, habits, reminders and goals wherever you choose. Kairo keeps no copy and sends it nowhere. Photos are not in it.
- **Delete.** Settings → Clear All Data removes every day, reminder, habit check-off and photo from Kairo on this iPhone. Deleting the app removes everything.

## Data we process

| Data | Where it lives | Purpose |
|------|----------------|---------|
| Mood grades, notes, goals, habits, reminders | On-device storage (SQLite + AsyncStorage) | Core app functionality |
| A photo you add to a day | On-device files only (`Documents/day-photos`), never synced | Remembering the day |
| Appearance and extension toggles | On-device settings | Your preferences |
| Same domains (when signed in) | Supabase Postgres in your configured project | Cloud backup & multi-device sync |
| Account: email address, the name Sign in with Apple shares, account id (when signed in) | Supabase Auth in the same project | Signing in, and keeping your data to your account |

When cloud sync is enabled, synced data transits over TLS to Supabase. It is not end-to-end encrypted. The app uses the public anon/publishable key with **row-level security** — users cannot access other accounts' data.

## Data we do not collect

- No analytics identifiers shipped for ads
- No crash reporting SDK in the open-source foundation slice (verify your release build before store submission)
- No Kairo-operated ad network or data broker

## Your choices

- **Delete all data:** Settings → **Clear All Data** permanently removes mood, habit, goal, and reminder data and the photos on your days from this device. When you're signed in, it removes them from the cloud too, as its confirmation says; your account and settings stay (settings on the device may remain until you clear app storage or reinstall).
- **Sign out:** Kairo first tries to upload pending changes and warns if any remain. It then clears this device; the cloud copy is preserved. Journal notes that weren't synced are deleted, so export first to keep them. Photos on your days stay on the device: they were never in the cloud, so nothing could bring them back.
- **Delete account:** Settings → Account → **Delete account** removes your Supabase auth user and all cloud rows (when cloud sync is configured), and the photos on your days from this device.
- **Uninstall:** Removing the app deletes local app storage subject to platform behavior.
- **Device backup:** iOS iCloud / Android backup may copy app data according to OS rules — that is outside Kairo’s control.

## Children

Kairo is not directed at children under 13. Do not use the app if you are under the age required by your jurisdiction without guardian consent.

## Changes

We may update this policy when the product changes. The in-app version string and repository changelog document engineering releases.

## Contact

Open a GitHub issue on the Kairo repository or use the **Support** link in Settings (when configured for your build).

**Note for maintainers:** Host this document at a stable HTTPS URL for App Store Connect and Google Play “Privacy policy” fields before submission.

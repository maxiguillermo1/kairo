# Privacy review: accounts and sync

Written 2026-12-28, before any network code is in the app. The app makes no network call today and its privacy manifest says so. That stays true until this is approved and a build with it is made.

| Request | Sends | When | Why |
|---|---|---|---|
| Sign in | What Apple or Google returns: an id and an email, which Apple may hide | The person taps a sign-in button | To know whose history it is |
| Join | A random device number and its public key | After sign-in | To approve and revoke devices |
| Set keys | The account key, sealed to the recovery key | Once, after the person typed that key back | To recover without support staff being able to |
| Prove | A word made from the account key that says nothing of it | After unlocking | So a password alone opens nothing |
| Push | Sealed changes, each with a name made with a secret key | After a save, at launch, on reconnect | To keep the history |
| Pull | The last number read, and the chain's value there comes back | Same | To bring other devices' changes |
| Clear, revoke, delete | A random name signed with the account key, a device number, or nothing | The person asks | To do it |

- **Never sent**: photos, notes without consent, anything readable about a day, location, contacts, analytics, or an advertising id.
- **Kept**: until the person clears or deletes. After deletion only the account's random number stays, to remove it again from a restored backup.
- **Before launch**: the privacy policy, the privacy manifest and the App Store answers change with the build that first makes a call. Whether Kairo falls under the FTC's Health Breach Notification Rule needs a lawyer (`docs/engineering/NOTES_ENCRYPTION.md`).

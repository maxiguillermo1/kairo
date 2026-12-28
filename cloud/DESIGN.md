# How it works

## Where an entry lives, before and after

Today a day is a row in `kairo.db` on the phone (`mood_entries`, and `removed_days` when it was removed). It is nowhere else, except in an export the person made and in the phone's own backup.

```mermaid
flowchart LR
  P[Kairo's store on the phone] -->|days as they are now, less what is confirmed| S[sealed on the phone]
  S -->|numbered change, unreadable| L[(account's log)]
  L -->|changes after my number| O[another phone: opened, then merged by Kairo's core]
  K[account key] -.sealed to a recovery key.-> L
  K -.sealed to each approved device.-> L
```

## The five choices

1. **The server keeps a numbered log and merges nothing.** It cannot read Kairo's changes, so it cannot merge them. The merge is one function in Kairo's core, by part and by time. Each write locks its account's row, so numbers follow the order of commits and a reader cannot skip one that lands late.
2. **What waits is worked out, never written down.** It is what the store holds, less what the server confirmed. There is no queue to lose in a crash or to outlive a clear.
3. **A clear is counted inside the clear's own transaction.** The account has a generation. A clear moves it on by one, under a name of its own, so asking again after a lost answer clears nothing more. A device from before the clear puts its unsent changes aside and starts an empty history. They go back only when the person says so.
4. **Keys.** The account key is made on the first device. The server holds it sealed to a recovery key, and to each device the person approved (HPKE, RFC 9180). The first key set stands. A signed-in device without the key is locked, and is never given a new key.
5. **A server function starts by proving who calls and from which device.** No function takes an owner. Tables are in a schema the API does not serve. Session and device are looked up on every call, so signing out and revoking work at once and not when the token runs out.

## What can be learned by someone who can read the database

The email a person signed in with, how many changes they made and when, their sizes in steps of 256 bytes, how many devices they have, and when the account was cleared. Not a mood, a note, a date or a time in a day.

They could also withhold the newest changes or put back an old state. A device that had seen more notices that and offers its own again. A new device cannot notice.

## Fields

| Field | Policy | Merge | On removal |
|---|---|---|---|
| Day, mood, when set | Sealed, account | Later time, then larger value | Removal travels with its time |
| Note, when set | Sealed, only with consent | Later time, on its own | Goes with the day |
| Habits, reminders, goals, preferences | **Not built** | Rules exist in the core's import | |
| Photos, thumbnails | Never leave the phone (decision 24) | | |
| Notification ids, Face ID, permissions | This device only | | |
| Year map, patterns, pages of a day | Worked out on each device | | |

## Not done, and each one blocks a release

- Sign in with Apple and Google. The journeys use an email and a password on the disposable server.
- Any screen, the Keychain, background sync, and the app itself. No Swift was written.
- Taking consent for notes back: older sealed notes stay in the log.
- A new key after a device is revoked. A revoked device is refused by the server; it keeps what it already had.
- The log is never shortened, so an account that edits for years grows without end.
- Habits, reminders and goals; photos as a separate opt-in.
- Backups of the server and a rehearsed restore with deletions put back. `deleted_accounts` is written and nothing reads it yet.
- Telling Apple to revoke a token when an account is deleted.

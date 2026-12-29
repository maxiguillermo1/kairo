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

## The choices

1. **The server keeps a numbered log and merges nothing.** It cannot read Kairo's changes, so it cannot merge them. The merge is one function in Kairo's core, by part and by time. Each write locks its account's row, so numbers follow the order of commits and a reader cannot skip one that lands late.
2. **What waits is worked out, never written down.** It is what the store holds, less what the server confirmed. There is no queue to lose in a crash or to outlive a clear.
3. **A clear names itself inside its own transaction,** at random, so a phone put back from a backup cannot use a name twice. The account has a generation, and a clear moves it on by one.
4. **A clear takes only what the person clearing had seen.** Days another phone had saved meanwhile are put aside on the phone that cleared. Days a phone never sent are put aside there. They go back only when the person says so. A later Clear All Data takes what was put aside too.
5. **A clear is signed with the account's key.** The server's word is not enough to empty a phone.
6. **Every change is chained to the one before it.** A phone that read a history notices when the server has another under the same number, reads it from the start, and offers what it has again.
7. **Keys.** The account key is made on the first device. The server holds it sealed to a recovery key, and to each device the person approved (HPKE, RFC 9180). The first key set stands. A signed-in device without the key is locked, and is never given a new key.
8. **Approving is checked both ways.** The trusted phone compares a code to be sure whose key it seals to. The new phone is told a code only the real account key can make, so a key the server made up is thrown away.
9. **A password alone opens nothing.** A device has to show it holds the key before it may read, write, clear, approve or revoke. A person who lost every key can still delete the account.
10. **Every call is judged after its turn comes.** The account's row is locked first, and session, device and proof are looked up after, so a call that waited behind a revoke is refused.

An independent review broke the first version of 3, 4, 5, 6, 8, 9 and 10 on 2026-12-28. Its reproductions are `kairo/tests/review.rs`.

## What can be learned by someone who can read the database

The email a person signed in with, how many changes they made and when, their sizes in steps of 256 bytes, how many devices they have, and when the account was cleared. Not a mood, a note, a date or a time in a day.

What someone who controls the server can still do: refuse to answer, hold back the newest changes, or leave changes out for a new phone that never read them. A phone that did read them notices and puts them back. They cannot make a phone take a key, a day or a clear that is not the person's.

Someone with the password alone can delete the account, since a person without their keys must be able to. What is on the phones stays there.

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
- A server put back from before a clear: phones refuse it and keep their days, and nothing yet leads them on from there.
- The log is never shortened, so an account that edits for years grows without end.
- Habits, reminders and goals; photos as a separate opt-in.
- Backups of the server and a rehearsed restore with deletions put back. `deleted_accounts` is written and nothing reads it yet.
- Telling Apple to revoke a token when an account is deleted.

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
7. **Keys.** The account key is made on the first device. Where some of a product is open and may be there before any key, only a device that is settled on the account may make it: the first one there, or any after a week. The server holds it sealed to a recovery key, and to each device the person approved (HPKE, RFC 9180). The first key set stands. A signed-in device without the key is locked, and is never given a new key.
8. **Approving is checked both ways.** The trusted phone compares a code to be sure whose key it seals to. The new phone is told a code only the real account key can make, so a key the server made up is thrown away.
9. **A password alone opens nothing.** A device has to show it holds the key before it may read, write, clear, approve or revoke. Between a revoke and the new key that answers it the old key shows nothing, since the revoked phone knows it: then only the recovery key lets a device in. A device's place on the account is held by a word only that device can make, so knowing its number does not take it. A person who lost every key can still delete the account.
10. **Every call is judged after its turn comes.** The account's row is locked first, and session, device and proof are looked up after, so a call that waited behind a revoke is refused.
11. **The history can be written out again, and then the old log is gone.** A trusted phone that has read everything sends it whole under the next generation, and the server puts it in the log's place in one step. Four things are this one step:
    - **A phone is revoked.** The server refuses it at once. The next trusted phone to sync makes a new key before it sends anything, and gives it to every phone that keeps its place and to the recovery key the person already has.
    - **The person no longer agrees to have notes here.** The log is written out without them. A phone that has not heard yet is a generation behind, so what it still means to send is refused.
    - **The log has grown** past twice what it says, and 500 more.
    - **The server is behind,** put back from a backup. The phone first reads what the restored server holds, since another phone may have sent to it since. Then it writes out what both have under a new key and gives back the signed steps the server lost. If it knows of a clear that the server does not, what it reads is put aside and does not go back in.
12. **Deleting at once takes a trusted phone.** Anyone else who can sign in sets a day a week ahead. Every trusted phone is told and can stop it, and asking again does not move the day. A person who lost everything is still deleted. Apple allows a check of who is asking, and a delay when the person is told how long (App Review 5.1.1(v), read 2026-12-28).
13. **A ledger is kept apart from the backups.** It holds deletions asked for, kept and done, revocations and steps, and no content. A restored backup is opened only after the ledger has been laid over it in the order things happened (`vault_private.replay`). An account whose part fails is closed and named, and stops nobody else's.
14. **A product says which of it is private.** Kairo: all of it. Course Hub: a student's own words and files. What is not private comes back with signing in alone, and a device that is not unlocked can read and add only that.
15. **A choice about notes has a time, and the later one holds.** It is sealed for the one step it goes with, so an older yes cannot be used again by a phone that was away, a lost answer, or the server.
16. **Two histories that parted are told apart by their steps.** A phone and the server compare the steps each took and find the last one they share. From there the server's steps are followed, each checked, or the server is brought forward.
17. **What stays on the phone is counted as only there.** A note the person keeps off the server is in what is put aside, and taking the copy away says it would be lost.
18. **A change from a newer version of the app stops nothing.** It is passed over, said, and read once the app can.

Two independent reviews broke earlier versions on 2026-12-28. The first found faults in 3, 4, 5, 6, 8, 9 and 10. The second read `86468cc` and broke it in 27 of 33 tries, most of them in 9, 11 and 13; 15 to 18 are what came of it. Their reproductions stay as tests: `review.rs`, `review2.rs`, `two_kinds.rs` and `choices.rs`. The fixes to the second have been checked by their author and by no one else.

## What can be learned by someone who can read the database

The email a person signed in with, how many changes they made and when, their sizes in steps of 256 bytes, how many devices they have, and when a history was cleared or written out again. Of Kairo, not a mood, a note, a date or a time in a day. Of Course Hub, which questions were answered and how, and not a student's own words.

What someone who controls the server can still do: refuse to answer, hold back the newest changes, or leave changes out for a new phone that never read them. A phone that did read them notices and puts them back. They cannot make a phone take a key, a day, a clear or a choice about notes that is not the person's. Course Hub's open results they could change.

**A revoked phone and someone inside the server, together,** can do more than either alone. The phone knew the old key, so together they could sign a step with it. Alone, the phone is refused and the server has no key. What was on a phone when it was lost is still on it.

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
- Habits, reminders and goals; photos as a separate opt-in.
- The service around it: running `delete_due` on a schedule, copying the ledger out as it is written, an email when a deletion is asked for, monitoring, and a restore rehearsed on a real backup. The replay is tested on rows taken out and put back.
- Telling Apple to revoke a token when an account is deleted.
- Notes taken back stay in the service's own backups, sealed, until those expire.
- Course Hub's exam sittings, lab results, drafts and written answers. Its answers and resets travel; the split is tested with a made-up product.
- A review of the fixes to the second one, by someone who did not write them, and one by a security professional.
- With notes kept off the server, a note written after another phone removed its day stays on the phone it was written on, and the other phone does not show the day. Telling it would say that there is a note.

## What it costs

Measured in the lab: ten years of days with notes of a hundred letters take 2.0 MB in the log. The rest is an estimate and not a measurement, from the prices on supabase.com/pricing on 2026-12-28, for both products together: two live projects and two for testing on one Pro plan.

| People using it each month | A month | With recovery to any minute, 7 days back |
|---|---|---|
| 100 | about $55 | about $265 |
| 1,000 | about $55 | about $265 |
| 10,000 | about $155 | about $355 |

- $25 is the plan with one small server, and $10 each for three more. At 10,000 the two live servers are guessed to need the $60 size. Recovery to any minute is $100 a project, and assumes the $15 size at least.
- 10,000 people for ten years would be about 20 GB for Kairo, $1.50 a month over what is included. Sign-ins and traffic stay inside what the plan includes at every size here.
- Not in it: the Apple Developer membership, email, monitoring, and anyone's time.

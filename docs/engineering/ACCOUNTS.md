# Accounts and sync for native Kairo (1.1)

> A record from when this repo also held the React Native app. That app was removed on 2026-12-26 (`DECISIONS.md` § 30). Paths under `src/`, `scripts/` and `npm` commands named here are in its last commit, `1a1ac8e`: read one with `git show 1a1ac8e:<path>`.

1.0 ships with everything on the phone and no account (Maxi, 2026-12-13). This is the plan for 1.1. Written 2026-12-13. Read `NOTES_ENCRYPTION.md` first; this builds on it.

## What a person sees

There is no sign-up screen. Settings has one switch, **Keep My Days on All My Devices**. Turning it on opens one sheet with two buttons, **Sign in with Apple** and **Continue with Google**. The account is made by that tap. Kairo keeps working offline the whole time: sync is a background merge, never a gate in front of the app. Turning the switch off keeps everything on the phone. **Delete Account** sits under it and removes every row the account has in the cloud (App Review 5.1.1(v) requires it in the app).

## Which ways in, and why

| Way in | In 1.1 | Why |
|---|---|---|
| Sign in with Apple | Yes, first | Native sheet, Face ID, no password. It hides the email if the person wants. If Kairo offers Google, App Review 4.8 needs an equivalent login that limits data to name and email and keeps email private, and Apple's reviewers name Sign in with Apple as meeting it (Apple developer forums, rejection texts under 4.8). |
| Google | Yes | People on Android or the web later, and people who live in Google. Native ID token, no web view. |
| Passkey | Later | Supabase Auth's passkeys are a beta from May 28, 2026, and its docs call the API experimental and liable to change. Added once that settles, as "Add a passkey" on an account. |
| Phone number | No | It needs an SMS provider and a bill that bots can run up (SMS pumping: fake OTP requests to numbers that pay the attacker; Twilio's own docs). A text code is also the weakest of the four against SIM swap (inferred). Nothing it gives a person here is missing from the other two. |

## The database

The React Native app's Supabase schema already syncs part by part, each part with its own time, newest wins, enforced by triggers and checked by 137 planted row-level security holes and the two-phone properties (`SHIP_BAR.md` gates 1 and 4, `SYNC_DESIGN.md`). Native sync reuses those rules in the Rust core, so the merge is one tested function on the phone and one trigger on the server, the same rule on both.

The one new decision: **end-to-end encryption of what a day says.** The proposal is that a note, a reminder's words and a goal's title are sealed on the phone with a key the server never sees, so Kairo cannot read them. The times, grades, ids and check-offs stay readable to the server, because the merge triggers compare times. That is the line Day One draws too: dates are not end-to-end encrypted (`NOTES_ENCRYPTION.md`).

- **The key.** 256 random bits made on the first phone, kept in iCloud Keychain as a synchronizable item, so the person's other Apple devices get it with no step. Sealing is AES-256-GCM (CryptoKit), each field with its own nonce and the row's id and part bound in as additional data, so a sealed note can't be moved to another day.
- **Recovery.** Shown once as a recovery key, and again in Settings behind Face ID. A person who loses every device and their iCloud Keychain, and the recovery key, loses the words. The grades and the color map still come back.
- **What it costs.** A server-side search or a server-made summary of notes becomes impossible, by design. Mixed clients: the React Native app would need the same sealing before both could sync one account, so native sync ships against a new schema version and the React Native app stays local or retires.

## Open choice for Maxi

Seal notes, reminder words and goal titles end to end (recommended), or sync them as plain text behind row-level security, as the React Native app does today.

## Order of work

1. Core: the sync rules as pure functions with properties, against the existing schema's semantics. No network.
2. Sign in with Apple and Google on the phone, against a local Supabase in CI.
3. Sealing, with a planted break per field (wrong key, moved row, swapped part) that must fail to open.
4. Delete Account, checked against the local Supabase.
5. Maxi deploys the migrations himself.

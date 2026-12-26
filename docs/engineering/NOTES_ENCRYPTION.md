# Should synced journal notes be end-to-end encrypted before 1.0?

> A record from when this repo also held the React Native app. That app was removed on 2026-12-26 (`DECISIONS.md` § 30). Paths under `src/`, `scripts/` and `npm` commands named here are in its last commit, `1a1ac8e`: read one with `git show 1a1ac8e:<path>`.

Gate 4 asks it (`SHIP_BAR.md`, order of work 5). This brief sets out what Kairo does today, what the closest apps and the rules say, what it would cost, and three choices. The choice is Maxi's. It changes what a person must keep safe and what Kairo can recover for them, and no test settles that. Written 2026-12-07.

## What Kairo does today

- A day's note leaves the phone only while the person has turned on Account → Sync journal notes. It is off by default and is one choice for the account. Turning it off removes every note from the cloud (`docs/DECISIONS.md` § 20, `src/cloud/sync/notePolicy.js`, `supabase/migrations/20261207070000_mood_note_time.sql`).
- When it is on, the note sits in Supabase as plain text (`mood_entries.note`). Supabase encrypts it in transit with TLS and at rest with AES-256 (Supabase's security page). Row-level security keeps each account to its own rows, and each of 137 planted holes is caught (measured in CI at `1f9350f`, gate 4).
- None of that stops someone who can read the database itself, such as a Supabase operator, a leaked service key or a breach of the project (inferred).
- For a signed-in person, mood grades and their times sync whatever the switch says. The color map's data leaves the phone even when notes don't.

## What the closest apps do

- **Day One** encrypts journals created after version 4.2 end-to-end by default. The key lives on the device and can be backed up to iCloud. If the key is lost with no backup, Day One cannot recover the entries. Entry dates and journal names are not end-to-end encrypted. (Day One's End-to-End Encryption FAQ, Keeping Your Day One Encryption Key Safe, and its post End-to-End Encryption for Day One Sync.)
- **Apple Journal** stores entries end-to-end encrypted in iCloud when the account has two-factor authentication and a passcode, so Apple can't read them. (Apple, Journaling Suggestions & Privacy.)

Both keep journal text out of their own reach by default. Kairo would be the one that can read it.

## What the rules say

Not legal advice. A lawyer should confirm how these apply to Kairo before launch.

- **GDPR** names encryption as a security measure (Article 32(1)(a)). After a breach, the controller need not tell the people affected if the data was rendered unintelligible to anyone without access, "such as encryption" (Article 34(3)(a)). Notice to the regulator is a separate risk test (Article 33).
- **FTC Health Breach Notification Rule** covers most health apps outside HIPAA. Its 2024 amendments took effect on July 29, 2024. A breach of *unsecured* identifiable health information obliges notice to the people affected, the FTC and sometimes the media. Information encrypted to HHS's specification counts as secured (16 CFR part 318, and footnote 13 of the FTC's final rule). Whether Kairo is a vendor of personal health records is a legal question. Kairo's privacy manifest already declares Health data, as a working guess until Maxi decides (`app.config.js`, and the ship bar's open questions).
- **App Review Guidelines** ask for a privacy policy, consent and minimal collection (5.1.1), and appropriate security measures (1.6). Health data may not be used for advertising (5.1.3). Personal health information may not be stored in iCloud (5.1.3(ii)). No guideline requires end-to-end encryption (read through 5.6 on 2026-12-07).

So encryption doesn't change what Kairo may do. It changes what a breach of the database costs the people in it, and what Kairo would owe them afterwards.

If mood counts as health data, moving notes into CloudKit would likely run into 5.1.3(ii). iCloud is no way around this choice (inferred).

## What it would cost Kairo

- **The primitives are already dependencies.** `expo-crypto` 58.0.9 has AES-GCM (`AESEncryptionKey`, `aesEncryptAsync`, `aesDecryptAsync`). `expo-secure-store` 58.0.3 keeps a key in the Keychain. Both are direct dependencies (read in `package.json` and `node_modules`).
- **The server never reads the text.** The note keeps its own time, `note_at_ms`. The keep-newer trigger compares times and copies values without reading them (`20261207070000_mood_note_time.sql`). Ciphertext can replace the text in `note`, and row-level security and the planted-bug suite keep working on the times (inferred from the migration).
- **The grade could be covered too.** The server treats `mood` the same way. It copies the value and compares it for equality, with no check on its contents (read in the migrations). Encrypting notes alone leaves the grades readable, so if grades count as Health data, a breach would still expose health information. Encrypting the grade costs little beyond the note's work (guess). One side effect is that a fresh nonce makes an unchanged value look changed, so a no-op save would rewrite the row (inferred from the trigger's equality check).
- **The key is the hard part.** `expo-secure-store` sets only an item's accessibility (`kSecAttrAccessible`), and defaults to `WhenUnlocked`. Its iOS source has no synchronizable flag, so a key it stores never syncs through iCloud Keychain (read in `SecureStoreModule.swift`). Apple's Platform Security guide says keychain items move to a new device only through a backup with a password set. Developers report that an iCloud Backup restored to a different phone drops them (Apple Developer Forums threads 93373 and 106493, reported). So most people setting up a new phone would arrive without the key (inferred). There are three usual answers.
  1. A recovery key the person writes down and types on a new phone. This is Day One's model.
  2. The key wrapped with a passphrase and stored in the cloud. That is one more thing to remember, and the server must rate-limit guesses.
  3. A small native module for a synchronizable Keychain item. That ties note sync to iCloud Keychain being on. The key is not health information, so 5.1.3(ii) should not bar it (inferred).
- **Losing the key loses only the cloud copy.** Every phone keeps its notes in its own SQLite `mood_entries` table (`src/data/DATA_CONTRACT.md`). A lost key strands the cloud copy, and a new phone without the key can't read notes it never held. That is the price the person pays, and the app must say so before they turn sync on.
- **Existing notes** already in the cloud would be re-uploaded encrypted and the plain copies removed, the way turning the switch off removes them today (design, not built).
- **Size of the work (guess).** The cipher and storage path is small. Key setup, recovery, a second phone, and the copy that explains them are most of it. They need a device to check.

## Three choices

| | A. Ship as is | B. Encrypt notes end-to-end | C. Keep notes on the phone |
|---|---|---|---|
| Who can read a synced note | The person, and anyone with database access | Only the person's phones | Only that phone |
| A new phone gets old notes | Yes, after sign-in | Yes, with the recovery key | No. Moods and the color map still sync |
| What a database breach exposes | Note text, grades and times | Ciphertext and times, plus grades unless B covers them | Grades and times |
| Work before 1.0 | None | Cipher, key setup, recovery, copy, device checks | Remove the switch and empty cloud notes. Small (guess) |
| Fits "calm, minimal" | Yes | Adds a key to keep safe | Yes |

**Engineering read (Poteto), not the decision.** B matches what people expect of a journal on iOS. It takes notes, and the grades if it covers them, out of the breach path. Its key and recovery flow is real product work that needs a phone to check. C is the smallest change that removes notes from the risk, at the cost of notes on a second phone. A is defensible only with the switch off by default, which it is, and with the risk stated in the privacy policy.

## What would settle it

1. Maxi picks A, B or C. For B, also whether it covers the grade.
2. For A or B, a lawyer's read on whether Kairo is a vendor of personal health records under the FTC rule.
3. For B, the recovery model (1, 2 or 3 above), then a prototype on a device before the full build.

## Sources

Read on the web on 2026-12-07.

- Day One. End-to-End Encryption FAQ (dayoneapp.com/guides/day-one-sync/end-to-end-encryption-faq), Keeping Your Day One Encryption Key Safe (dayoneapp.com/guides/tips-and-tutorials/keeping-your-day-one-encryption-key-safe), and End-to-End Encryption for Day One Sync (dayoneapp.com/?p=1458).
- Apple. Journaling Suggestions & Privacy (apple.com/legal/privacy/data/en/journaling-suggestions), iCloud data security overview (support.apple.com/102651), Apple Platform Security on keybags, App Review Guidelines (developer.apple.com/app-store/review/guidelines), and Apple Developer Forums threads 93373 and 106493.
- Supabase. Security at Supabase (supabase.com/security).
- GDPR Articles 32 and 34 (legislation.gov.uk/eur/2016/679/article/34).
- FTC Health Breach Notification Rule, final rule of April 26, 2024 (ftc.gov/system/files/ftc_gov/pdf/hbnr_final_rule_04_25.pdf, Federal Register 2024-10855), and 16 CFR part 318 (ecfr.gov).
- Expo Crypto reference for SDK 58 (docs.expo.dev/versions/v58.0.0/sdk/crypto).

Read in the repo. `package.json`, `node_modules/expo-crypto/build/aes/index.d.ts`, `node_modules/expo-secure-store/ios/SecureStoreModule.swift`, `supabase/migrations/20260520100000_kairo_cloud_schema.sql`, `supabase/migrations/20261207070000_mood_note_time.sql` and `src/data/DATA_CONTRACT.md`.

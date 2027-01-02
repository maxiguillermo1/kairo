# Accounts and sync, in isolation

Nothing here is in the app, and nothing here is deployed. It is where decision 31 is built and proven with made-up people before any of it reaches a phone.

| Part | What it is |
|---|---|
| `supabase/` | The lab's own project: one migration, linked to nothing. The live project is `../supabase` and is not touched |
| `vault/` | Keys, sealing, and the exchange with the server. It knows no product |
| `kairo/` | What of Kairo travels (a day: grade, note, removal), and the tests: whole `journeys`, the faults three independent reviews found (`review` to `review3`), small `edges`, the `promises` about keys, notes, deletion and backups, a product of `two_kinds`, three models of random lives (`model`, and `choices` and `restores`, which put the server back from backups on the way), what happens `after_a_restore`, and a phone `kill`ed mid-sync |
| `gateway/` | A stand-in for Supabase's sign-in and API servers, for a machine that cannot run them |
| `lab.sh` | Starts a server, runs every journey, removes the server |
| `planted.py` | Puts one fault at a time into a copy and fails if the tests miss one |

`PRIVACY_REVIEW.md` says what would leave the phone, and `DESIGN.md` how it works and what is not done.

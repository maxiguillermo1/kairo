# Kairo

A calm place to keep how each day felt, and to see a year of it as color.

Kairo is a native iPhone app: Swift screens over a Rust core. Everything you enter stays on your phone.

## What it does

- A mood and a short note for each day.
- The year as a map of color, with month and week views and a journal.
- Habits, goals and reminders as quiet context for a day, and one photo a day that never leaves the phone.
- A safety copy of your data, and a rescue if the store is ever damaged.

## Build and check

| Purpose | Command |
|---|---|
| Every check, on any machine (on a Mac it also builds the app and runs the UI tests) | `bash native/scripts/verify.sh` |
| Put it on your iPhone (Mac with Xcode 26.4 or later) | `bash scripts/ios/phone.sh` |

## Where things are

| | |
|---|---|
| The app | `native/ios` (Swift), `native/crates` (Rust core and its Swift bindings) |
| The backend sign in and sync will use | `supabase/` |
| How to work here | `CLAUDE.md`, then `docs/engineering/PROGRESS.md` |
| The product's rules | `docs/AGENTS.md` |
| Decisions and why | `docs/DECISIONS.md` |
| Privacy policy and terms | `docs/PRIVACY.md`, `docs/TERMS.md` |

## License

See `LICENSE`.

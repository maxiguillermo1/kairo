# splinter

`splinter.sql` is Supabase's linter for Postgres, the queries behind the Security and Performance Advisors in Supabase's dashboard. `npm run check:advisors` (`scripts/check-supabase-advisors.mjs`) runs it against a local database with Kairo's migrations.

- Source: [github.com/supabase/splinter](https://github.com/supabase/splinter), commit `cc529aa9d3eeffd2e64576c7591e60b22abd205c` (2026-11-17), the head of `main` on 2026-12-07.
- The file is byte for byte that commit's `splinter.sql`, sha256 `e652eb2be316eaf44ad523e8b0e6e76bb4952942be86692811064d0b72402b46`. The check refuses to run if it changes.
- License: the PostgreSQL License, copyright Supabase. See `LICENSE` beside it.

Kairo runs this copy rather than `supabase db advisors` because the Supabase CLI 3.5.0 that CI pins embeds an older set of lints. It has none of the lints for tables shown through GraphQL or for `SECURITY DEFINER` functions the API roles can call (0026 to 0029), which this commit has (`docs/DECISIONS.md` § 22).

## Updating

1. Copy `splinter.sql` and `LICENSE` from a newer splinter commit.
2. Set `SPLINTER_COMMIT` and `SPLINTER_SHA256` in `scripts/check-supabase-advisors.mjs`, and the commit and hash above.
3. Run `npm run check:advisors` against a local Supabase (`DATABASE_URL` is `DB_URL` from `supabase status -o env`). Review each new finding: fix it in a migration, or add it to `scripts/advisor-exceptions.json` with a reason and a review date.

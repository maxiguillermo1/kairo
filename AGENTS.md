# AGENTS.md

Kairo's rules for any coding agent. They are the same rules for every agent and every person;
there is one copy of each.

- **`CLAUDE.md`** (this folder): commands, invariants and where things live. Read it first.
- **`docs/AGENTS.md`**: the product's constitution. Read the section for the area you touch.
- **`docs/engineering/NATIVE_REBUILD.md`**: the native iPhone app (`native/`), Swift over Rust.

## The one command

`bash native/scripts/verify.sh` runs every check native Kairo has: Rust format, Clippy with
warnings as errors, the tests with a floor on how many must run, and the palette, privacy-manifest,
entitlement, phone-script and bindings checks. On a Mac it also builds the app and runs every UI
test, and fails unless each declared test ran. CI's core job runs this same script. The React
Native app's gate is `npm run validate`.

A run that ran no tests, skipped a test that may not skip, or lost tests below the floor is a
failure, not a pass. Do not report a check as passing unless you ran it and read its result.

## How a change is made

Mechanical rules are enforced by the checks above, not by this file. What needs judgment:

1. **Before.** Read the code you will change and its callers. Name the source of truth for the
   data involved, the component you will reuse, what the change must do, how it can fail, and the
   check that will show it works.
2. **During.** Make the smallest change that does it. No speculative abstraction, no unrelated
   edits. A bug fix lands with a test that failed before it. A new check is shown to fail on a
   planted break.
3. **After.** Read your own diff. Run `verify.sh` (and `npm run validate` for the React Native app).
   For UI, look at the screens it changed. For anything performance-sensitive, measure before and
   after. Ask for an independent review of anything consequential, and fix what it finds or say
   why not.

Leave the code you touched at least as easy to understand as you found it.

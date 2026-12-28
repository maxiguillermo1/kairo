# Where Kairo stands

Read this first in a new session, then `CLAUDE.md`. It holds what is next and what waits on Maxi, and nothing else: what was done is in the commit history, and why is in `DECISIONS.md`.

## Decided by Maxi on 2026-12-26

- A TestFlight beta of Kairo as it is, on the phone only, comes before sign in and sync: five to ten people for about two weeks.
- One look in production. The classic look stays until Maxi has seen the quiet look on his iPhone and says to remove it.
- Prototype Mode is in Debug builds and the build `phone.sh` puts on his iPhone, and in no build testers get.
- No more launch-speed work unless a phone measures over the budget (`SHIP_BAR.md`).

## Waits on Maxi

1. On his iPhone, by hand: the quiet look and Prototype Mode (after `phone.sh`), VoiceOver (pick a mood, add a note, open a day from the year), the calendar's scroll and swipes on the Duo opened and closed, typing while the Duo is opened, closed and held half folded, and a safety copy brought back with made-up days. A Simulator cannot stand in for these.
2. The public name. The bare name "Kairo" is taken on the App Store, which needs each name to be unique; "Kairo: something" is possible (searched 2026-12-25; trademark registers not checked).
3. App Store Connect: make the app record. Then `BETA.md`, whose upload step is his.
4. Where the privacy policy will live. Settings links to GitHub today, and the page now describes the app as it is.
5. Whether the repository stays public, and whether commits should stop being signed.

## Next, in order

1. A commit on `main` that GitHub has verified in full: the push checks, then `gh workflow run native-nightly.yml` for every UI test and the audit. `python3 native/scripts/check_ci_evidence.py release --fetch maxiguillermo1/kairo --sha <commit>` says whether one is.
2. Prototype Mode's separation from the person's days, proven beyond its one UI test: widgets, the evening reminder, export and the safety copy while it is on.
3. The beta: the release bar's requirements for a first TestFlight build set apart from those for the App Store and for sync, then the two-week plan in `BETA.md`.
4. What Kairo gives a person on day three, from what the testers say, then one change.
5. Sign in and sync (decision 30), after the beta: his choices, the privacy review, the merge rules in the core, the transport in Swift, the screens.

## Not being worked on, and why

- Launch speed. The phone launches to a usable Today in 185 ms against a 1,000 ms limit. Three experiments in four days moved nothing a person could feel. It is reopened only if a phone measures over the limit.
- Old commits' marks on GitHub. The failed and cancelled runs were deleted on 2026-12-26 at Maxi's word.

The release bar, gate by gate, is `SHIP_BAR.md`.

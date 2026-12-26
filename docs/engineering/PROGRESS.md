# Where Kairo stands

Read this first in a new session, then `CLAUDE.md`. It holds what is next and what waits on Maxi, and nothing else: what was done is in the commit history, and why is in `DECISIONS.md`.

## Waits on Maxi

1. Which comes first: a TestFlight beta of Kairo as it is, on the phone only, or sign in. The review of 2026-12-26 and the release bar both point at the beta: gate 2 needs two weeks of real use, and nobody but Maxi has used Kairo.
2. The public name. The bare name "Kairo" is taken on the App Store, which needs each name to be unique; "Kairo: something" is possible (searched 2026-12-25; trademark registers not checked).
3. App Store Connect: make the app record, then run `testflight.sh` (`BETA.md`).
4. One look: whether the classic look is deleted now that the quiet look is the default, or kept as a choice in Settings.
5. Whether Prototype Mode ships to everyone in Settings or shows only in builds made for Maxi.
6. On a phone, by hand: VoiceOver (pick a mood, add a note, open a day from the year), and the calendar's scroll and swipes on the Duo, opened and closed. A Simulator cannot stand in for these.
7. Where the privacy policy will live. Settings links to GitHub today.
8. Whether the repository stays public, and whether commits should stop being signed.
9. For sign in, before any code: how a person signs in, and whether journal notes are encrypted end to end (`NOTES_ENCRYPTION.md`).

## Next, in order

1. What Kairo gives a person on day three, before there is a year to look at. This is a product question first: answers from five to ten beta testers (`BETA.md` has the three questions), then one change.
2. One design identity (waits on item 4 above): the quiet look as the look, with whatever it replaces removed in the same change.
3. Prototype Mode: seen on a phone by Maxi, then goals and reminders for the made-up person.
4. Sign in and sync (decision 30), after the beta is out unless Maxi says otherwise: his choices, the privacy review, the merge rules in the core with the two-phone properties ported from `1a1ac8e`, the transport in Swift, the screens.
5. A UI test for each screen's scroll and swipe, since the calendar froze once with no test touching it.

## Not being worked on, and why

- Launch speed. The phone launches to a usable Today in 185 ms against a 1,000 ms limit. Three experiments in four days moved nothing a person could feel. It is reopened only if a phone measures over the limit.
- Old commits' marks on GitHub. The failed and cancelled runs were deleted on 2026-12-26 at Maxi's word.

The release bar, gate by gate, is `SHIP_BAR.md`.

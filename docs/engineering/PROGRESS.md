# Progress and roadmap, native Kairo

Read this first in a new session, then `NATIVE_REBUILD.md` for detail. Newest entry first. Update it in the same push as the work.

## Only Maxi can do these

1. App Store Connect: make the app record, then run `testflight.sh` (`BETA.md` has the steps).
2. Choose the public name. "Kairo" is already used by at least three apps on the App Store (searched 2026-12-24).
3. Say where the privacy policy will live. Settings links to GitHub today.
4. Try VoiceOver on the phone: pick a mood, add a note, open a day from the year.
5. Decide whether the repository stays public.

## Next, in order

1. A finger on every screen: the calendar was frozen and no test touched it. Drive scroll, swipe and fold on each.
2. The first 60 seconds: from the welcome to a first mood with nothing in the way.
3. Data safety on the native store: kill during a write, a full disk, a damaged file, an old schema. The audit of what is already tested comes first.
4. Split `Timeline` in small steps, every test unchanged.
5. Payments: a proposal with numbers. Nothing is built without Maxi's yes.
6. Encrypted sync for 1.1: Maxi's choice in `NOTES_ENCRYPTION.md` comes before any code.

## Release readiness, by gate

| Gate | State | Evidence |
|---|---|---|
| 1 No data loss | Partly | Core tests; sync is not in 1.0; an iPhone backup restore is not tried on a phone |
| 2 Stability | No data | Needs two weeks of TestFlight |
| 3 Speed | Passes on Maxi's phone | Median 193 ms over five launches at `df3113c` (172 to 390), limit 1,000. Not measured on an iPhone 13 |
| 4 Privacy | Passes for 1.0 | No network calls; manifest checked in each build |
| 5 Accessibility | Partly | Apple's audit passes on 15 screens in the Simulator; nobody has used VoiceOver on a phone |
| 6 Release | Partly | One command written; never uploaded |
| 7 Platform | Passes | iOS 26 SDK, no compiler warnings |
| 8 Scale | Not in 1.0 | 1.0 has no server |

## Log

- **2026-12-24** The calendar was frozen under a finger: SwiftUI's press-and-drag took every touch. Found by Maxi on his Duo, reproduced on an iPhone and an iPad by `CalendarTouchTests` at `bfcc1b9`, and read with UIKit's recognizers since. Swiping sideways now turns the year, month or week.
- **2026-12-24** A welcome for a new Kairo and one evening question, off until turned on (decision 26). 46 UI tests passed at `df3113c`, one of them tapping a real banner.

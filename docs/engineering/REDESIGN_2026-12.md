# The 2026-12 redesign: three directions and the choice

> A record from when this repo also held the React Native app. That app was removed on 2026-12-26 (`DECISIONS.md` § 30). Paths under `src/`, `scripts/` and `npm` commands named here are in its last commit, `1a1ac8e`: read one with `git show 1a1ac8e:<path>`.

Rendered from commit `a384a93` in CI's iPhone Simulator, same demo year, light and dark. A Debug
build launched with `-KairoLook native`, `glass` or `signature` draws one.

## The three directions

- **A, Native.** Apple Calendar, Journal and Health. Grouped cards on a grey page, section names
  in bold, the weekday small and red over the date, red for today's ring and month.
- **B, Glass.** Floating Liquid Glass over a soft field of the day's own mood color. Six glass
  drops for the grades, the picked one tinted. The year's arrows float at the bottom.
- **C, Signature.** New York serif for dates and month names, the six blooms always in view, a
  faint aura of the week's moods at the top of Today, the note written beside a line in the day's
  color.

## Scores written before reading e/acc's (Poteto, engineering; Cinna, UX research)

These two were written by the lead session, so they are not independent of each other. e/acc's
scores come from a separate agent that saw only the screenshots and the code.

| | A Native | B Glass | C Signature |
|---|---|---|---|
| Visual appeal | 7 | 7 | 8 |
| Minimalism | 6 | 6 | 8 |
| Liquid Glass execution | 4 | 8 | 4 |
| Native iOS quality | 9 | 7 | 7 |
| Readability | 8 | 6 | 7 |
| Usability | 7 | 7 | 7 |
| Originality | 4 | 7 | 9 |
| Consistency | 8 | 6 | 7 |
| Accessibility | 8 | 6 | 6 |
| Long-term appeal | 8 | 5 | 8 |
| Performance | 9 | 8 | 8 |
| Familiar workflows | 7 | 5 | 9 |
| **Total** | **85** | **78** | **88** |

What each lens saw (measured from the screenshots unless marked):

- A's cards cost a screen's worth of height: on Today the goal row is the last thing above the
  tab bar, where the shipping look showed the month. Its Year is the shipping Year with a red
  "Dec". Clean, but not a new app.
- B is the only one where glass is the first thing you notice. The six drops are the best
  control in any direction. The color field fights the year: colored dots on a colored page read
  less clearly than on white, and in light mode the page is loud. Moving the arrows to the bottom
  moves a feature, against the brief.
- C is the most recognizable. The serif date and month names give Kairo a voice. The unpicked
  blooms at half strength look washed out, worst in dark mode, and their letters drop below a
  comfortable contrast (inferred from the screenshot; the palette check measures full blooms only).
- Performance (inferred from the code): every background is three to five gradients drawn once, no
  blur and no per-frame work. None of the three should cost a frame.

## e/acc's scores (a separate agent, screenshots and code only)

| | A Native | B Glass | C Signature |
|---|---|---|---|
| Visual appeal | 6 | 7 | 8 |
| Minimalism | 5 | 5 | 8 |
| Liquid Glass execution | 4 | 5 | 6 |
| Native iOS quality | 9 | 6 | 7 |
| Readability | 8 | 5 | 6 |
| Usability | 8 | 6 | 8 |
| Originality | 3 | 7 | 9 |
| Consistency | 8 | 5 | 6 |
| Accessibility | 8 | 5 | 5 |
| Long-term appeal | 7 | 5 | 8 |
| Performance | 9 | 6 | 9 |
| Familiar workflows | 9 | 6 | 9 |
| **Total** | **84** | **68** | **89** |

Its findings the lead had missed: B put glass on content (the note, chips and add rows), and its
bottom stepper showed the year twice and clipped "Apr". A's red today mark collides with F's red.
C had a stray blue tint on some controls and not others.

## The choice: C, with B's glass where a finger goes

Both scorings put C first and B's mood drops as the best single control. The shipping look is:

- **From C.** New York for dates, month names, titles, notes and the year's sentences. The weekday
  in italic under the date. The note on the page beside a line in the day's color. Add rows plain,
  with a hairline. Section names in serif italic. A faint aura of the last five days on Today only,
  off with Reduce Transparency. The Year page stays plain, so nothing competes with the map.
- **From B.** The six grades as drops of Liquid Glass in one `GlassGroup`, each faintly its grade's
  color, the picked one filled with it. The average as glass tinted by its grade.
- **From A.** Letters never fade: any dimming is in the glass, never the type.
- **Dropped.** A's cards and red, B's color fields, B's glass note, chips and add rows, B's bottom
  stepper (the arrows stay top right), the stray tint (plain button styles keep labels gray).

The `-KairoLook` switch and the two other directions are deleted. Their screenshots stay in the
report.

## e/acc's review of the built redesign, and what was done about it

Verdict at `0378104`: PARTIAL. Today read as new; Year, Journal and Settings read as the old screens
in a new type. Fixed in `04899da`:

- The empty fields' hints were the system's paler placeholder gray. They are now drawn in the
  secondary gray behind fields with an empty prompt, so nothing is drawn twice (seen at `04899da`).
- The Year's average and Your year are glass side by side, blending where they meet.
- Unpicked drops are fainter on black (0.09 instead of 0.14), where the tint turned muddy.
- At very large text a journal note takes the row's width; its line starts under the words.
- The open Duo's Today has the aura; the day's menu stays by the date's first line.

Not done: the Year's grid itself is unchanged apart from the serif month names, by choice (the map
is the content and stays plain).

## Measured on the final build (`04899da`, CI run 49903211192, Release, iPhone Simulator)

| | baseline `b2c7dc7` | `04899da` | change |
|---|---|---|---|
| Opening (AppLaunch), 10 runs | 3.322 s (2.845 to 4.122) | 3.162 s (2.830 to 3.699) | -4.8 %, ranges overlap |
| Picking moods, 16 runs | 11.606 s | 4.831 s | -58.4 % |
| Switching tabs, 16 runs | 8.784 s | 9.714 s | +10.6 % |
| Scrolling the journal, 10 runs | | 2.584 s dragging and deceleration | no baseline |

Switching tabs was already +9.7 % at `2356234`, before the redesign, so the redesign did not add it
(two runs, inferred). Its cause is not found yet; it sits somewhere in the 53 native commits since
the baseline.

## Back to San Francisco (Maxi, 2026-12-16 21:40)

"Change back to the apple font and the font is too big ... the app doesn't feel like an iOS
mobile Apple designed app anymore." New York is gone everywhere, `Typeface` with it, and the
navigation bars are the system's own again. Sizes come down to the system's text styles: the day's
date is one `headline` line, section names are small capitals again, notes and add rows are
`callout`, mood letters `subheadline` semibold in 38-point drops (44 to a finger through `reach`),
journal and week rows `subheadline`, month names `caption`. The glass, the note's line in the
day's color and the plain rows stay.

## The color study (`5c46115`, Debug only, `-KairoPalette`)

**Became a setting, 2026-12-23.** Maxi's call: every palette of the study, switchable in Settings →
Colors, shipping in Release (`MoodPalette`). Kairo (the blooms) stays the default; the others are
named Solid, Natural, Nordic and Clear. Each is drawn on the year, Today, the journal, Share Year
and the widgets, and `check_palette.py` holds all five to its rules. Checking them found Solid's
best and worst days 1.6 apart for red-blind vision (A+ `1B7838` against F `FF453A`); its F is now
`FF5847`, 2.9 away from the bloom's red, which leaves 5.6 red-blind and 5.8 green-blind at the
closest pairs.

Rendered on Today, Year, Journal and Share Year, light and dark: 1 current, 2 the same hues with no
gradient, no aura and one neutral glass bar for the mood, 3 Refined Natural, 4 Nordic, 5
Contemporary Apple. The three new palettes were set in OKLCH and pass `check_palette.py`'s rules
as solid colors: typical-vision pairs 14.4 or more apart, color-blind pairs 7.0 or more, letters
4.5 to 1 or better. Waiting on Maxi's pick; the switch and the losers are deleted after it.

The five-day color wash behind Today is removed (Maxi, 2026-12-16: "Remove the five-day mood color wash from Today").

## Tighter, same layout (2026-12-23)

Maxi's call: keep the layout and make it a little tighter, for the minimal feel. Read off the
screenshots of run 51270706645, then changed. No section moved, appeared or went away.

| What the screenshots showed | Change |
|---|---|
| One-line rows were 52 points tall where the code asked for 40: the system's row insets add to it | `quietRows()` sets the insets; a row is one 44-point touch target (`testARowIsOneTouchTargetTall`) |
| Year opened centered on this month, with January to March under the bar | 16 points between months instead of 22, and it scrolls only as far as this month needs, so the year opens whole (`testTheWholeYearIsOnTheScreenWhenYearOpens`) |
| Section names nearly invisible: `.secondary` inside a header the list already grays | `SectionTitle` names the color |
| "December" over a map headed "Dec" on Today | the map under Today has no name of its own (`MonthMap.Size.today`) |
| A blank second line held open under an empty note, and a rule between grades and note | the note is one line until it needs more; no rule |
| Nothing on Today's first card showed the day's color | a dot of it after the date, once the day has a mood |
| A habit done in dark mode: white on a near-white tint, 1.1 to 1 | the page's own color on the tint (`ChipLook`), held by `check_palette.py`, which fails the old lines |
| Three separate mood badges at 28 and 30 points | one `MoodBadge` at 26 |

VoiceOver also named the key's colors "dark green, green, blue" in every palette; it now names the
palette's own.

## Glass, gradient and transparency, each with a job (2026-12-23)

Maxi's call: a lot of Liquid Glass, gradients and transparency where they apply, never forced, no
noise. This replaces the no-gradient rule of 2026-12-16, whose reason still holds: the five-day wash
removed then said nothing. What is here now says something or answers a finger.

| Layer | Where | What it is for |
|---|---|---|
| Paper | A day opened as a sheet is 70 % paper over the glass; its chips are plain there | Clear glass let the year's dots through behind the note (run 51453537913). Color under the words, not a pattern |
| Gradient | One per day: the day's own color from the top of its page, gone by 45 % down (`DayWash`) | The page says how the day was. No mood, no wash; none with Increase Contrast |
| Transparency | Rows are a 5 % veil, not a gray (`Color.veil`); a day opened as a sheet has thin paper | The day's color shows through its rows, and the year shows through the sheet's glass |
| Glass | Habit chips, clear until done and tinted when done, drawn in one pass (`GlassGroup`) | They are touched. With the system's bars, sheets and segmented control, and the drag preview |

Not glass, on purpose: rows, notes, the year's days, the journal. Glass never sits on glass.
`check_palette.py` holds the date and the section names to 4.5 to 1 over all 60 washes (five
palettes, six grades, light and dark). The system's secondary gray gave the names 3.3 to 1, so they
have their own.

## The calendar's bar: an arrow, the title, an arrow (2026-12-23)

Maxi, from the opened Duo: too much going on, as minimal as possible. It held a Year/Journal switch
drawn as glass inside the system's glass, Share, the title and two arrows. Now it is the title
between two arrows, on the iPhone and the opened Duo alike.

- The title is the menu (`PlaceMenu`): Year, Month, Week, Journal on the Duo (which has no tabs), and
  Share Year.
- The arrows are one a side, and forward shows only when there is somewhere forward to go. Both on
  one side, a second tap on back would land on forward as it appeared.
- Settings' five palettes became one row, Colors, that opens a page: they had pushed Clear All Data
  off the screen (two UI tests failed on it, run 51447833724).

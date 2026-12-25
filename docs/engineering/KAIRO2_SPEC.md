# Kairo 2: the design, measured

Maxi's own design, made by hand in Figma and shown in a 35 s film (1080×1440 at 60 fps, the phone drawn at 1.476 px to a point) and a banner. Kairo 2 is that design, one to one, carrying Kairo 1's core: one mood a day, the year in color, a note, habits, reminders, goals, photos, all on the phone.

This file is the one place the numbers live. Code takes them from here, each through one named value, so a change to the design is a change in one place. Each number says how it is known.

**Better source wanted:** the Figma file, or its frames exported at 1×. A film gives pixels; the file gives the real sizes, type and spacing. Until then, type sizes are estimates.

## The law of the day shape (measured, frame by frame)

| What | Value | How known |
|---|---|---|
| A day with nothing | a 9 pt dot, `#DADADA` | measured |
| One thing | a circle | measured |
| n things | 2n lobes | measured at n = 2, 3, 4 |
| The outline | one pure wave: r(θ) = R·(1 − d/2 − d/2·cos(kθ)), no higher harmonics (under 0.001 of R) | measured, Fourier series of the outline |
| Valley depth d | 0.36 with 4 lobes; 0.245 with 6 and with 8 | measured (min radius 0.64, 0.755, 0.756 of the max) |
| Which way up | a valley points up | measured |
| Size | the lobed shape is 1.155 times as wide as the circle | measured (321 px against 278 px) |
| Motion | lobes snap in about 80 ms, pass their depth by about 9 %, settle by about 230 ms | measured in the taste study; the first lobed frame here dips to 0.57 before settling at 0.64 |

**In Kairo:** the mood is the day's first thing. A day with only a mood is a circle in its mood's color. Each moment besides it (a note, a habit done, a reminder done, a goal shown up for, a photo) is one more thing: 4, 6, 8 lobes, to 12. The rule is in the core (`kairo-core/src/fullness.rs`), the curve in `DayShape.swift`.

## Tokens

| Token | Value | How known | In the app |
|---|---|---|---|
| paper | `#F4F4F4` | picked from frames | `Color.paper` |
| sheet | `#FCFCFC` | picked | `Color.sheet` |
| ink | `#080808` | picked | not yet: the tint is `#1C1C1E` |
| ink, soft | `#626262` | picked | `Color.quiet` is close (label at 60 %) |
| brackets | `#A0A0A0` | picked | not yet |
| a day with nothing | `#DADADA` | picked | not yet: 7 % of the text color |
| year's quiet shapes | `#E4E4E4` | picked | not used: Kairo's year is in mood colors |
| type | light lowercase, a full stop after a month ("dec."), a number in spaced gray brackets ("dec. ( 11 )") | measured as a pattern; the face is a guess (Work Sans), numerals look rounded | lowercase and "dec." are in; the face and the brackets are not |
| round button | a 40 pt circle on the sheet color | measured | not yet |
| color | only on what a day holds | measured | in Kairo the mood colors are that color; the five palettes stay |

## Screens: the film's, and Kairo's

| In the film | In Kairo 2 | State |
|---|---|---|
| A day as a shape with its things listed under it | Today: the day's shape large, its mood, note, habits, reminders, goals | shape rule and curve done; the large shape on Today is next |
| Month: greeting, "nov.", three round buttons, a week row, day numbers with what each holds | Month, and Today's own month | paper, sheets, lowercase done; header and buttons next |
| A day opened under the month | The day sheet | paper done; "dec ( 24 ) thu" header next |
| The stamp bar: pick one, tap days | Marking a habit across days | not started; needs a product decision, since Kairo 1 has no such gesture |
| Year: months down the page, a year scrubber at the left | Year | shapes done; the scrubber is next |
| Home Screen widgets | Kairo's widgets | circles still |
| Round gauges with rolling digits | The year's average | not started |

## Build order

1. The header every screen shares: the quiet line, the large light title with its full stop, round buttons. One component.
2. Today's large day shape, moving on the measured spring, still with Reduce Motion.
3. The day sheet's header and the month grid as drawn.
4. The year scrubber.
5. The type face, once the Figma file says which it is.
6. Widgets and the shared picture.

Each step lands behind Settings → Kairo 2 Look, with CI's screenshots read before the next.

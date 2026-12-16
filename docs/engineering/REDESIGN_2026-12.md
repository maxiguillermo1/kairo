# The 2026-12 redesign: three directions and the choice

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

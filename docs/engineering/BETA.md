# The first beta

Ship bar gates 2 (stability) and 6 (release). The question the beta answers: do people come back?

## Before the first upload (Maxi, on the Mac)

1. App Store Connect → Apps → + → New App. iOS, bundle id `com.maxiguillermo.kairo.native`. The store name has to be one nobody has taken; the beta can use a working name.
2. `gh workflow run native-nightly.yml`, and wait for `full (screens)` and `full (audit)` to pass on the commit that will ship. Then `bash ~/Developer/kairo/native/scripts/testflight.sh`, which refuses a commit GitHub has not verified and uploads nothing. Then the same with `--upload`.
3. TestFlight → add people. Internal testers (on the team) get it at once. External testers wait for Apple's beta review of the first build.

## What to test (paste into TestFlight)

> Kairo keeps one mood for each day and turns your year into a picture. Add how today was each evening, for two weeks. Everything stays on your iPhone, so we can't see any of it. If something looks wrong or feels slow, take a screenshot and send it from TestFlight.

## How coming back is measured

Kairo has no analytics and gets none for this. Two sources, neither of which sees a day's contents:

- TestFlight's own sessions and crashes for each tester.
- Three questions after two weeks: How many days did you add (Year → the count beside the month)? Did you turn on the evening question, and did you keep it? What would you miss if Kairo were gone?

The bar is a guess set before the data: at least 1 in 4 testers still adding days in week two. Friends are kinder than strangers, so a pass here is weak evidence and a fail is strong.

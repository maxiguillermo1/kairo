# The first beta

Ship bar gates 2 (stability) and 6 (release). The question the beta answers: do people come back?

## Before the first upload (Maxi, on the Mac)

1. App Store Connect → Apps → + → New App. iOS, bundle id `com.maxiguillermo.kairo.native`. The store name has to be one nobody has taken; the beta can use a working name.
2. `gh workflow run native-nightly.yml`, and wait for `full (screens)` and `full (audit)` to pass on the commit that will ship. Then `bash ~/Developer/kairo/native/scripts/testflight.sh`, which refuses a commit GitHub has not verified and uploads nothing. Then the same with `--upload`.
3. TestFlight → add people. Internal testers (on the team) get it at once. External testers wait for Apple's beta review of the first build.

## What to test (paste into TestFlight)

> Kairo keeps one mood for each day and turns your year into a picture. Add how today was each evening, for two weeks. Everything stays on your iPhone, so we can't see any of it. If something looks wrong or feels slow, take a screenshot and send it from TestFlight.

## The two weeks

Five to ten people, not all of them friends, on their own phones. It finds what confuses people and why someone opens Kairo on day three. It is too few people to prove a rate: write counts ("4 of 7"), never a percentage alone.

| When | Who does what | What it answers |
|---|---|---|
| Day 0 | Install, open, add today's mood and a note. Say aloud or write down anything unclear. No help given. | Can a new person record a mood without being told how? Do they say what the year is for? |
| Day 3 | One message: "Did you open Kairo since? What made you, or what stopped you?" | Is there a reason to return before there is a year to look at? This is the assumption most likely to be wrong. |
| Day 7 | Three tasks: find what you wrote on day 1, change yesterday's mood, look at this week. | Can they go back, and fix a mistake? |
| Day 14 | The questions below. | Did they keep going, and what would they miss? |

The day 14 questions:

1. How many days did you add? (Year → the count beside the month.)
2. Did you turn on the evening question, and did you keep it?
3. Who do you think can see what you wrote?
4. Was there anything you did not want to write in Kairo?
5. What would you miss if Kairo were gone?

Ask for no screenshots of notes. With each request for a screenshot, say: "check nothing private is on it".

## What is counted

Kairo has no analytics and gets none for this.

- From TestFlight: sessions, crashes, phones and days, written as those four numbers. A few clean sessions do not show gate 2's 99.9 %.
- From the questions: how many of how many.

A guess set before the data: at least 1 in 4 still adding days in week two. Friends are kinder than strangers, so a pass is weak evidence and a fail is strong.

## Stop the beta if

Any tester loses a day, sees a mood on the wrong date, or sees a day while the lock is on. Fix it, then send a new build.

## After it

Pick one change, the one that most people's day 3 answer points at. Then sign in and sync is looked at again.

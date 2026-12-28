//! A made-up person's years in Kairo, to show what the app holds after long use.
//!
//! Nobody's days are in here. A seed gives one made-up life, the same every time: a mood for most
//! days, a note for some, habits that come and go in streaks. It is a simulation, not noise: how a
//! day goes leans on the day before, on the season, on the weekday and on what that stretch of
//! life is about, so a year of it reads as a year does.
//!
//! The notes are written for Kairo. They quote nobody.
//!
//! The days are handed to [`Store::import`], which is one transaction and already holds every rule
//! the store keeps.

use crate::day::Day;
use crate::error::CoreError;
use crate::habit::Habit;
use crate::import::{
    ImportSummary, ImportedCheckOff, ImportedDay, ImportedTracking, LeftOut, ReactNativeExport,
};
use crate::mood::Mood;
use crate::store::Store;

/// What one made-up life comes to.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Simulated {
    pub days: Vec<ImportedDay>,
    pub check_offs: Vec<ImportedCheckOff>,
    pub tracking: Vec<ImportedTracking>,
}

/// A fixed sequence from a seed (SplitMix64): the same seed gives the same life on every phone.
struct Draws(u64);

impl Draws {
    fn next(&mut self) -> u64 {
        self.0 = self.0.wrapping_add(0x9e37_79b9_7f4a_7c15);
        let mut z = self.0;
        z = (z ^ (z >> 30)).wrapping_mul(0xbf58_476d_1ce4_e5b9);
        z = (z ^ (z >> 27)).wrapping_mul(0x94d0_49bb_1331_11eb);
        z ^ (z >> 31)
    }

    /// From 0 up to, not including, 1.
    fn unit(&mut self) -> f64 {
        (self.next() >> 11) as f64 / (1u64 << 53) as f64
    }

    fn chance(&mut self, of: f64) -> bool {
        self.unit() < of
    }

    /// A whole number from `low` to `high`, both included.
    fn between(&mut self, low: u32, high: u32) -> u32 {
        low + (self.next() % u64::from(high - low + 1)) as u32
    }

    /// Around zero, mostly within one either way (the sum of twelve even draws).
    fn around_zero(&mut self) -> f64 {
        (0..12).map(|_| self.unit()).sum::<f64>() - 6.0
    }

    fn pick<'a>(&mut self, from: &[&'a str]) -> &'a str {
        from[(self.next() % from.len() as u64) as usize]
    }
}

/// What a stretch of life is about. It lifts or weighs on its days and gives them their notes.
struct Chapter {
    lift: f64,
    shortest: u32,
    longest: u32,
    notes: &'static [&'static str],
}

const CHAPTERS: [Chapter; 9] = [
    Chapter {
        lift: 0.9,
        shortest: 5,
        longest: 14,
        notes: &[
            "First morning away. Coffee on a balcony I'll never see again.",
            "Got lost on purpose. Best afternoon of the trip.",
            "Swam before breakfast. Salt in my hair all day.",
            "Train window, headphones, nowhere to be.",
            "Tried to order in the language. They were kind about it.",
            "Last night here. Walked the long way back.",
        ],
    },
    Chapter {
        lift: 0.5,
        shortest: 30,
        longest: 70,
        notes: &[
            "First day. Forgot everyone's name, remembered the coffee machine.",
            "Asked a question in the meeting and it was a good one.",
            "Starting to know where things are. Small win.",
            "Stayed late because I wanted to, not because I had to.",
            "Someone said they were glad I joined. Carried that home.",
            "Still new, but less new.",
        ],
    },
    Chapter {
        lift: -0.9,
        shortest: 4,
        longest: 12,
        notes: &[
            "Fever. Slept through most of today.",
            "Soup, blanket, the same show again.",
            "Voice is gone. Texted instead.",
            "A little better. Opened the window for the first time in days.",
            "Walked to the corner and back. Counts.",
        ],
    },
    Chapter {
        lift: -1.1,
        shortest: 30,
        longest: 90,
        notes: &[
            "Quiet house. Didn't know what to do with my hands.",
            "Found an old photo. Sat with it a while.",
            "Everyone keeps asking how I am. I don't have the word yet.",
            "Made the recipe from memory. Almost right.",
            "Laughed today and felt strange about it. Then didn't.",
            "The mornings are the hardest part.",
            "Called June. We didn't say much. It helped.",
        ],
    },
    Chapter {
        lift: 0.5,
        shortest: 40,
        longest: 90,
        notes: &[
            "Talked until the cafe closed.",
            "Noor sent a song that was exactly right.",
            "Easy company. Rare thing.",
            "Cooked for two and it mattered that it was good.",
            "Long call that felt like ten minutes.",
        ],
    },
    Chapter {
        lift: -0.7,
        shortest: 30,
        longest: 70,
        notes: &[
            "Ran on empty all day.",
            "Said yes to one thing too many.",
            "Sunday dread, on a Wednesday.",
            "Ate lunch at my desk again. Have to stop that.",
            "Took the afternoon off. Should have done it weeks ago.",
            "Tired in a way sleep isn't fixing.",
        ],
    },
    Chapter {
        lift: 0.4,
        shortest: 60,
        longest: 120,
        notes: &[
            "Long run. Legs heavy, head clear.",
            "Did the hill twice. Didn't think I had the second one.",
            "Rest day and I actually rested.",
            "New distance. Texted Sam a photo of my watch.",
            "Up before the sun for it. Worth it.",
            "Sore everywhere. Proud anyway.",
        ],
    },
    Chapter {
        lift: -0.3,
        shortest: 14,
        longest: 40,
        notes: &[
            "Boxes everywhere. Can't find the kettle.",
            "New keys. They don't feel like mine yet.",
            "Found the good bakery. Starting to map the place.",
            "First night it sounded like home.",
            "Met a neighbor. She has a loud laugh and a quiet dog.",
        ],
    },
    Chapter {
        lift: -0.5,
        shortest: 20,
        longest: 50,
        notes: &[
            "Flat day. Nothing wrong, nothing much.",
            "Couldn't start anything.",
            "Scrolled too long. Felt it afterward.",
            "Went outside mostly out of stubbornness.",
            "A slightly better day than yesterday. I'll take it.",
        ],
    },
];

const GREAT: [&str; 14] = [
    "One of those days you want to keep.",
    "Everything landed today.",
    "Laughed so hard at dinner my face hurt.",
    "Finished it. Finally. It's good, too.",
    "Sun on my shoulders the whole walk home.",
    "Sam drove up to surprise me.",
    "Said the hard thing out loud and it went well.",
    "Dad told the story again and I didn't mind at all.",
    "Whole day outside. Slept like a kid.",
    "Good news in the morning made the rest of it easy.",
    "Felt like myself, the best version.",
    "Danced in the kitchen while the pasta boiled.",
    "The kind of tired you earn.",
    "Nothing special happened and it was wonderful.",
];

const GOOD: [&str; 22] = [
    "Long walk by the river.",
    "Dinner with friends. Stayed too late, no regrets.",
    "Got a lot done and still had an evening.",
    "Cooked something new. Would make it again.",
    "Called Mom. She's planting tomatoes.",
    "Read on the couch until the light went.",
    "Good workout. Slower than last week, still good.",
    "Cleared the list by four.",
    "Coffee with June, like old times.",
    "Fixed the thing that's been bugging me for a month.",
    "Quiet morning, strong coffee.",
    "Farmers market. Came home with more than I can cook.",
    "Bike ride after work. Wind at my back for once.",
    "Clean sheets, early night.",
    "Helped Noor move a couch. Pizza after.",
    "A good conversation I didn't expect to have.",
    "Made time for the guitar. Fingers remember more than I do.",
    "Rain on the window, nowhere to be.",
    "Felt useful today.",
    "Tidy desk, clear head.",
    "Movie night. Picked a good one for once.",
    "Slept eight hours and it showed.",
];

const FINE: [&str; 18] = [
    "Ordinary day. Fine by me.",
    "Work, groceries, dishes.",
    "Not much to say about today.",
    "Meetings ran long.",
    "Leftovers and an early night.",
    "A bit scattered. Got through it.",
    "Errands all afternoon.",
    "Okay day. Bus was late both ways.",
    "Laundry day.",
    "Kept my head down.",
    "Tired but fine.",
    "Somewhere in the middle.",
    "Made a list. Did half.",
    "Gray outside, gray inside, nothing serious.",
    "Slow start, decent finish.",
    "Skipped the gym. Went for a walk instead.",
    "Quiet one.",
    "Caught up on messages I'd been avoiding.",
];

const LOW: [&str; 16] = [
    "Slept badly, slow day.",
    "Short fuse today. Apologized later.",
    "Couldn't focus on anything.",
    "Missed the call I'd been waiting for.",
    "Headache from noon on.",
    "Felt behind all day.",
    "Lonely evening.",
    "Too much noise, not enough air.",
    "Argument over nothing. Still bothers me.",
    "Cancelled plans. Needed to, felt bad anyway.",
    "Everything took twice as long.",
    "Worried about money again.",
    "Didn't leave the house.",
    "Said less than I meant to.",
    "One of the heavy ones.",
    "Just tired of being tired.",
];

const ROUGH: [&str; 10] = [
    "Bad day. Writing it down so it's somewhere other than in me.",
    "Cried in the car. Felt lighter after.",
    "Nothing went right and I had no patience for any of it.",
    "Hard news. Don't want to talk about it yet.",
    "Got through today. That's the whole entry.",
    "Couldn't eat much.",
    "Wanted to be anywhere else.",
    "Everything felt far away.",
    "Tomorrow has to be better than this.",
    "Called in sick. It was true enough.",
];

const WINTER: [&str; 6] = [
    "Dark by five. Lit a candle about it.",
    "First snow. Everything went quiet.",
    "Cold hands, hot tea.",
    "Made soup big enough for the week.",
    "Scraped the windshield in the dark.",
    "Short day. Made the most of the light there was.",
];

const SPRING: [&str; 5] = [
    "Windows open for the first time this year.",
    "The tree out front flowered overnight.",
    "Light jacket weather.",
    "Planted basil on the sill. We'll see.",
    "Smelled rain before it came.",
];

const SUMMER: [&str; 6] = [
    "Ate dinner outside. The light went on forever.",
    "Lake day. Sunburned nose.",
    "Too hot to do anything but read.",
    "Fireflies in the yard.",
    "Late sunset walk, ice cream after.",
    "Slept with the fan on and the window wide.",
];

const AUTUMN: [&str; 5] = [
    "First cold morning. Found last year's scarf.",
    "Leaves down everywhere. Kicked through them like a kid.",
    "Soup season starts today.",
    "Golden hour at four o'clock now.",
    "Apple picking with Sam. Too many apples.",
];

/// When the made-up person began showing each habit, and for one of them when they stopped.
const HABIT_YEARS: [(Habit, i32, Option<i32>, f64); 7] = [
    (Habit::Workout, 0, None, 0.42),
    (Habit::ReadBook, 0, None, 0.50),
    (Habit::Journaling, 1, None, 0.62),
    (Habit::DrinkWater, 3, None, 0.70),
    (Habit::NoJunkFood, 4, Some(7), 0.38),
    (Habit::Meditate, 6, None, 0.36),
    (Habit::EarlyWake, 9, None, 0.30),
];

const DAY_MS: i64 = 86_400_000;

/// Days from 1970-01-01 to this day, by the civil calendar.
fn days_since_1970(day: Day) -> i64 {
    let (year, month, dom) = (
        i64::from(day.year()),
        i64::from(day.month()),
        i64::from(day.day_of_month()),
    );
    let year = if month <= 2 { year - 1 } else { year };
    let era = year.div_euclid(400);
    let of_era = year - era * 400;
    let of_year = (153 * (month + if month > 2 { -3 } else { 9 }) + 2) / 5 + dom - 1;
    let day_of_era = of_era * 365 + of_era / 4 - of_era / 100 + of_year;
    era * 146_097 + day_of_era - 719_468
}

/// How far through the year, from 0 to just under 1.
fn through_year(day: Day) -> f64 {
    let first = Day::from_ymd(day.year(), 1, 1).unwrap_or(day);
    (days_since_1970(day) - days_since_1970(first)) as f64 / 365.25
}

fn grade(score: f64) -> Mood {
    if score >= 2.05 {
        Mood::APlus
    } else if score >= 1.05 {
        Mood::A
    } else if score >= 0.15 {
        Mood::B
    } else if score >= -0.75 {
        Mood::C
    } else if score >= -1.6 {
        Mood::D
    } else {
        Mood::F
    }
}

/// One made-up life from `first` to `last`, the same for the same seed.
pub fn simulate(seed: u64, first: Day, last: Day) -> Simulated {
    let mut draws = Draws(seed);
    let mut days = Vec::new();
    let mut check_offs = Vec::new();

    // How things have been going, carried from day to day and pulled back toward the middle.
    let mut going = 0.0_f64;
    let mut chapter: Option<(usize, u32)> = None;
    let mut away = 0_u32;
    let mut keeping = [false; HABIT_YEARS.len()];
    let mut lately: Vec<&'static str> = Vec::new();
    let began = days_since_1970(first);

    let mut today = Some(first);
    while let Some(day) = today.filter(|day| *day <= last) {
        today = day.next();
        let since = days_since_1970(day) - began;
        let years_in = (day.year() - first.year()).max(0);

        going = 0.86 * going + 0.42 * draws.around_zero();
        chapter = match chapter {
            Some((which, left)) if left > 1 => Some((which, left - 1)),
            Some(_) => None,
            None if draws.chance(1.0 / 75.0) => {
                let which = (draws.next() % CHAPTERS.len() as u64) as usize;
                Some((
                    which,
                    draws.between(CHAPTERS[which].shortest, CHAPTERS[which].longest),
                ))
            }
            None => None,
        };

        // Lighter in summer and heavier in midwinter, a little better at weekends, and a slow
        // rise and fall over the years so no two years look the same.
        let part = through_year(day);
        let season = 0.35 * (std::f64::consts::TAU * (part - 0.535)).cos();
        let weekday = match day.weekday() {
            0 | 6 => 0.25,
            1 => -0.15,
            _ => 0.0,
        };
        let years = 0.25 * (std::f64::consts::TAU * since as f64 / (365.25 * 7.0)).sin();
        let lift = chapter.map_or(0.0, |(which, _)| CHAPTERS[which].lift);
        let score = 0.55 + going + season + weekday + years + lift;
        let mood = grade(score);

        // Some days nobody opens the app, and now and then a week or two goes by: more often in
        // the first year, and on the worst days.
        if away > 0 {
            away -= 1;
            continue;
        }
        let drifts = if years_in == 0 { 1.0 / 60.0 } else { 1.0 / 150.0 };
        if draws.chance(drifts) {
            away = draws.between(3, 21);
            continue;
        }
        if !draws.chance(if score < -1.2 { 0.82 } else { 0.94 }) {
            continue;
        }

        let strong = matches!(mood, Mood::APlus | Mood::D | Mood::F);
        let writes = draws.chance(if strong { 0.55 } else { 0.28 });
        let mut note = "";
        if writes {
            for _ in 0..6 {
                let from: &[&'static str] = match chapter {
                    Some((which, _)) if draws.chance(0.55) => CHAPTERS[which].notes,
                    _ if draws.chance(0.18) => match day.month() {
                        12 | 1 | 2 => &WINTER,
                        3..=5 => &SPRING,
                        6..=8 => &SUMMER,
                        _ => &AUTUMN,
                    },
                    _ => match mood {
                        Mood::APlus => &GREAT,
                        Mood::A => &GOOD,
                        Mood::B => {
                            if draws.chance(0.5) {
                                &GOOD
                            } else {
                                &FINE
                            }
                        }
                        Mood::C => &FINE,
                        Mood::D => &LOW,
                        _ => &ROUGH,
                    },
                };
                let line = draws.pick(from);
                if !lately.contains(&line) {
                    note = line;
                    break;
                }
            }
            if !note.is_empty() {
                lately.push(note);
                if lately.len() > 45 {
                    lately.remove(0);
                }
            }
        }

        // Written that evening, by the day's own date.
        let at = days_since_1970(day) * DAY_MS + 20 * 3_600_000 + i64::from(draws.between(0, 7_200)) * 1_000;
        days.push(ImportedDay {
            day,
            mood,
            note: note.to_owned(),
            created_at_ms: at,
            mood_at_ms: at,
            note_at_ms: at,
        });

        // A habit runs in streaks: kept today most likely if it was kept yesterday, and easier to
        // pick back up on a good day.
        let ease = (score / 2.0).clamp(-0.5, 0.5);
        for (slot, (habit, from, until, base)) in HABIT_YEARS.iter().enumerate() {
            if years_in < *from || until.is_some_and(|until| years_in >= until) {
                keeping[slot] = false;
                continue;
            }
            let stays = (0.60 + base * 0.45 + ease * 0.12).clamp(0.05, 0.97);
            let starts = (base * 0.38 + ease * 0.10).clamp(0.02, 0.6);
            keeping[slot] = draws.chance(if keeping[slot] { stays } else { starts });
            if keeping[slot] {
                check_offs.push(ImportedCheckOff {
                    day,
                    habit: *habit,
                    checked: true,
                    at_ms: at,
                });
            }
        }
    }

    let years_run = (last.year() - first.year()).max(0);
    let tracking = HABIT_YEARS
        .iter()
        .map(|(habit, from, until, _)| {
            let showing = years_run >= *from && until.is_none_or(|until| years_run < until);
            let switched = Day::from_ymd(first.year() + until.unwrap_or(*from), 1, 1).unwrap_or(first);
            ImportedTracking {
                habit: *habit,
                tracked: showing,
                switched_at_ms: days_since_1970(switched.min(last)) * DAY_MS,
            }
        })
        .collect();

    Simulated {
        days,
        check_offs,
        tracking,
    }
}

impl Store {
    /// Fills the store with one made-up life from `first` to `last`, in one transaction. For the
    /// store the app keeps apart for showing Kairo, never a person's own.
    pub fn fill_simulated(
        &mut self,
        seed: u64,
        first: Day,
        last: Day,
        now_ms: i64,
    ) -> Result<ImportSummary, CoreError> {
        let life = simulate(seed, first, last);
        self.import(&ReactNativeExport {
            as_of_ms: now_ms,
            days: life.days,
            check_offs: life.check_offs,
            tracking: life.tracking,
            reminders: Vec::new(),
            goals: Vec::new(),
            left_out: LeftOut::default(),
        })
    }
}

#[cfg(test)]
mod tests {
    use std::collections::BTreeMap;

    use super::*;
    use crate::store::NOTE_MAX_CHARS;

    fn day(text: &str) -> Day {
        Day::parse(text).unwrap()
    }

    fn worth(mood: Mood) -> f64 {
        match mood {
            Mood::APlus => 5.0,
            Mood::A => 4.0,
            Mood::B => 3.0,
            Mood::C => 2.0,
            Mood::D => 1.0,
            _ => 0.0,
        }
    }

    /// Seeds enough that a rule which holds for all of them is not luck.
    const LIVES: u64 = 200;

    fn life(seed: u64) -> Simulated {
        simulate(seed, day("2010-01-01"), day("2026-12-26"))
    }

    #[test]
    fn the_same_seed_gives_the_same_life_and_another_seed_another() {
        assert_eq!(life(7), life(7));
        assert_ne!(life(7).days, life(8).days);
    }

    #[test]
    fn the_count_of_days_from_1970_is_the_calendars() {
        assert_eq!(days_since_1970(day("1970-01-01")), 0);
        assert_eq!(days_since_1970(day("2000-03-01")), 11_017);
        assert_eq!(days_since_1970(day("2026-12-26")), 20_813);
        // Each day is one more than the day before, across leap days and year ends.
        let mut at = day("2010-01-01");
        while at < day("2026-12-26") {
            let next = at.next().unwrap();
            assert_eq!(days_since_1970(next), days_since_1970(at) + 1, "{next:?}");
            at = next;
        }
    }

    #[test]
    fn every_life_stays_inside_its_dates_and_the_stores_rules() {
        for seed in 0..LIVES {
            let life = life(seed);
            let mut before = None;
            for entry in &life.days {
                assert!(entry.day >= day("2010-01-01") && entry.day <= day("2026-12-26"));
                assert!(before < Some(entry.day), "a day twice or out of order");
                before = Some(entry.day);
                assert!(entry.note.chars().count() <= NOTE_MAX_CHARS);
                assert_eq!(entry.note.trim(), entry.note);
            }
            let logged: std::collections::BTreeSet<Day> = life.days.iter().map(|entry| entry.day).collect();
            assert!(life.check_offs.iter().all(|check| logged.contains(&check.day)));
        }
    }

    #[test]
    fn a_life_reads_as_a_life_not_as_noise() {
        for seed in 0..LIVES {
            let life = life(seed);
            let all = 6_204.0;
            let kept = life.days.len() as f64 / all;
            assert!(
                (0.72..=0.93).contains(&kept),
                "seed {seed}: {kept:.2} of days have a mood"
            );

            // Every grade shows up, most days are good or fine, and the worst are rare.
            let mut each: BTreeMap<u8, f64> = BTreeMap::new();
            for entry in &life.days {
                *each.entry(worth(entry.mood) as u8).or_default() += 1.0 / life.days.len() as f64;
            }
            assert_eq!(each.len(), 6, "seed {seed}: a grade never comes up: {each:?}");
            assert!(each[&4] + each[&3] > 0.50, "seed {seed}: {each:?}");
            assert!(each[&0] < 0.08 && each[&5] < 0.16, "seed {seed}: {each:?}");

            // A day leans on the day before.
            let pairs: Vec<(f64, f64)> = life
                .days
                .windows(2)
                .filter(|pair| pair[0].day.next() == Some(pair[1].day))
                .map(|pair| (worth(pair[0].mood), worth(pair[1].mood)))
                .collect();
            let mean = pairs.iter().map(|pair| pair.0).sum::<f64>() / pairs.len() as f64;
            let spread = pairs.iter().map(|pair| (pair.0 - mean).powi(2)).sum::<f64>();
            let together = pairs
                .iter()
                .map(|pair| (pair.0 - mean) * (pair.1 - mean))
                .sum::<f64>();
            assert!(
                together / spread > 0.45,
                "seed {seed}: days follow each other by {:.2}",
                together / spread
            );

            // Summer is lighter than winter, taken over all the years.
            let average = |months: [u32; 3]| {
                let of: Vec<f64> = life
                    .days
                    .iter()
                    .filter(|entry| months.contains(&entry.day.month()))
                    .map(|entry| worth(entry.mood))
                    .collect();
                of.iter().sum::<f64>() / of.len() as f64
            };
            assert!(average([6, 7, 8]) > average([12, 1, 2]) + 0.15, "seed {seed}");

            // Some days have a note, most do not, and the same line does not come back within weeks.
            let noted: Vec<&ImportedDay> = life.days.iter().filter(|entry| !entry.note.is_empty()).collect();
            let share = noted.len() as f64 / life.days.len() as f64;
            assert!(
                (0.2..=0.45).contains(&share),
                "seed {seed}: {share:.2} of days have a note"
            );
            for near in noted.windows(12) {
                assert!(
                    near[1..].iter().all(|other| other.note != near[0].note),
                    "seed {seed}: '{}' twice within a dozen notes",
                    near[0].note
                );
            }

            // A habit comes in streaks: a week of it somewhere, and not every day.
            for (habit, ..) in HABIT_YEARS {
                let days: Vec<Day> = life
                    .check_offs
                    .iter()
                    .filter(|check| check.habit == habit)
                    .map(|check| check.day)
                    .collect();
                let mut longest = 0;
                let mut run = 0;
                for pair in days.windows(2) {
                    run = if pair[0].next() == Some(pair[1]) {
                        run + 1
                    } else {
                        0
                    };
                    longest = longest.max(run + 1);
                }
                assert!(longest >= 7, "seed {seed}: {habit:?} never ran a week");
                assert!(
                    days.len() < life.days.len(),
                    "seed {seed}: {habit:?} on every day"
                );
            }
        }
    }

    #[test]
    fn a_life_goes_into_a_store_whole_and_can_be_read_as_years() {
        let mut store = Store::open_in_memory().unwrap();
        let life = life(11);
        let summary = store
            .fill_simulated(11, day("2010-01-01"), day("2026-12-26"), 1_800_000_000_000)
            .unwrap();
        assert_eq!(summary.days_added as usize, life.days.len());
        assert_eq!(summary.check_offs_added as usize, life.check_offs.len());
        assert_eq!(summary.left_out.unreadable, 0);
        assert_eq!(store.count().unwrap() as usize, life.days.len());
        for year in 2010..=2026 {
            assert!(store.year(year).unwrap().len() > 200, "{year} is nearly empty");
        }
        // The habit that was given up no longer shows; the ones still kept do.
        let showing: Vec<Habit> = store
            .habits_for(day("2026-12-26"))
            .unwrap()
            .iter()
            .filter(|shown| shown.tracked)
            .map(|shown| shown.habit)
            .collect();
        assert!(!showing.contains(&Habit::NoJunkFood));
        assert!(showing.contains(&Habit::Workout) && showing.contains(&Habit::EarlyWake));
        // Filling it again changes nothing: the same life is already there.
        let again = store
            .fill_simulated(11, day("2010-01-01"), day("2026-12-26"), 1_800_000_000_000)
            .unwrap();
        assert_eq!(
            (again.days_added, again.days_changed, again.check_offs_added),
            (0, 0, 0)
        );
    }
}

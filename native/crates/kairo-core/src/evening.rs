use crate::{CoreError, Day, MINUTES_IN_A_DAY};

/// How many evenings the reminder is set ahead. Opening Kairo sets them again, so someone who has
/// stopped opening it is asked this many times and then left alone.
pub const EVENINGS_AHEAD: usize = 14;

/// The days whose evening asks for a mood: the next `EVENINGS_AHEAD` from today. Today is left out
/// once it has a mood, or once its time has come. Times are minutes after midnight on the phone's
/// own clock.
pub fn evenings(today: Day, now: u16, at: u16, logged: bool) -> Result<Vec<Day>, CoreError> {
    for minutes in [now, at] {
        if minutes >= MINUTES_IN_A_DAY {
            return Err(CoreError::BadReminderTime(minutes));
        }
    }
    let first = if logged || at <= now {
        today.next()
    } else {
        Some(today)
    };
    Ok(std::iter::successors(first, |day| day.next())
        .take(EVENINGS_AHEAD)
        .collect())
}

#[cfg(test)]
mod tests {
    use super::*;
    use proptest::prelude::*;

    const HALF_PAST_EIGHT: u16 = 20 * 60 + 30;

    fn keys(today: &str, now: u16, logged: bool) -> Vec<String> {
        evenings(Day::parse(today).unwrap(), now, HALF_PAST_EIGHT, logged)
            .unwrap()
            .into_iter()
            .map(Day::key)
            .collect()
    }

    #[test]
    fn a_day_with_no_mood_is_asked_about_tonight() {
        let days = keys("2026-12-24", 9 * 60, false);
        assert_eq!(days.first().unwrap(), "2026-12-24");
        assert_eq!(days.last().unwrap(), "2027-01-06");
        assert_eq!(days.len(), EVENINGS_AHEAD);
    }

    #[test]
    fn a_day_with_a_mood_is_not_asked_about() {
        assert_eq!(keys("2026-12-31", 9 * 60, true).first().unwrap(), "2027-01-01");
    }

    #[test]
    fn an_evening_already_past_is_tomorrow_s() {
        assert_eq!(
            keys("2028-02-28", HALF_PAST_EIGHT, false).first().unwrap(),
            "2028-02-29"
        );
        assert_eq!(
            keys("2028-02-28", HALF_PAST_EIGHT - 1, false).first().unwrap(),
            "2028-02-28"
        );
    }

    #[test]
    fn a_time_no_clock_shows_is_refused() {
        let day = Day::parse("2026-12-24").unwrap();
        assert!(evenings(day, 0, MINUTES_IN_A_DAY, false).is_err());
        assert!(evenings(day, MINUTES_IN_A_DAY, 0, false).is_err());
    }

    #[test]
    fn the_calendar_s_last_day_has_no_evening_after_it() {
        assert_eq!(keys("9999-12-31", 0, false), ["9999-12-31"]);
        assert!(keys("9999-12-31", 0, true).is_empty());
    }

    proptest! {
        /// Whatever the day and time: one ask a day, on days in a row, never for a day with a mood
        /// and never for a time already past.
        #[test]
        fn each_evening_is_asked_once_and_none_is_in_the_past(
            year in 2000i32..2100, month in 1u32..=12, day in 1u32..=28,
            now in 0..MINUTES_IN_A_DAY, at in 0..MINUTES_IN_A_DAY, logged: bool,
        ) {
            let today = Day::from_ymd(year, month, day).unwrap();
            let days = evenings(today, now, at, logged).unwrap();
            prop_assert_eq!(days.len(), EVENINGS_AHEAD);
            prop_assert_eq!(days.contains(&today), !logged && at > now);
            prop_assert!(days.iter().all(|day| *day >= today));
            prop_assert!(days.windows(2).all(|pair| pair[1].previous() == Some(pair[0])));
        }
    }
}

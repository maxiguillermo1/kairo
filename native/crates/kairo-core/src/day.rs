use chrono::{Datelike, NaiveDate};

use crate::CoreError;

/// One calendar day as the person's own calendar shows it. No time and no time zone: the app asks
/// the phone which day it is and passes that in.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, PartialOrd, Ord)]
pub struct Day(NaiveDate);

impl Day {
    pub fn from_ymd(year: i32, month: u32, day: u32) -> Option<Day> {
        if !(1..=9999).contains(&year) {
            return None;
        }
        NaiveDate::from_ymd_opt(year, month, day).map(Day)
    }

    /// Reads exactly `YYYY-MM-DD`: ten ASCII characters naming a day that exists.
    pub fn parse(key: &str) -> Result<Day, CoreError> {
        let bad = || CoreError::BadDay(key.to_owned());
        let bytes = key.as_bytes();
        let digits = |range: std::ops::Range<usize>| -> Option<u32> {
            let part = bytes.get(range)?;
            if !part.iter().all(u8::is_ascii_digit) {
                return None;
            }
            std::str::from_utf8(part).ok()?.parse().ok()
        };
        if bytes.len() != 10 || bytes[4] != b'-' || bytes[7] != b'-' {
            return Err(bad());
        }
        let (year, month, day) = (digits(0..4), digits(5..7), digits(8..10));
        match (year, month, day) {
            (Some(year), Some(month), Some(day)) => {
                Day::from_ymd(i32::try_from(year).map_err(|_| bad())?, month, day).ok_or_else(bad)
            }
            _ => Err(bad()),
        }
    }

    pub fn key(self) -> String {
        format!("{:04}-{:02}-{:02}", self.0.year(), self.0.month(), self.0.day())
    }

    pub fn year(self) -> i32 {
        self.0.year()
    }

    pub fn month(self) -> u32 {
        self.0.month()
    }

    pub fn day_of_month(self) -> u32 {
        self.0.day()
    }

    /// The day before, or none before the year 1.
    pub fn previous(self) -> Option<Day> {
        let before = self.0.pred_opt()?;
        Day::from_ymd(before.year(), before.month(), before.day())
    }

    /// The day after, or none after the year 9999.
    pub fn next(self) -> Option<Day> {
        let after = self.0.succ_opt()?;
        Day::from_ymd(after.year(), after.month(), after.day())
    }

    /// 0 for Sunday through 6 for Saturday.
    pub fn weekday(self) -> u32 {
        self.0.weekday().num_days_from_sunday()
    }

    /// The day `by` spans away: whole years, months or weeks. A year or month that lacks this
    /// day of the month lands on its last day (January 31 a month on is February 28 or 29).
    /// Nothing past the years a `Day` holds.
    pub fn step(self, span: Span, by: i32) -> Option<Day> {
        let months = match span {
            Span::Week => {
                let moved = self
                    .0
                    .checked_add_signed(chrono::Duration::try_days(7 * i64::from(by))?)?;
                return Day::from_ymd(moved.year(), moved.month(), moved.day());
            }
            Span::Month => i64::from(by),
            Span::Year => 12 * i64::from(by),
        };
        let index = i64::from(self.year()) * 12 + i64::from(self.month()) - 1 + months;
        let year = i32::try_from(index.div_euclid(12)).ok()?;
        let month = u32::try_from(index.rem_euclid(12)).ok()? + 1;
        let last = days_in_month(year, month)?;
        Day::from_ymd(year, month, self.day_of_month().min(last))
    }

    /// The week the day is in, Sunday first, as the year map lays weeks out.
    pub fn week(self) -> Vec<Day> {
        let sunday = self.0 - chrono::Days::new(u64::from(self.weekday()));
        sunday.iter_days().take(7).map(Day).collect()
    }
}

/// How far the calendar's arrows move, and how much of it shows.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Span {
    Year,
    Month,
    Week,
}

fn days_in_month(year: i32, month: u32) -> Option<u32> {
    let first = NaiveDate::from_ymd_opt(year, month, 1)?;
    let next = first.checked_add_months(chrono::Months::new(1))?;
    u32::try_from((next - first).num_days()).ok()
}

/// What a calendar needs to draw one month: how many days, and the weekday the 1st falls on.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct MonthLayout {
    /// 1 for January.
    pub month: u32,
    pub days: u32,
    /// 0 for Sunday through 6 for Saturday.
    pub first_weekday: u32,
}

/// The twelve months of `year`, or none for a year outside 1 to 9999.
pub fn year_layout(year: i32) -> Vec<MonthLayout> {
    (1..=12)
        .filter_map(|month| {
            let first = Day::from_ymd(year, month, 1)?.0;
            let next = if month == 12 {
                first.with_year(year + 1)?.with_month(1)?
            } else {
                first.with_month(month + 1)?
            };
            Some(MonthLayout {
                month,
                days: u32::try_from((next - first).num_days()).ok()?,
                first_weekday: first.weekday().num_days_from_sunday(),
            })
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use proptest::prelude::*;

    #[test]
    fn reads_a_day_and_writes_it_back_the_same() {
        let day = Day::parse("2026-03-01").unwrap();
        assert_eq!((day.year(), day.month(), day.day_of_month()), (2026, 3, 1));
        assert_eq!(day.key(), "2026-03-01");
    }

    #[test]
    fn refuses_what_is_not_a_day_on_the_calendar() {
        for bad in [
            "",
            "2026-3-1",
            "2026-02-30",
            "2026-13-01",
            "2026-00-10",
            "2026-01-00",
            "2025-02-29",
            "2026-03-01T00:00:00Z",
            " 2026-03-01",
            "2026/03/01",
            "２０２６-03-01",
            "+026-03-01",
            "0000-01-01",
            "2026-03-0١",
        ] {
            assert!(Day::parse(bad).is_err(), "{bad:?} was read as a day");
        }
        assert!(Day::parse("2024-02-29").is_ok());
    }

    #[test]
    fn lays_out_months_as_a_wall_calendar_shows_them() {
        let y2026 = year_layout(2026);
        assert_eq!(y2026.len(), 12);
        // 1 January 2026 is a Thursday; February has 28 days and starts on a Sunday.
        assert_eq!(
            y2026[0],
            MonthLayout {
                month: 1,
                days: 31,
                first_weekday: 4
            }
        );
        assert_eq!(
            y2026[1],
            MonthLayout {
                month: 2,
                days: 28,
                first_weekday: 0
            }
        );
        assert_eq!(
            y2026[11],
            MonthLayout {
                month: 12,
                days: 31,
                first_weekday: 2
            }
        );
        // 2024 is a leap year; 1900 is not, 2000 is.
        assert_eq!(year_layout(2024)[1].days, 29);
        assert_eq!(year_layout(1900)[1].days, 28);
        assert_eq!(year_layout(2000)[1].days, 29);
        assert_eq!(year_layout(9999).len(), 12);
        assert!(year_layout(0).is_empty());
        assert!(year_layout(10_000).is_empty());
    }

    proptest! {
        #[test]
        fn a_year_is_365_or_366_days_and_each_month_starts_where_the_last_ended(year in 1i32..=9999) {
            let months = year_layout(year);
            prop_assert_eq!(months.len(), 12);
            let total: u32 = months.iter().map(|m| m.days).sum();
            let leap = (year % 4 == 0 && year % 100 != 0) || year % 400 == 0;
            prop_assert_eq!(total, if leap { 366 } else { 365 });
            for pair in months.windows(2) {
                prop_assert_eq!((pair[0].first_weekday + pair[0].days) % 7, pair[1].first_weekday);
            }
        }

        #[test]
        fn every_day_of_a_layout_reads_back_through_its_key(year in 1i32..=9999, pick in 0u32..366) {
            let months = year_layout(year);
            let month = &months[(pick % 12) as usize];
            let day = Day::from_ymd(year, month.month, pick % month.days + 1).unwrap();
            prop_assert_eq!(Day::parse(&day.key()).unwrap(), day);
        }

        #[test]
        fn never_panics_on_any_text(text in ".{0,16}") {
            let _ = Day::parse(&text);
        }
    }

    #[test]
    fn a_step_keeps_the_day_of_the_month_or_lands_on_the_last() {
        let day = |key: &str| Day::parse(key).unwrap();
        assert_eq!(day("2026-01-31").step(Span::Month, 1), Some(day("2026-02-28")));
        assert_eq!(day("2028-01-31").step(Span::Month, 1), Some(day("2028-02-29")));
        assert_eq!(day("2026-12-12").step(Span::Month, 1), Some(day("2027-01-12")));
        assert_eq!(day("2026-01-12").step(Span::Month, -1), Some(day("2025-12-12")));
        assert_eq!(day("2028-02-29").step(Span::Year, 1), Some(day("2029-02-28")));
        assert_eq!(day("2026-12-31").step(Span::Week, 1), Some(day("2027-01-07")));
        assert_eq!(day("2026-01-03").step(Span::Week, -1), Some(day("2025-12-27")));
        assert_eq!(day("9999-12-31").step(Span::Week, 1), None);
        assert_eq!(day("0001-01-01").step(Span::Month, -1), None);
    }

    #[test]
    fn a_week_is_seven_days_from_its_sunday() {
        let day = |key: &str| Day::parse(key).unwrap();
        let week: Vec<String> = day("2026-12-12").week().into_iter().map(Day::key).collect();
        assert_eq!(week.first().map(String::as_str), Some("2026-12-06"));
        assert_eq!(week.last().map(String::as_str), Some("2026-12-12"));
        let across: Vec<String> = day("2027-01-01").week().into_iter().map(Day::key).collect();
        assert_eq!(
            across,
            [
                "2026-12-27",
                "2026-12-28",
                "2026-12-29",
                "2026-12-30",
                "2026-12-31",
                "2027-01-01",
                "2027-01-02"
            ]
        );
    }

    proptest! {
        #[test]
        fn a_week_holds_its_day_once_and_steps_by_a_week(ordinal in 0i64..3_000_000) {
            let day = Day(NaiveDate::from_ymd_opt(1, 1, 1).unwrap() + chrono::Duration::days(ordinal));
            let week = day.week();
            prop_assert_eq!(week.len(), 7);
            prop_assert_eq!(week.iter().filter(|other| **other == day).count(), 1);
            prop_assert_eq!(week[0].weekday(), 0);
            for pair in week.windows(2) {
                prop_assert_eq!(pair[1].0 - pair[0].0, chrono::Duration::days(1));
            }
            if let Some(next) = day.step(Span::Week, 1) {
                prop_assert_eq!(next.week()[0].0 - week[0].0, chrono::Duration::days(7));
            }
        }

        #[test]
        fn a_month_step_there_and_back_returns_unless_it_was_clamped(ordinal in 0i64..3_000_000, by in -30i32..30) {
            let day = Day(NaiveDate::from_ymd_opt(1, 1, 1).unwrap() + chrono::Duration::days(ordinal));
            if let Some(there) = day.step(Span::Month, by) {
                let months = (i64::from(there.year()) * 12 + i64::from(there.month())) - (i64::from(day.year()) * 12 + i64::from(day.month()));
                prop_assert_eq!(months, i64::from(by));
                if day.day_of_month() <= 28 {
                    prop_assert_eq!(there.day_of_month(), day.day_of_month());
                    prop_assert_eq!(there.step(Span::Month, -by), Some(day));
                }
            }
        }
    }
}

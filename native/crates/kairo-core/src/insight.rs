//! "Your year": a few plain sentences about a year of moods, each said only when the days hold
//! it up. Arithmetic on the person's own grades, nothing more: no cause is named and nothing is
//! read into them.
//!
//! Fairness rules, in one place:
//! - Every comparison is of averages, so a 28-day February and a 31-day March weigh the same, and
//!   a day with no grade is left out rather than counted as low.
//! - Each side of a comparison needs enough graded days (the constants below), or nothing is said.
//! - "This time last year" compares the same stretch of both years: January 1 to today's date. A
//!   February 29 today looks back to February 28.
//! - A finished year is compared whole with the year before.
//! - The core reads no clock: `today` is the phone's local day, passed in.

use crate::{CoreError, Day, Mood, Store};

/// A month is ranked only with this many graded days.
pub const INSIGHT_MONTH_DAYS: usize = 10;
/// Months that must qualify before one is called the highest or the steadiest.
pub const INSIGHT_MONTHS: usize = 3;
/// Graded weekend days, and weekdays, before the two are compared.
pub const INSIGHT_WEEKEND_DAYS: usize = 8;
/// A weekend gap smaller than this, in points, is not said.
pub const INSIGHT_WEEKEND_GAP: u32 = 5;
/// Graded days each year needs in the stretch compared with last year.
pub const INSIGHT_YEAR_DAYS: usize = 20;
/// A change against last year this small is "about the same": a point or two is how much a single
/// grade moves an average of a few dozen days.
pub const INSIGHT_SAME_WITHIN: i32 = 2;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Insight {
    /// This stretch of the year against the same stretch the year before, in points, 0 when within
    /// `INSIGHT_SAME_WITHIN`. For a year still going the stretch ends today; for a finished year
    /// it is the whole year.
    SinceLastYear { change: i32, whole_year: bool },
    /// The month with the highest average, or the two that share it. Three or more sharing the
    /// top say nothing.
    HighestMonth {
        month: u32,
        also: Option<u32>,
        percent: u32,
    },
    /// The month whose days varied least, when it stands clearly apart.
    SteadiestMonth { month: u32 },
    /// Weekends (Saturday and Sunday) against weekdays, in points; positive when weekends were higher.
    Weekends { change: i32 },
}

fn average(moods: &[Mood]) -> Option<u32> {
    Mood::average(moods.iter().copied()).map(|(percent, _)| percent)
}

fn points(a: u32, b: u32) -> i32 {
    i32::try_from(a).unwrap_or(i32::MAX) - i32::try_from(b).unwrap_or(i32::MAX)
}

/// The spread of a month's grades: the standard deviation of their percents, in tenths of a point.
fn spread(moods: &[Mood]) -> u32 {
    let n = moods.len() as f64;
    let mean = moods.iter().map(|m| f64::from(m.percent())).sum::<f64>() / n;
    let variance = moods
        .iter()
        .map(|m| (f64::from(m.percent()) - mean).powi(2))
        .sum::<f64>()
        / n;
    (variance.sqrt() * 10.0).round() as u32
}

impl Store {
    /// What can fairly be said about `year`, in the order a person would read it.
    pub fn insights(&self, year: i32, today: Day) -> Result<Vec<Insight>, CoreError> {
        let mut days = self.year(year)?;
        days.retain(|(day, _)| *day <= today);
        let mut found = Vec::new();

        // The same stretch of the year before.
        if year <= today.year() {
            let whole_year = year < today.year();
            let end = |of: i32| -> Option<Day> {
                if whole_year {
                    Day::from_ymd(of, 12, 31)
                } else {
                    // Today's date in that year; February 29 becomes the 28th where there is none.
                    Day::from_ymd(of, today.month(), today.day_of_month())
                        .or_else(|| Day::from_ymd(of, today.month(), today.day_of_month() - 1))
                }
            };
            if let (Some(this_end), Some(last_end)) = (end(year), end(year - 1)) {
                let this: Vec<Mood> = days
                    .iter()
                    .filter(|(d, _)| *d <= this_end)
                    .map(|(_, m)| *m)
                    .collect();
                let last: Vec<Mood> = self
                    .year(year - 1)?
                    .into_iter()
                    .filter(|(d, _)| *d <= last_end)
                    .map(|(_, m)| m)
                    .collect();
                if this.len() >= INSIGHT_YEAR_DAYS
                    && last.len() >= INSIGHT_YEAR_DAYS
                    && let (Some(now), Some(then)) = (average(&this), average(&last))
                {
                    let change = points(now, then);
                    found.push(Insight::SinceLastYear {
                        change: if change.abs() <= INSIGHT_SAME_WITHIN {
                            0
                        } else {
                            change
                        },
                        whole_year,
                    });
                }
            }
        }

        // Months with enough days to rank.
        let mut months: Vec<(u32, Vec<Mood>)> = Vec::new();
        for month in 1..=12 {
            let moods: Vec<Mood> = days
                .iter()
                .filter(|(d, _)| d.month() == month)
                .map(|(_, m)| *m)
                .collect();
            if moods.len() >= INSIGHT_MONTH_DAYS {
                months.push((month, moods));
            }
        }
        if months.len() >= INSIGHT_MONTHS {
            let mut ranked: Vec<(u32, u32)> = months
                .iter()
                .filter_map(|(month, moods)| average(moods).map(|percent| (*month, percent)))
                .collect();
            ranked.sort_by(|a, b| b.1.cmp(&a.1).then(a.0.cmp(&b.0)));
            let top: Vec<u32> = ranked
                .iter()
                .take_while(|(_, p)| *p == ranked[0].1)
                .map(|(m, _)| *m)
                .collect();
            if top.len() <= 2 {
                found.push(Insight::HighestMonth {
                    month: top[0],
                    also: top.get(1).copied(),
                    percent: ranked[0].1,
                });
            }
            let mut steady: Vec<(u32, u32)> = months
                .iter()
                .map(|(month, moods)| (*month, spread(moods)))
                .collect();
            steady.sort_by(|a, b| a.1.cmp(&b.1).then(a.0.cmp(&b.0)));
            // Clearly steadier: at least two points less spread than the next month.
            if steady[0].1 + 20 <= steady[1].1 {
                found.push(Insight::SteadiestMonth { month: steady[0].0 });
            }
        }

        // Saturday and Sunday against Monday to Friday.
        let weekend: Vec<Mood> = days
            .iter()
            .filter(|(d, _)| matches!(d.weekday(), 0 | 6))
            .map(|(_, m)| *m)
            .collect();
        let weekday: Vec<Mood> = days
            .iter()
            .filter(|(d, _)| !matches!(d.weekday(), 0 | 6))
            .map(|(_, m)| *m)
            .collect();
        if weekend.len() >= INSIGHT_WEEKEND_DAYS
            && weekday.len() >= INSIGHT_WEEKEND_DAYS
            && let (Some(a), Some(b)) = (average(&weekend), average(&weekday))
            && a.abs_diff(b) >= INSIGHT_WEEKEND_GAP
        {
            found.push(Insight::Weekends { change: points(a, b) });
        }
        Ok(found)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use Mood::*;

    fn day(key: &str) -> Day {
        Day::parse(key).unwrap()
    }

    /// Grades every day from `first` to `last` with `grade(day)`.
    fn fill(store: &mut Store, first: &str, last: &str, grade: impl Fn(Day) -> Option<Mood>) {
        let mut each = day(first);
        let last = day(last);
        let mut at = 1;
        while each <= last {
            if let Some(mood) = grade(each) {
                store.set_mood(each, mood, at).unwrap();
                at += 1;
            }
            each = Day::from_ymd(each.year(), each.month(), each.day_of_month() + 1)
                .or_else(|| Day::from_ymd(each.year(), each.month() + 1, 1))
                .or_else(|| Day::from_ymd(each.year() + 1, 1, 1))
                .unwrap();
        }
    }

    #[test]
    fn a_new_person_hears_nothing() {
        let store = Store::open_in_memory().unwrap();
        assert!(store.insights(2026, day("2026-12-15")).unwrap().is_empty());
    }

    #[test]
    fn this_time_last_year_compares_the_same_stretch() {
        let mut store = Store::open_in_memory().unwrap();
        // 2025: B to June, then A+ to the year's end. Only January 1 to March 10 counts.
        fill(&mut store, "2025-01-01", "2025-06-30", |_| Some(B));
        fill(&mut store, "2025-07-01", "2025-12-31", |_| Some(APlus));
        fill(&mut store, "2026-01-01", "2026-03-10", |_| Some(A));
        let found = store.insights(2026, day("2026-03-10")).unwrap();
        assert!(
            found.contains(&Insight::SinceLastYear {
                change: 10,
                whole_year: false
            }),
            "{found:?}"
        );
        // A finished year is compared whole: 2025 averaged 90 (B and A+ halves), 2024 has nothing.
        assert!(
            !store
                .insights(2025, day("2026-03-10"))
                .unwrap()
                .iter()
                .any(|i| matches!(i, Insight::SinceLastYear { .. }))
        );
    }

    #[test]
    fn a_leap_day_looks_back_to_the_28th() {
        let mut store = Store::open_in_memory().unwrap();
        fill(&mut store, "2027-01-01", "2027-02-28", |_| Some(C));
        fill(&mut store, "2027-03-01", "2027-03-01", |_| Some(APlus));
        fill(&mut store, "2028-01-01", "2028-02-29", |_| Some(B));
        // The 2027 stretch ends February 28: March 1's A+ is not in it.
        let found = store.insights(2028, day("2028-02-29")).unwrap();
        assert!(
            found.contains(&Insight::SinceLastYear {
                change: 10,
                whole_year: false
            }),
            "{found:?}"
        );
    }

    #[test]
    fn too_few_days_say_nothing() {
        let mut store = Store::open_in_memory().unwrap();
        fill(&mut store, "2025-01-01", "2025-01-19", |_| Some(B));
        fill(&mut store, "2026-01-01", "2026-01-19", |_| Some(A));
        // 19 days a year, 9 or fewer a month apart from January, under the weekend bar on one side.
        assert!(store.insights(2026, day("2026-12-15")).unwrap().is_empty());
    }

    #[test]
    fn the_highest_and_steadiest_months_need_three_full_enough_months() {
        let mut store = Store::open_in_memory().unwrap();
        // January B (80), February A (90) every day, March alternating A+ and F (74): February
        // stands alone at the top.
        fill(&mut store, "2026-01-01", "2026-01-31", |_| Some(B));
        fill(&mut store, "2026-02-01", "2026-02-28", |_| Some(A));
        fill(&mut store, "2026-03-01", "2026-03-31", |d| {
            Some(if d.day_of_month() % 2 == 0 { APlus } else { F })
        });
        // April has only nine days: it is not ranked, even at A+.
        fill(&mut store, "2026-04-01", "2026-04-09", |_| Some(APlus));
        let found = store.insights(2026, day("2026-12-15")).unwrap();
        assert!(
            found.contains(&Insight::HighestMonth {
                month: 2,
                also: None,
                percent: 90
            }),
            "{found:?}"
        );
        // January and February both never varied: a tie, so neither is called steadiest.
        assert!(
            !found.iter().any(|i| matches!(i, Insight::SteadiestMonth { .. })),
            "{found:?}"
        );
    }

    #[test]
    fn two_months_share_the_top_and_three_name_none() {
        let mut store = Store::open_in_memory().unwrap();
        fill(&mut store, "2026-01-01", "2026-01-31", |_| Some(A));
        fill(&mut store, "2026-02-01", "2026-02-28", |_| Some(A));
        fill(&mut store, "2026-03-01", "2026-03-31", |d| {
            Some(if d.day_of_month() % 2 == 0 { APlus } else { C })
        });
        let found = store.insights(2026, day("2026-12-15")).unwrap();
        assert!(
            found.contains(&Insight::HighestMonth {
                month: 1,
                also: Some(2),
                percent: 90
            }),
            "{found:?}"
        );
        fill(&mut store, "2026-05-01", "2026-05-31", |_| Some(A));
        let found = store.insights(2026, day("2026-12-15")).unwrap();
        assert!(
            !found.iter().any(|i| matches!(i, Insight::HighestMonth { .. })),
            "{found:?}"
        );
        // January and February tie at no spread as well.
        assert!(
            !found.iter().any(|i| matches!(i, Insight::SteadiestMonth { .. })),
            "{found:?}"
        );
    }

    #[test]
    fn the_steadiest_month_stands_clearly_apart() {
        let mut store = Store::open_in_memory().unwrap();
        fill(&mut store, "2026-01-01", "2026-01-31", |_| Some(B));
        fill(&mut store, "2026-02-01", "2026-02-28", |d| {
            Some(if d.day_of_month() % 2 == 0 { APlus } else { C })
        });
        fill(&mut store, "2026-03-01", "2026-03-31", |d| {
            Some(if d.day_of_month() % 2 == 0 { A } else { D })
        });
        let found = store.insights(2026, day("2026-12-15")).unwrap();
        assert!(found.contains(&Insight::SteadiestMonth { month: 1 }), "{found:?}");
    }

    #[test]
    fn weekends_are_compared_when_both_sides_have_enough_days() {
        let mut store = Store::open_in_memory().unwrap();
        // March 2026: Sundays and Saturdays A, weekdays C.
        fill(&mut store, "2026-03-01", "2026-03-31", |d| {
            Some(if matches!(d.weekday(), 0 | 6) { A } else { C })
        });
        let found = store.insights(2026, day("2026-12-15")).unwrap();
        assert!(found.contains(&Insight::Weekends { change: 20 }), "{found:?}");
        // A gap under five points is not said.
        let mut close = Store::open_in_memory().unwrap();
        fill(&mut close, "2026-03-01", "2026-03-31", |d| {
            Some(if matches!(d.weekday(), 0 | 6) {
                B
            } else {
                if d.day_of_month() % 3 == 0 { A } else { B }
            })
        });
        assert!(
            !close
                .insights(2026, day("2026-12-15"))
                .unwrap()
                .iter()
                .any(|i| matches!(i, Insight::Weekends { .. }))
        );
    }

    /// A day after today can hold a grade: a file read in from a phone whose clock ran ahead, or
    /// a day graded in a time zone that is already tomorrow here. It is not in "this time last
    /// year", which ends today.
    #[test]
    fn a_day_graded_after_today_is_not_in_this_time_last_year() {
        let mut store = Store::open_in_memory().unwrap();
        fill(&mut store, "2025-01-01", "2025-01-30", |_| Some(B));
        fill(&mut store, "2026-01-01", "2026-01-30", |_| Some(B));
        // Tomorrow, A+, already in the store.
        fill(&mut store, "2026-01-31", "2026-01-31", |_| Some(APlus));
        let found = store.insights(2026, day("2026-01-30")).unwrap();
        assert!(
            found.contains(&Insight::SinceLastYear {
                change: 0,
                whole_year: false
            }),
            "{found:?}"
        );
        // Ten such days would lift the average five points if they counted.
        fill(&mut store, "2026-02-01", "2026-02-10", |_| Some(APlus));
        let found = store.insights(2026, day("2026-01-30")).unwrap();
        assert!(
            found.contains(&Insight::SinceLastYear {
                change: 0,
                whole_year: false
            }),
            "{found:?}"
        );
    }

    #[test]
    fn a_point_or_two_is_about_the_same() {
        let mut store = Store::open_in_memory().unwrap();
        // 2025: all B (80). 2026: B with one A+ in thirty days, 80.67, so 81: one point.
        fill(&mut store, "2025-01-01", "2025-01-30", |_| Some(B));
        fill(&mut store, "2026-01-01", "2026-01-30", |d| {
            Some(if d.day_of_month() == 1 { APlus } else { B })
        });
        let found = store.insights(2026, day("2026-01-30")).unwrap();
        assert!(
            found.contains(&Insight::SinceLastYear {
                change: 0,
                whole_year: false
            }),
            "{found:?}"
        );
        // Three A+ days in thirty: 82, two points, still the same. Six: 84, four points.
        for (lifted, said) in [(3, 0), (6, 4)] {
            let mut store = Store::open_in_memory().unwrap();
            fill(&mut store, "2025-01-01", "2025-01-30", |_| Some(B));
            fill(&mut store, "2026-01-01", "2026-01-30", |d| {
                Some(if d.day_of_month() <= lifted { APlus } else { B })
            });
            let found = store.insights(2026, day("2026-01-30")).unwrap();
            assert!(
                found.contains(&Insight::SinceLastYear {
                    change: said,
                    whole_year: false
                }),
                "{found:?}"
            );
        }
    }

    #[test]
    fn missing_days_count_as_nothing_not_as_low() {
        let mut store = Store::open_in_memory().unwrap();
        // Every other day graded A in both years: the gaps change nothing.
        fill(&mut store, "2025-01-01", "2025-03-31", |d| {
            (d.day_of_month() % 2 == 0).then_some(A)
        });
        fill(&mut store, "2026-01-01", "2026-03-31", |_| Some(A));
        let found = store.insights(2026, day("2026-03-31")).unwrap();
        assert!(
            found.contains(&Insight::SinceLastYear {
                change: 0,
                whole_year: false
            }),
            "{found:?}"
        );
    }
}

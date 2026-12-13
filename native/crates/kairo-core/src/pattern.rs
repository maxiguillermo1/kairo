//! Which habit the better days have in common: the one quiet insight the year map shows.
//!
//! It compares the average mood of days a habit was checked off with days it was not. It says the
//! two went together, never that one caused the other.

use std::collections::BTreeSet;

use crate::{Day, Habit, Mood};

/// Each side needs this many graded days before a difference means anything.
pub const PATTERN_MIN_DAYS: usize = 5;
/// A gap smaller than this, in percent, is noise and is not shown.
pub const PATTERN_MIN_GAP: u32 = 5;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Pattern {
    pub habit: Habit,
    /// Average percent on days the habit was checked off.
    pub with: u32,
    /// Average percent on the other graded days.
    pub without: u32,
    /// How many graded days had the habit.
    pub days_with: usize,
}

/// The habit whose days were graded highest above the rest, if any clears both bars. A tie goes
/// to the habit listed first.
pub fn strongest_pattern(days: &[(Day, Mood)], checked: &BTreeSet<(Day, Habit)>) -> Option<Pattern> {
    let mut best: Option<Pattern> = None;
    for habit in Habit::ALL {
        let (on, off): (Vec<_>, Vec<_>) = days.iter().partition(|(day, _)| checked.contains(&(*day, habit)));
        if on.len() < PATTERN_MIN_DAYS || off.len() < PATTERN_MIN_DAYS {
            continue;
        }
        let (Some((with, _)), Some((without, _))) = (
            Mood::average(on.iter().map(|(_, mood)| *mood)),
            Mood::average(off.iter().map(|(_, mood)| *mood)),
        ) else {
            continue;
        };
        if with < without + PATTERN_MIN_GAP {
            continue;
        }
        if best.is_none_or(|b| with - without > b.with - b.without) {
            best = Some(Pattern {
                habit,
                with,
                without,
                days_with: on.len(),
            });
        }
    }
    best
}

#[cfg(test)]
mod tests {
    use super::*;

    fn days(moods: &[Mood]) -> Vec<(Day, Mood)> {
        moods
            .iter()
            .enumerate()
            .map(|(i, mood)| (Day::from_ymd(2026, 3, 1 + i as u32).unwrap(), *mood))
            .collect()
    }

    fn checks(list: &[(Day, Mood)], habit: Habit, which: &[usize]) -> BTreeSet<(Day, Habit)> {
        which.iter().map(|&i| (list[i].0, habit)).collect()
    }

    #[test]
    fn the_habit_on_the_better_days_is_found() {
        use Mood::*;
        let list = days(&[A, A, A, A, A, C, C, C, C, C]);
        let found = strongest_pattern(&list, &checks(&list, Habit::Workout, &[0, 1, 2, 3, 4])).unwrap();
        assert_eq!(
            found,
            Pattern {
                habit: Habit::Workout,
                with: 90,
                without: 70,
                days_with: 5
            }
        );
    }

    #[test]
    fn too_few_days_on_either_side_shows_nothing() {
        use Mood::*;
        let list = days(&[A, A, A, A, C, C, C, C, C, C]);
        assert_eq!(
            strongest_pattern(&list, &checks(&list, Habit::Workout, &[0, 1, 2, 3])),
            None
        );
        let list = days(&[A, A, A, A, A, A, C, C, C, C]);
        assert_eq!(
            strongest_pattern(&list, &checks(&list, Habit::Workout, &[0, 1, 2, 3, 4, 5])),
            None
        );
    }

    #[test]
    fn a_small_or_worse_gap_shows_nothing() {
        use Mood::*;
        // 90 against 86: under the bar.
        let list = days(&[A, A, A, A, A, A, A, A, A, B]);
        assert_eq!(
            strongest_pattern(&list, &checks(&list, Habit::Meditate, &[0, 1, 2, 3, 4])),
            None
        );
        // The habit's days were the worse ones.
        let list = days(&[C, C, C, C, C, A, A, A, A, A]);
        assert_eq!(
            strongest_pattern(&list, &checks(&list, Habit::Meditate, &[0, 1, 2, 3, 4])),
            None
        );
    }

    #[test]
    fn the_widest_gap_wins_and_a_tie_goes_to_the_first_habit() {
        use Mood::*;
        let list = days(&[APlus, APlus, APlus, APlus, APlus, A, A, A, A, A, C, C, C, C, C]);
        let mut checked = checks(&list, Habit::ReadBook, &[5, 6, 7, 8, 9]);
        checked.extend(checks(&list, Habit::Meditate, &[0, 1, 2, 3, 4]));
        assert_eq!(strongest_pattern(&list, &checked).unwrap().habit, Habit::Meditate);

        let mut tied = checks(&list, Habit::Journaling, &[0, 1, 2, 3, 4]);
        tied.extend(checks(&list, Habit::ReadBook, &[0, 1, 2, 3, 4]));
        assert_eq!(strongest_pattern(&list, &tied).unwrap().habit, Habit::ReadBook);
    }

    #[test]
    fn no_days_shows_nothing() {
        assert_eq!(strongest_pattern(&[], &BTreeSet::new()), None);
    }
}

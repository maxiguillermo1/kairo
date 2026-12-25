use std::collections::BTreeMap;

use rusqlite::params;

use crate::{CoreError, Day, Habit, Store};

/// The most lobes a day's shape grows. Past this a fuller day looks the same: more would not be
/// seen at the size a day is drawn in the year.
pub const PETALS_MOST: u32 = 12;

/// How a day's shape is drawn from how much it holds, as Maxi's design draws a day from its
/// events (measured from his film, 2026-12-24): one thing is a circle, and n things are a shape of
/// 2n lobes. In Kairo the mood is the first thing, so a day with only a mood is a circle, which is
/// 0 here, and each moment kept besides it adds two lobes: 4, 6, 8, up to `PETALS_MOST`.
pub fn petals(moments: u32) -> u32 {
    if moments == 0 {
        0
    } else {
        moments.saturating_add(1).saturating_mul(2).min(PETALS_MOST)
    }
}

impl Store {
    /// For each day from `first` to `last` that holds any: how many things it holds besides its
    /// mood. A note is one. So is each habit checked off that still shows, each reminder done and
    /// each goal shown up for. Photos are files and are counted by the caller.
    pub fn moments(&self, first: Day, last: Day) -> Result<BTreeMap<Day, u32>, CoreError> {
        let range = params![first.key(), last.key()];
        let mut found: BTreeMap<Day, u32> = BTreeMap::new();
        let mut add = |date: String, count: u32| -> Result<(), CoreError> {
            let day = Day::parse(&date).map_err(|_| CoreError::Corrupt(date))?;
            *found.entry(day).or_default() += count;
            Ok(())
        };

        let mut notes = self
            .conn
            .prepare_cached("SELECT date FROM mood_entries WHERE date BETWEEN ?1 AND ?2 AND note != ''")?;
        for date in notes.query_map(range, |row| row.get::<_, String>(0))? {
            add(date?, 1)?;
        }
        // A habit the person has hidden does not show on the day, so it does not shape it.
        let mut checks = self.conn.prepare_cached(
            "SELECT date, habit_id FROM habit_checks AS c WHERE date BETWEEN ?1 AND ?2 AND checked = 1
             AND NOT EXISTS (SELECT 1 FROM habit_tracking AS t WHERE t.habit_id = c.habit_id AND t.tracked = 0)",
        )?;
        let rows = checks.query_map(range, |row| {
            Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))
        })?;
        for row in rows {
            let (date, id) = row?;
            // An id from a newer build is left in the file and not counted.
            if Habit::parse(&id).is_ok() {
                add(date, 1)?;
            }
        }
        for counted in [
            "SELECT date, count(*) FROM reminders WHERE date BETWEEN ?1 AND ?2 AND done = 1 AND deleted_at_ms IS NULL GROUP BY date",
            "SELECT date, count(*) FROM goal_progress WHERE date BETWEEN ?1 AND ?2 AND value > 0 GROUP BY date",
        ] {
            let mut statement = self.conn.prepare_cached(counted)?;
            let rows =
                statement.query_map(range, |row| Ok((row.get::<_, String>(0)?, row.get::<_, u32>(1)?)))?;
            for row in rows {
                let (date, count) = row?;
                add(date, count)?;
            }
        }
        Ok(found)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::Mood;

    fn day(n: u32) -> Day {
        Day::from_ymd(2026, 3, n).unwrap()
    }

    #[test]
    fn a_day_with_only_a_mood_is_a_circle_and_each_moment_changes_the_shape() {
        assert_eq!(petals(0), 0);
        assert_eq!(
            (1..=8).map(petals).collect::<Vec<_>>(),
            [4, 6, 8, 10, 12, 12, 12, 12]
        );
        assert_eq!(petals(u32::MAX), PETALS_MOST);
    }

    #[test]
    fn a_day_counts_its_note_habits_done_reminders_done_and_goals_shown_up_for() {
        let mut store = Store::open_in_memory().unwrap();
        store.set_mood(day(1), Mood::B, 1).unwrap();
        store.set_mood(day(2), Mood::A, 2).unwrap();
        assert!(
            store.moments(day(1), day(31)).unwrap().is_empty(),
            "a mood alone is no moment"
        );

        store.set_note(day(2), "kept", 3).unwrap();
        store.set_habit_checked(day(2), Habit::Workout, true, 4).unwrap();
        store
            .set_habit_checked(day(2), Habit::DrinkWater, true, 5)
            .unwrap();
        let reminder = store.add_reminder(day(2), "call", "r1", 6).unwrap();
        let open = store.add_reminder(day(2), "not done", "r2", 7).unwrap();
        store.set_reminder_done(&reminder.id, true, 8).unwrap();
        assert_eq!(
            store.moments(day(1), day(31)).unwrap(),
            BTreeMap::from([(day(2), 4)])
        );

        // Each can be taken back.
        store.set_note(day(2), "", 9).unwrap();
        store
            .set_habit_checked(day(2), Habit::Workout, false, 10)
            .unwrap();
        store.set_reminder_done(&open.id, true, 11).unwrap();
        store.delete_reminder(&reminder.id, 12).unwrap();
        assert_eq!(
            store.moments(day(1), day(31)).unwrap(),
            BTreeMap::from([(day(2), 2)])
        );
        assert!(
            store.moments(day(3), day(31)).unwrap().is_empty(),
            "outside the range asked for"
        );
    }

    #[test]
    fn a_hidden_habit_does_not_shape_the_day_and_does_again_when_shown() {
        let mut store = Store::open_in_memory().unwrap();
        store.set_mood(day(5), Mood::B, 1).unwrap();
        store.set_habit_checked(day(5), Habit::Workout, true, 2).unwrap();
        store.set_habit_tracked(Habit::Workout, false, 3).unwrap();
        assert!(store.moments(day(1), day(31)).unwrap().is_empty());
        store.set_habit_tracked(Habit::Workout, true, 4).unwrap();
        assert_eq!(
            store.moments(day(1), day(31)).unwrap(),
            BTreeMap::from([(day(5), 1)])
        );
    }
}

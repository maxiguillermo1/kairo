use std::collections::BTreeMap;

use rusqlite::params;

use crate::{CoreError, Day, Habit, Store};

/// What a day holds besides its mood.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct Held {
    /// How many things: a note, each habit checked off that still shows, each reminder done and
    /// each goal shown up for.
    pub count: u32,
    pub note: bool,
    pub habit: bool,
    /// A reminder done or a goal shown up for.
    pub task: bool,
}

impl Store {
    /// For each day from `first` to `last` that holds any: what it holds besides its mood. Photos
    /// are files and are counted by the caller.
    pub fn held(&self, first: Day, last: Day) -> Result<BTreeMap<Day, Held>, CoreError> {
        let range = params![first.key(), last.key()];
        let mut found: BTreeMap<Day, Held> = BTreeMap::new();
        let mut add = |date: String, count: u32, mark: fn(&mut Held)| -> Result<(), CoreError> {
            let day = Day::parse(&date).map_err(|_| CoreError::Corrupt(date))?;
            let held = found.entry(day).or_default();
            held.count += count;
            mark(held);
            Ok(())
        };

        let mut notes = self
            .conn
            .prepare_cached("SELECT date FROM mood_entries WHERE date BETWEEN ?1 AND ?2 AND note != ''")?;
        for date in notes.query_map(range, |row| row.get::<_, String>(0))? {
            add(date?, 1, |held| held.note = true)?;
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
                add(date, 1, |held| held.habit = true)?;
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
                add(date, count, |held| held.task = true)?;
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

    fn counts(store: &Store, from: u32) -> BTreeMap<Day, u32> {
        let held = store.held(day(from), day(31)).unwrap();
        held.into_iter().map(|(day, held)| (day, held.count)).collect()
    }

    /// Each kind of thing is told apart, and an open reminder is nothing yet.
    #[test]
    fn a_day_says_which_kinds_of_things_it_holds() {
        let mut store = Store::open_in_memory().unwrap();
        for n in 1..=4 {
            store.set_mood(day(n), Mood::B, 1).unwrap();
        }
        store.set_note(day(1), "kept", 2).unwrap();
        store.set_habit_checked(day(2), Habit::Workout, true, 3).unwrap();
        let done = store.add_reminder(day(3), "call", "r1", 4).unwrap();
        store.set_reminder_done(&done.id, true, 5).unwrap();
        store.add_reminder(day(4), "still open", "r2", 6).unwrap();
        let kinds = |held: &Held| (held.note, held.habit, held.task);
        let held = store.held(day(1), day(31)).unwrap();
        assert_eq!(kinds(&held[&day(1)]), (true, false, false));
        assert_eq!(kinds(&held[&day(2)]), (false, true, false));
        assert_eq!(kinds(&held[&day(3)]), (false, false, true));
        assert!(!held.contains_key(&day(4)));
    }

    #[test]
    fn a_day_counts_its_note_habits_done_reminders_done_and_goals_shown_up_for() {
        let mut store = Store::open_in_memory().unwrap();
        store.set_mood(day(1), Mood::B, 1).unwrap();
        store.set_mood(day(2), Mood::A, 2).unwrap();
        assert!(counts(&store, 1).is_empty(), "a mood alone is no moment");

        store.set_note(day(2), "kept", 3).unwrap();
        store.set_habit_checked(day(2), Habit::Workout, true, 4).unwrap();
        store
            .set_habit_checked(day(2), Habit::DrinkWater, true, 5)
            .unwrap();
        let reminder = store.add_reminder(day(2), "call", "r1", 6).unwrap();
        let open = store.add_reminder(day(2), "not done", "r2", 7).unwrap();
        store.set_reminder_done(&reminder.id, true, 8).unwrap();
        assert_eq!(counts(&store, 1), BTreeMap::from([(day(2), 4)]));

        // Each can be taken back.
        store.set_note(day(2), "", 9).unwrap();
        store
            .set_habit_checked(day(2), Habit::Workout, false, 10)
            .unwrap();
        store.set_reminder_done(&open.id, true, 11).unwrap();
        store.delete_reminder(&reminder.id, 12).unwrap();
        assert_eq!(counts(&store, 1), BTreeMap::from([(day(2), 2)]));
        assert!(counts(&store, 3).is_empty(), "outside the range asked for");
    }

    #[test]
    fn a_hidden_habit_does_not_shape_the_day_and_does_again_when_shown() {
        let mut store = Store::open_in_memory().unwrap();
        store.set_mood(day(5), Mood::B, 1).unwrap();
        store.set_habit_checked(day(5), Habit::Workout, true, 2).unwrap();
        store.set_habit_tracked(Habit::Workout, false, 3).unwrap();
        assert!(counts(&store, 1).is_empty());
        store.set_habit_tracked(Habit::Workout, true, 4).unwrap();
        assert_eq!(counts(&store, 1), BTreeMap::from([(day(5), 1)]));
    }
}

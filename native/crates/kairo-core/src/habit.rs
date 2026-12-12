use crate::CoreError;

/// The habits a day can be checked off for. The stored id never changes once a build has shipped it.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, PartialOrd, Ord)]
pub enum Habit {
    Workout,
    ReadBook,
    Meditate,
    DrinkWater,
    Journaling,
    EarlyWake,
    NoJunkFood,
}

impl Habit {
    pub const ALL: [Habit; 7] = [
        Habit::Workout,
        Habit::ReadBook,
        Habit::Meditate,
        Habit::DrinkWater,
        Habit::Journaling,
        Habit::EarlyWake,
        Habit::NoJunkFood,
    ];

    /// The id in the file, the same ids the React Native app stored.
    pub fn id(self) -> &'static str {
        match self {
            Habit::Workout => "workout",
            Habit::ReadBook => "read_book",
            Habit::Meditate => "meditate",
            Habit::DrinkWater => "drink_water",
            Habit::Journaling => "journaling",
            Habit::EarlyWake => "early_wake",
            Habit::NoJunkFood => "no_junk_food",
        }
    }

    pub fn label(self) -> &'static str {
        match self {
            Habit::Workout => "Workout",
            Habit::ReadBook => "Read Book",
            Habit::Meditate => "Meditate",
            Habit::DrinkWater => "Drink Water",
            Habit::Journaling => "Journaling",
            Habit::EarlyWake => "Early Wake Up",
            Habit::NoJunkFood => "No Junk Food",
        }
    }

    pub fn parse(id: &str) -> Result<Habit, CoreError> {
        Habit::ALL
            .into_iter()
            .find(|habit| habit.id() == id)
            .ok_or_else(|| CoreError::BadHabit(id.to_owned()))
    }
}

/// One habit on one day: whether it shows (tracked) and whether the day has it checked off.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct HabitDay {
    pub habit: Habit,
    pub tracked: bool,
    pub checked: bool,
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::HashSet;

    #[test]
    fn every_habit_reads_back_through_its_id_and_ids_are_all_different() {
        for habit in Habit::ALL {
            assert_eq!(Habit::parse(habit.id()).ok(), Some(habit));
            assert!(!habit.label().is_empty());
        }
        assert_eq!(
            Habit::ALL.iter().map(|h| h.id()).collect::<HashSet<_>>().len(),
            Habit::ALL.len()
        );
        assert!(Habit::parse("Workout").is_err());
        assert!(Habit::parse("").is_err());
    }
}

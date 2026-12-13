//! The Steps habit: today's steps from the Health app against a goal the person sets. The count is
//! read on the phone by the app and handed in; the core keeps only whether Steps shows and the
//! goal, and says whether a count meets it. No step count is stored, synced or sent anywhere.

use rusqlite::{OptionalExtension, params};

use crate::{CoreError, Store};

/// Whether the Steps habit shows, and its daily goal.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct StepsGoal {
    pub shown: bool,
    pub goal: u32,
}

impl StepsGoal {
    /// Ten thousand, the goal most step counters start with.
    pub const DEFAULT_GOAL: u32 = 10_000;
    /// The goals a person can set, in steps of `STEP`.
    pub const LOWEST: u32 = 1_000;
    pub const HIGHEST: u32 = 50_000;
    pub const STEP: u32 = 500;

    /// True when `count` meets the goal.
    pub fn reached(self, count: u32) -> bool {
        count >= self.goal
    }

    /// A goal held to the range and to whole steps of 500, nearest first, halves up.
    pub fn clamp(goal: u32) -> u32 {
        let rounded = goal.saturating_add(Self::STEP / 2) / Self::STEP * Self::STEP;
        rounded.clamp(Self::LOWEST, Self::HIGHEST)
    }
}

const SHOWN_KEY: &str = "steps_shown";
const GOAL_KEY: &str = "steps_goal";

impl Store {
    pub fn steps_goal(&self) -> Result<StepsGoal, CoreError> {
        let read = |key: &str| -> Result<Option<String>, CoreError> {
            Ok(self
                .conn
                .query_row(
                    "SELECT value FROM kairo_meta WHERE key = ?1",
                    params![key],
                    |row| row.get(0),
                )
                .optional()?)
        };
        let shown = read(SHOWN_KEY)?.is_some_and(|value| value == "1");
        let goal = match read(GOAL_KEY)? {
            Some(text) => StepsGoal::clamp(
                text.parse()
                    .map_err(|_| CoreError::Corrupt(GOAL_KEY.to_owned()))?,
            ),
            None => StepsGoal::DEFAULT_GOAL,
        };
        Ok(StepsGoal { shown, goal })
    }

    /// Shows or hides Steps and sets its goal, held to the range. Returns what is kept.
    pub fn set_steps_goal(&mut self, wanted: StepsGoal) -> Result<StepsGoal, CoreError> {
        let kept = StepsGoal {
            shown: wanted.shown,
            goal: StepsGoal::clamp(wanted.goal),
        };
        let tx = self.conn.transaction()?;
        for (key, value) in [
            (
                SHOWN_KEY,
                if kept.shown {
                    "1".to_owned()
                } else {
                    "0".to_owned()
                },
            ),
            (GOAL_KEY, kept.goal.to_string()),
        ] {
            tx.execute(
                "INSERT INTO kairo_meta (key, value) VALUES (?1, ?2) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
                params![key, value],
            )?;
        }
        tx.commit()?;
        Ok(kept)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn steps_start_hidden_at_ten_thousand_and_keep_what_is_set() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("kairo.db");
        let mut store = Store::open(&path).unwrap();
        assert_eq!(
            store.steps_goal().unwrap(),
            StepsGoal {
                shown: false,
                goal: 10_000
            }
        );
        let kept = store
            .set_steps_goal(StepsGoal {
                shown: true,
                goal: 7_600,
            })
            .unwrap();
        assert_eq!(
            kept,
            StepsGoal {
                shown: true,
                goal: 7_500
            }
        );
        drop(store);
        assert_eq!(Store::open(&path).unwrap().steps_goal().unwrap(), kept);
    }

    #[test]
    fn a_goal_is_held_to_the_range_in_steps_of_five_hundred() {
        assert_eq!(StepsGoal::clamp(0), 1_000);
        assert_eq!(StepsGoal::clamp(1_249), 1_000);
        assert_eq!(StepsGoal::clamp(1_250), 1_500);
        assert_eq!(StepsGoal::clamp(8_000), 8_000);
        assert_eq!(StepsGoal::clamp(u32::MAX), 50_000);
    }

    #[test]
    fn the_goal_is_reached_at_the_goal_and_not_one_step_before() {
        let goal = StepsGoal {
            shown: true,
            goal: 8_000,
        };
        assert!(!goal.reached(0));
        assert!(!goal.reached(7_999));
        assert!(goal.reached(8_000));
        assert!(goal.reached(u32::MAX));
    }

    #[test]
    fn clear_all_keeps_the_steps_choice() {
        let mut store = Store::open_in_memory().unwrap();
        store
            .set_steps_goal(StepsGoal {
                shown: true,
                goal: 6_000,
            })
            .unwrap();
        store.clear_all().unwrap();
        assert_eq!(
            store.steps_goal().unwrap(),
            StepsGoal {
                shown: true,
                goal: 6_000
            }
        );
    }
}

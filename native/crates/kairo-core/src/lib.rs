//! Kairo's core: calendar days, mood grades, notes, and the SQLite file that keeps them.
//!
//! The iPhone app draws and asks; everything about what a day holds is decided here, so it can be
//! tested on any machine. Nothing in this crate reads the clock or the network: callers pass the
//! time in, and `ChangeClock` turns it into a time later changes can be ordered by.

mod carry;
mod clock;
mod compare;
mod day;
mod error;
mod evening;
mod export;
mod fullness;
mod goal;
mod goal_file;
mod habit;
mod import;
mod insight;
mod mood;
mod pattern;
mod photos;
mod rescue;
mod simulate;
mod steps;
mod store;

pub use carry::{CarriedDay, CarriedGrade, CarriedNote};
pub use clock::{ChangeClock, LATEST_SEEN_MS, LATEST_TIME_MS};
pub use day::{Day, MonthLayout, Span, year_layout};
pub use error::CoreError;
pub use evening::{EVENINGS_AHEAD, evenings};
pub use fullness::pages;
pub use goal::{
    GOAL_LOG_NOTE_MAX_CHARS, GOAL_TITLE_MAX_CHARS, Goal, GoalCategory, GoalDetails, GoalFrequency, GoalKind,
    GoalLength, GoalLog, GoalProgress, GoalStatus,
};
pub use goal_file::{GoalsMerged, ImportedGoal};
pub use habit::{Habit, HabitDay};
pub use import::{
    ImportSummary, ImportedCheckOff, ImportedDay, ImportedReminder, ImportedTracking, LeftOut,
    ReactNativeExport,
};
pub use insight::{
    INSIGHT_MONTH_DAYS, INSIGHT_MONTHS, INSIGHT_WEEKEND_DAYS, INSIGHT_WEEKEND_GAP, INSIGHT_YEAR_DAYS, Insight,
};
pub use mood::Mood;
pub use pattern::{PATTERN_MIN_DAYS, PATTERN_MIN_GAP, Pattern, strongest_pattern};
pub use photos::PhotoStore;
pub use rescue::Opened;
pub use simulate::{Simulated, simulate};
pub use steps::StepsGoal;
pub use store::{
    Entry, MINUTES_IN_A_DAY, NOTE_MAX_CHARS, REMINDER_TITLE_MAX_CHARS, Reminder, Store, normalize_note,
    typed_note,
};

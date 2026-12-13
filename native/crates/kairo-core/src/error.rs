use thiserror::Error;

#[derive(Debug, Error)]
pub enum CoreError {
    #[error("\"{0}\" is not a calendar day written as YYYY-MM-DD")]
    BadDay(String),
    #[error("\"{0}\" is not a mood grade")]
    BadMood(String),
    #[error("\"{0}\" is not a habit this build knows")]
    BadHabit(String),
    #[error("a reminder needs a few words")]
    EmptyReminder,
    #[error("{0} is not a time of day in minutes after midnight")]
    BadReminderTime(u16),
    #[error("that reminder is no longer there")]
    NoSuchReminder,
    #[error("a goal needs a title")]
    EmptyGoalTitle,
    #[error("{0} is not an amount a goal can log: it must be a number, 0 or more")]
    BadGoalValue(f64),
    #[error("that goal is no longer there")]
    NoSuchGoal,
    #[error("{0} has no mood yet, and a note needs one")]
    NeedsMood(String),
    #[error("this file was written by a newer Kairo (schema {found}, this build knows {known})")]
    NewerSchema { found: i64, known: i64 },
    #[error("this is not a Kairo export this build can read: {0}")]
    BadImport(String),
    #[error("the stored data for {0} cannot be read")]
    Corrupt(String),
    #[error("a photo file could not be read or written: {0}")]
    Files(String),
    #[error("storage failed: {0}")]
    Storage(#[from] rusqlite::Error),
}

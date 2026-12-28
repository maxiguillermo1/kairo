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
    /// The phone is full. The change was not made, in whole.
    #[error("This iPhone is out of space, so that was not saved. Free some space and try again.")]
    NoSpace,
    #[error("storage failed: {0}")]
    Storage(rusqlite::Error),
}

impl From<rusqlite::Error> for CoreError {
    /// SQLite's "database or disk is full" is the phone being full, said in words a person can act on.
    fn from(err: rusqlite::Error) -> Self {
        match err {
            // A full disk is also met as SQLITE_IOERR_SHMSIZE: no room for the log's index.
            rusqlite::Error::SqliteFailure(inner, _)
                if inner.code == rusqlite::ErrorCode::DiskFull
                    || inner.extended_code == rusqlite::ffi::SQLITE_IOERR_SHMSIZE =>
            {
                CoreError::NoSpace
            }
            other => CoreError::Storage(other),
        }
    }
}

impl CoreError {
    /// A file beside the store (a photo, the safety copy) that could not be read or written.
    pub(crate) fn files(err: &std::io::Error) -> CoreError {
        if err.kind() == std::io::ErrorKind::StorageFull {
            CoreError::NoSpace
        } else {
            CoreError::Files(err.to_string())
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_full_phone_is_said_as_one_whether_sqlite_or_a_file_met_it() {
        let full = std::io::Error::from(std::io::ErrorKind::StorageFull);
        assert!(matches!(CoreError::files(&full), CoreError::NoSpace));
        let other = std::io::Error::from(std::io::ErrorKind::PermissionDenied);
        assert!(matches!(CoreError::files(&other), CoreError::Files(_)));

        let sqlite =
            rusqlite::Error::SqliteFailure(rusqlite::ffi::Error::new(rusqlite::ffi::SQLITE_FULL), None);
        assert!(matches!(CoreError::from(sqlite), CoreError::NoSpace));
        let busy =
            rusqlite::Error::SqliteFailure(rusqlite::ffi::Error::new(rusqlite::ffi::SQLITE_BUSY), None);
        assert!(matches!(CoreError::from(busy), CoreError::Storage(_)));
    }
}

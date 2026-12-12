//! Kairo's core for the iPhone app, through UniFFI.
//!
//! Swift draws the screens and asks which day it is. What a day holds, what a change stamps, and
//! what the year map shows are decided in `kairo-core`. This crate is the edge: it turns text into
//! days, reads the phone's clock, and holds the one open store behind a lock.

// UniFFI generates the C functions Swift calls. That generated code is this crate's only unsafe code.
#![allow(unsafe_code)]

use std::path::PathBuf;
use std::sync::{Arc, Mutex, MutexGuard};
use std::time::{SystemTime, UNIX_EPOCH};

use kairo_core::{CoreError, Day, Entry, Mood, Store};

uniffi::setup_scaffolding!();

#[derive(Debug, thiserror::Error, uniffi::Error)]
pub enum KairoError {
    /// The app asked for something that is not a day, or a note on a day with no mood.
    #[error("{message}")]
    BadRequest { message: String },
    /// The file could not be read or written. Nothing was changed.
    #[error("{message}")]
    Storage { message: String },
}

impl From<CoreError> for KairoError {
    fn from(err: CoreError) -> Self {
        let message = err.to_string();
        match err {
            CoreError::BadDay(_) | CoreError::BadMood(_) | CoreError::NeedsMood(_) => {
                Self::BadRequest { message }
            }
            CoreError::NewerSchema { .. } | CoreError::Corrupt(_) | CoreError::Storage(_) => {
                Self::Storage { message }
            }
        }
    }
}

/// A day's grade, best first.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, uniffi::Enum)]
pub enum MoodGrade {
    APlus,
    A,
    B,
    C,
    D,
    F,
}

impl From<Mood> for MoodGrade {
    fn from(mood: Mood) -> Self {
        match mood {
            Mood::APlus => Self::APlus,
            Mood::A => Self::A,
            Mood::B => Self::B,
            Mood::C => Self::C,
            Mood::D => Self::D,
            Mood::F => Self::F,
        }
    }
}

impl From<MoodGrade> for Mood {
    fn from(grade: MoodGrade) -> Self {
        match grade {
            MoodGrade::APlus => Self::APlus,
            MoodGrade::A => Self::A,
            MoodGrade::B => Self::B,
            MoodGrade::C => Self::C,
            MoodGrade::D => Self::D,
            MoodGrade::F => Self::F,
        }
    }
}

/// One day as the person left it. `day` is `YYYY-MM-DD`.
#[derive(Debug, Clone, PartialEq, Eq, uniffi::Record)]
pub struct DayEntry {
    pub day: String,
    pub mood: MoodGrade,
    pub note: String,
    pub updated_at_ms: i64,
}

impl From<Entry> for DayEntry {
    fn from(entry: Entry) -> Self {
        Self {
            day: entry.day.key(),
            mood: entry.mood.into(),
            note: entry.note,
            updated_at_ms: entry.updated_at_ms,
        }
    }
}

/// One colored cell of the year map.
#[derive(Debug, Clone, PartialEq, Eq, uniffi::Record)]
pub struct DayMood {
    pub day: String,
    /// 1 for January.
    pub month: u32,
    pub day_of_month: u32,
    pub mood: MoodGrade,
}

/// What a calendar needs to draw one month.
#[derive(Debug, Clone, Copy, PartialEq, Eq, uniffi::Record)]
pub struct MonthShape {
    /// 1 for January.
    pub month: u32,
    pub days: u32,
    /// 0 for Sunday through 6 for Saturday.
    pub first_weekday: u32,
}

/// A whole year: the shape of its twelve months and the days that have a mood, in calendar order.
#[derive(Debug, Clone, PartialEq, Eq, uniffi::Record)]
pub struct YearMap {
    pub year: i32,
    pub months: Vec<MonthShape>,
    pub days: Vec<DayMood>,
}

/// The most characters a note keeps.
#[uniffi::export]
pub fn note_max_chars() -> u32 {
    u32::try_from(kairo_core::NOTE_MAX_CHARS).unwrap_or(u32::MAX)
}

/// The open store. Safe to call from any thread; calls take turns.
#[derive(uniffi::Object)]
pub struct Kairo {
    store: Mutex<Store>,
}

fn wall_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |since| i64::try_from(since.as_millis()).unwrap_or(i64::MAX))
}

impl Kairo {
    fn store(&self) -> Result<MutexGuard<'_, Store>, KairoError> {
        self.store.lock().map_err(|_| KairoError::Storage {
            message: "an earlier change failed partway; open Kairo again".to_owned(),
        })
    }
}

#[uniffi::export]
impl Kairo {
    /// Opens the file at `path`, making it when it is not there. Its folder must exist.
    #[uniffi::constructor]
    pub fn open(path: String) -> Result<Arc<Self>, KairoError> {
        Ok(Arc::new(Self {
            store: Mutex::new(Store::open(&PathBuf::from(path))?),
        }))
    }

    /// The day's entry, or nothing when the day has no mood.
    pub fn entry(&self, day: String) -> Result<Option<DayEntry>, KairoError> {
        Ok(self.store()?.entry(Day::parse(&day)?)?.map(DayEntry::from))
    }

    /// Sets the day's grade, making the day if it had none.
    pub fn set_mood(&self, day: String, mood: MoodGrade) -> Result<DayEntry, KairoError> {
        Ok(self
            .store()?
            .set_mood(Day::parse(&day)?, mood.into(), wall_ms())?
            .into())
    }

    /// Sets the day's note. The day needs a mood first.
    pub fn set_note(&self, day: String, note: String) -> Result<DayEntry, KairoError> {
        Ok(self
            .store()?
            .set_note(Day::parse(&day)?, &note, wall_ms())?
            .into())
    }

    /// Removes the day. True when there was one.
    pub fn delete_day(&self, day: String) -> Result<bool, KairoError> {
        Ok(self.store()?.delete_day(Day::parse(&day)?)?)
    }

    /// The year map for `year`.
    pub fn year_map(&self, year: i32) -> Result<YearMap, KairoError> {
        let days = self.store()?.year(year)?;
        Ok(YearMap {
            year,
            months: kairo_core::year_layout(year)
                .into_iter()
                .map(|m| MonthShape {
                    month: m.month,
                    days: m.days,
                    first_weekday: m.first_weekday,
                })
                .collect(),
            days: days
                .into_iter()
                .map(|(day, mood)| DayMood {
                    day: day.key(),
                    month: day.month(),
                    day_of_month: day.day_of_month(),
                    mood: mood.into(),
                })
                .collect(),
        })
    }

    /// Entries newest day first, at most `limit`, starting before the day `before` when given.
    pub fn journal(&self, before: Option<String>, limit: u32) -> Result<Vec<DayEntry>, KairoError> {
        let before = before.as_deref().map(Day::parse).transpose()?;
        Ok(self
            .store()?
            .journal(before, limit)?
            .into_iter()
            .map(DayEntry::from)
            .collect())
    }

    /// How many days have a mood.
    pub fn count(&self) -> Result<u64, KairoError> {
        Ok(self.store()?.count()?)
    }

    /// Fills every day of `year` up to `through_day` that has no mood with a made-up one, so the
    /// year map can be looked at full. The app calls this only on its separate demo file.
    pub fn fill_demo_year(&self, year: i32, through_day: String) -> Result<u32, KairoError> {
        let through = Day::parse(&through_day)?;
        let mut store = self.store()?;
        let mut filled = 0;
        // A fixed sequence (a linear congruential step), so every run paints the same year.
        let mut state: u32 = 0x4b41_4952;
        for month in kairo_core::year_layout(year) {
            for day_of_month in 1..=month.days {
                state = state.wrapping_mul(1_664_525).wrapping_add(1_013_904_223);
                let Some(day) = Day::from_ymd(year, month.month, day_of_month) else {
                    continue;
                };
                if day > through || store.entry(day)?.is_some() {
                    continue;
                }
                // Mostly good days, as a real year tends to look.
                let mood = [
                    Mood::APlus,
                    Mood::A,
                    Mood::A,
                    Mood::B,
                    Mood::B,
                    Mood::B,
                    Mood::C,
                    Mood::C,
                    Mood::D,
                    Mood::F,
                ][(state >> 16) as usize % 10];
                store.set_mood(day, mood, wall_ms())?;
                if (state >> 8).is_multiple_of(6) {
                    let notes = [
                        "Long walk by the river.",
                        "Slept badly, slow day.",
                        "Dinner with friends.",
                        "Finished the hard part at work.",
                        "Rain all day. Read a lot.",
                    ];
                    store.set_note(day, notes[(state >> 20) as usize % notes.len()], wall_ms())?;
                }
                filled += 1;
            }
        }
        Ok(filled)
    }
}

#[cfg(test)]
mod tests;

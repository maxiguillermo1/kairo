//! Goals: long-horizon intentions beside the timeline, with one logged amount per day.
//!
//! The React Native app's goals engine is the spec (`src/lib/goals/goalMath.js`,
//! `src/data/storage/goalsStorage.js`, `docs/GOALS_ENGINE.md`). Its logged days are the source of
//! truth: the current value, percent and streak are worked out from them and never stored.

use std::num::NonZeroU32;

use rusqlite::{OptionalExtension, Transaction, params};

use crate::store::{as_note, stamp};
use crate::{CoreError, Day, Store};

/// The goal tables, as schema 7 adds them. Column names follow the React Native app's `goals` and
/// `goal_progress`, which keep the goal's fields in one JSON blob; here each field is a column.
///
/// `length_days` is NULL when the goal has no length (the React Native app's `durationDays`
/// undefined), 0 when it never ends (`null` there), and a number of days otherwise. A deleted goal
/// keeps its row, with its fields as they were and the time it was deleted, for a later sync; its
/// logged days go with it.
pub(crate) const SCHEMA_7: &str = "CREATE TABLE goals (
        id TEXT PRIMARY KEY NOT NULL,
        kind TEXT NOT NULL CHECK (kind IN ('habit', 'target', 'average', 'project')),
        title TEXT NOT NULL CHECK (length(title) > 0),
        category TEXT NOT NULL,
        custom_category TEXT,
        accent_color TEXT NOT NULL,
        target_value REAL NOT NULL CHECK (target_value > 0),
        unit TEXT NOT NULL,
        frequency TEXT NOT NULL,
        notes TEXT NOT NULL,
        length_days INTEGER CHECK (length_days IS NULL OR length_days >= 0),
        status TEXT NOT NULL CHECK (status IN ('active', 'completed', 'archived')),
        completed_at_ms INTEGER,
        archived_at_ms INTEGER,
        created_at_ms INTEGER NOT NULL,
        updated_at_ms INTEGER NOT NULL,
        fields_at_ms INTEGER NOT NULL,
        status_at_ms INTEGER NOT NULL,
        length_at_ms INTEGER NOT NULL,
        details_at_ms INTEGER NOT NULL,
        deleted_at_ms INTEGER,
        CHECK (CASE status
            WHEN 'active' THEN completed_at_ms IS NULL AND archived_at_ms IS NULL
            WHEN 'completed' THEN completed_at_ms IS NOT NULL AND archived_at_ms IS NULL
            ELSE archived_at_ms IS NOT NULL END),
        CHECK (created_at_ms <= fields_at_ms AND status_at_ms <= fields_at_ms
            AND length_at_ms <= fields_at_ms AND details_at_ms <= fields_at_ms
            AND fields_at_ms <= updated_at_ms)
     ) WITHOUT ROWID;
     CREATE TABLE goal_progress (
        goal_id TEXT NOT NULL,
        date TEXT NOT NULL CHECK (length(date) = 10),
        value REAL NOT NULL CHECK (value >= 0),
        note TEXT NOT NULL DEFAULT '',
        created_at_ms INTEGER NOT NULL,
        PRIMARY KEY (goal_id, date)
     ) WITHOUT ROWID;
     PRAGMA user_version = 7;";

/// The React Native app's limits, so its goals come in whole. That app tidies every goal text with
/// `normalizeNote`, which stops at 200 characters before each field's own cut (`model/goal.js`,
/// `goalsStorage.js`), so 200 is the most a note or a log's note ever holds there.
pub const GOAL_TITLE_MAX_CHARS: usize = 160;
pub const GOAL_LOG_NOTE_MAX_CHARS: usize = 200;
pub(crate) const GOAL_UNIT_MAX_CHARS: usize = 24;
pub(crate) const GOAL_NOTES_MAX_CHARS: usize = 200;
const DEFAULT_ACCENT: &str = "#FF9500";

/// An enum stored as the React Native app's id for each value.
macro_rules! stored_as {
    ($name:ident { $($variant:ident => $id:literal),+ $(,)? }) => {
        impl $name {
            pub const ALL: &'static [$name] = &[$($name::$variant),+];

            pub fn id(self) -> &'static str {
                match self { $($name::$variant => $id),+ }
            }

            pub(crate) fn parse(id: &str) -> Option<$name> {
                $name::ALL.iter().copied().find(|value| value.id() == id)
            }
        }
    };
}

/// What a goal counts. Every kind logs a number per day; they differ in how the days add up.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum GoalKind {
    /// Show up: a log of 1 per day.
    Habit,
    /// A number per day toward a total.
    Target,
    /// The mean of the days' numbers against the target.
    Average,
    /// Milestone work.
    Project,
}
stored_as!(GoalKind { Habit => "habit", Target => "target", Average => "average", Project => "project" });

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum GoalCategory {
    Health,
    Fitness,
    Learning,
    Finance,
    School,
    Work,
    Creativity,
    Wellness,
    Mindfulness,
    Personal,
    Custom,
}
stored_as!(GoalCategory {
    Health => "health", Fitness => "fitness", Learning => "learning", Finance => "finance",
    School => "school", Work => "work", Creativity => "creativity", Wellness => "wellness",
    Mindfulness => "mindfulness", Personal => "personal", Custom => "custom",
});

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum GoalFrequency {
    None,
    Daily,
    Weekly,
    Monthly,
}
stored_as!(GoalFrequency { None => "none", Daily => "daily", Weekly => "weekly", Monthly => "monthly" });

/// How long a goal runs. A goal made without one has none (`Option::None`), and its percent and
/// completion count against its target instead. A length, once set, is one of these two: the
/// React Native app's `setGoalLength` takes a number of days or never ending, never "none".
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum GoalLength {
    Days(NonZeroU32),
    /// A day counter with no end. Its percent is 0 and it never completes by itself.
    NeverEnding,
}

/// Where a goal stands, with when it got there.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum GoalStatus {
    /// Takes logs and shows on Today.
    Active,
    /// Keeps its days and takes no more logs.
    Completed { at_ms: i64 },
    /// Paused (the React Native app's `archived`): keeps its days, takes no logs until resumed.
    /// A goal paused after it was completed keeps when it was completed.
    Paused {
        at_ms: i64,
        completed_at_ms: Option<i64>,
    },
}

/// What the person sets when making a goal. Changing these later is not built yet.
#[derive(Debug, Clone, PartialEq)]
pub struct GoalDetails {
    pub kind: GoalKind,
    pub title: String,
    pub category: GoalCategory,
    pub custom_category: Option<String>,
    pub accent_color: String,
    /// Above 0. A target that is not becomes 1, as in the React Native app.
    pub target_value: f64,
    pub unit: String,
    pub frequency: GoalFrequency,
    pub notes: String,
}

impl GoalDetails {
    /// A goal of `kind` called `title`, with the React Native app's defaults for the rest.
    pub fn new(kind: GoalKind, title: &str) -> GoalDetails {
        GoalDetails {
            kind,
            title: title.to_owned(),
            category: GoalCategory::Personal,
            custom_category: None,
            accent_color: DEFAULT_ACCENT.to_owned(),
            target_value: 1.0,
            unit: String::new(),
            frequency: GoalFrequency::None,
            notes: String::new(),
        }
    }

    /// The details as stored: text on one line within its limit, a target above 0.
    fn normalized(&self) -> Result<GoalDetails, CoreError> {
        let title = as_note(&self.title, GOAL_TITLE_MAX_CHARS);
        if title.is_empty() {
            return Err(CoreError::EmptyGoalTitle);
        }
        let target_value = if self.target_value.is_finite() && self.target_value > 0.0 {
            self.target_value
        } else {
            1.0
        };
        Ok(GoalDetails {
            title,
            target_value,
            unit: as_note(&self.unit, GOAL_UNIT_MAX_CHARS),
            notes: as_note(&self.notes, GOAL_NOTES_MAX_CHARS),
            ..self.clone()
        })
    }
}

/// A goal as stored. Each part keeps the time it last changed, so two phones that change different
/// parts can both keep their change (the React Native app's audit rows 72 and 77).
#[derive(Debug, Clone, PartialEq)]
pub struct Goal {
    /// Unique across phones: this phone's own id, then the time the goal was made.
    pub id: String,
    pub details: GoalDetails,
    pub status: GoalStatus,
    pub length: Option<GoalLength>,
    pub created_at_ms: i64,
    /// The newest change or log.
    pub updated_at_ms: i64,
    /// The newest change to the goal's fields: made, a new length, paused, resumed, completed. A log
    /// moves it only when the log completes the goal.
    pub fields_at_ms: i64,
    pub status_at_ms: i64,
    pub length_at_ms: i64,
    pub details_at_ms: i64,
}

/// One day's logged amount. A day has at most one: a new log replaces it.
#[derive(Debug, Clone, PartialEq)]
pub struct GoalLog {
    pub day: Day,
    /// 0 or more. A day counts as done when it is above 0.
    pub value: f64,
    pub note: String,
    /// When this day's amount or note last changed.
    pub created_at_ms: i64,
}

/// What a goal's logged days add up to on a given day. Worked out, never stored.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct GoalProgress {
    /// The sum of the days' amounts above 0, or for an average goal the mean of every logged day,
    /// days of 0 included.
    pub current_value: f64,
    /// Days with an amount above 0.
    pub logged_days: u32,
    /// 0 to 100. Days logged out of the length when it has one, 0 when it never ends, and the
    /// current value out of the target when it has no length.
    pub percent: f64,
    /// Days in a row with an amount above 0, ending on the given day. 0 when that day has none.
    pub streak: u32,
    /// The given day has an amount above 0.
    pub done_on_day: bool,
}

impl GoalProgress {
    /// `logs` are the goal's days as the store keeps them, at most one per day.
    pub fn of(goal: &Goal, logs: &[GoalLog], day: Day) -> GoalProgress {
        let done: std::collections::BTreeSet<Day> = logs
            .iter()
            .filter(|log| log.value > 0.0)
            .map(|log| log.day)
            .collect();
        let current_value = match goal.details.kind {
            _ if logs.is_empty() => 0.0,
            GoalKind::Average => logs.iter().map(|log| log.value).sum::<f64>() / logs.len() as f64,
            _ => logs.iter().map(|log| log.value).filter(|v| *v > 0.0).sum(),
        };
        let logged_days = u32::try_from(done.len()).unwrap_or(u32::MAX);
        let share = match goal.length {
            Some(GoalLength::Days(days)) => f64::from(logged_days) / f64::from(days.get()),
            Some(GoalLength::NeverEnding) => 0.0,
            None => current_value / goal.details.target_value,
        };
        let mut streak = 0;
        let mut cursor = Some(day);
        while let Some(d) = cursor.filter(|d| done.contains(d)) {
            streak += 1;
            cursor = d.previous();
        }
        GoalProgress {
            current_value,
            logged_days,
            percent: if share.is_finite() {
                share.clamp(0.0, 1.0) * 100.0
            } else {
                0.0
            },
            streak,
            done_on_day: done.contains(&day),
        }
    }
}

/// The part a person chose: it takes the time even when it already holds that value, so an older
/// change from another phone can't win over the choice (the React Native app's audit row 78).
#[derive(Clone, Copy, PartialEq, Eq)]
enum Chosen {
    Nothing,
    Status,
    Length,
}

impl Store {
    /// Makes a goal, active, with every time set to now. `device` is this phone's own id.
    pub fn create_goal(
        &mut self,
        details: &GoalDetails,
        length: Option<GoalLength>,
        device: &str,
        wall_ms: i64,
    ) -> Result<Goal, CoreError> {
        let details = details.normalized()?;
        let tx = self.conn.transaction()?;
        let (id, at) = loop {
            let at = stamp(&tx, wall_ms)?;
            let id = format!("{device}-{at}");
            let taken: bool = tx.query_row(
                "SELECT EXISTS (SELECT 1 FROM goals WHERE id = ?1)",
                params![id],
                |row| row.get(0),
            )?;
            if !taken {
                break (id, at);
            }
        };
        let goal = Goal {
            id,
            details,
            status: GoalStatus::Active,
            length,
            created_at_ms: at,
            updated_at_ms: at,
            fields_at_ms: at,
            status_at_ms: at,
            length_at_ms: at,
            details_at_ms: at,
        };
        let d = &goal.details;
        tx.execute(
            "INSERT INTO goals (id, kind, title, category, custom_category, accent_color, target_value,
                unit, frequency, notes, length_days, status, created_at_ms, updated_at_ms, fields_at_ms,
                status_at_ms, length_at_ms, details_at_ms)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, 'active', ?12, ?12, ?12, ?12, ?12, ?12)",
            params![
                goal.id,
                d.kind.id(),
                d.title,
                d.category.id(),
                d.custom_category,
                d.accent_color,
                d.target_value,
                d.unit,
                d.frequency.id(),
                d.notes,
                length_column(length),
                at
            ],
        )?;
        tx.commit()?;
        Ok(goal)
    }

    /// The goal, or none when it was never made or was deleted.
    pub fn goal(&self, id: &str) -> Result<Option<Goal>, CoreError> {
        read_goal(&self.conn, id)
    }

    /// Every goal that is not deleted: active first, then completed, then paused; within each the
    /// newest change first, then by title.
    pub fn goals(&self) -> Result<Vec<Goal>, CoreError> {
        let mut statement = self.conn.prepare_cached(&format!(
            "SELECT {GOAL_COLUMNS} FROM goals WHERE deleted_at_ms IS NULL
             ORDER BY CASE status WHEN 'active' THEN 0 WHEN 'completed' THEN 1 ELSE 2 END,
                      updated_at_ms DESC, title, id"
        ))?;
        let rows = statement.query_map([], raw_goal)?;
        rows.map(|raw| goal_from(raw?)).collect()
    }

    /// The goal's logged days, oldest first.
    pub fn goal_logs(&self, id: &str) -> Result<Vec<GoalLog>, CoreError> {
        read_logs(&self.conn, id)
    }

    /// What the goal's logged days add up to as of `day`.
    pub fn goal_progress(&self, id: &str, day: Day) -> Result<GoalProgress, CoreError> {
        let goal = self.goal(id)?.ok_or(CoreError::NoSuchGoal)?;
        Ok(GoalProgress::of(&goal, &self.goal_logs(id)?, day))
    }

    /// Logs `value` for `day`, replacing what the day held. True when it changed something.
    ///
    /// A goal that is not active takes no log, and the same amount and note again changes nothing
    /// (a double tap). A log moves the goal's activity time and not its fields' time, unless it
    /// completes the goal: when the days logged reach its length, or its target when it has no
    /// length. A goal that never ends does not complete by itself.
    pub fn log_goal(
        &mut self,
        id: &str,
        day: Day,
        value: f64,
        note: &str,
        wall_ms: i64,
    ) -> Result<bool, CoreError> {
        if !value.is_finite() || value < 0.0 {
            return Err(CoreError::BadGoalValue(value));
        }
        let note = as_note(note, GOAL_LOG_NOTE_MAX_CHARS);
        let tx = self.conn.transaction()?;
        let goal = read_goal(&tx, id)?.ok_or(CoreError::NoSuchGoal)?;
        if goal.status != GoalStatus::Active {
            return Ok(false);
        }
        let held: Option<(f64, String)> = tx
            .query_row(
                "SELECT value, note FROM goal_progress WHERE goal_id = ?1 AND date = ?2",
                params![id, day.key()],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )
            .optional()?;
        if held.as_ref().is_some_and(|(v, n)| *v == value && *n == note) {
            return Ok(false);
        }
        let at = stamp(&tx, wall_ms)?;
        tx.execute(
            "INSERT INTO goal_progress (goal_id, date, value, note, created_at_ms) VALUES (?1, ?2, ?3, ?4, ?5)
             ON CONFLICT(goal_id, date) DO UPDATE SET value = excluded.value, note = excluded.note,
                created_at_ms = excluded.created_at_ms",
            params![id, day.key(), value, note, at],
        )?;
        let logged: u32 = tx.query_row(
            "SELECT count(*) FROM goal_progress WHERE goal_id = ?1 AND value > 0",
            params![id],
            |row| row.get(0),
        )?;
        let completes_at = match goal.length {
            Some(GoalLength::Days(days)) => Some(f64::from(days.get())),
            Some(GoalLength::NeverEnding) => None,
            None => Some(goal.details.target_value),
        };
        if completes_at.is_some_and(|target| f64::from(logged) >= target) {
            // Completing the goal changes its fields, so their time moves with the status's.
            let status = GoalStatus::Completed { at_ms: at };
            write_goal(
                &tx,
                &Goal {
                    status,
                    status_at_ms: at,
                    fields_at_ms: at,
                    updated_at_ms: at,
                    ..goal
                },
            )?;
        } else {
            write_goal(
                &tx,
                &Goal {
                    updated_at_ms: at,
                    ..goal
                },
            )?;
        }
        tx.commit()?;
        Ok(true)
    }

    /// Marks an active goal completed without a log. A goal that is not active stays as it is.
    /// True when it changed.
    pub fn complete_goal(&mut self, id: &str, wall_ms: i64) -> Result<bool, CoreError> {
        self.change_goal(id, wall_ms, Chosen::Nothing, |goal, at| match goal.status {
            GoalStatus::Active => (GoalStatus::Completed { at_ms: at }, goal.length),
            held => (held, goal.length),
        })
    }

    /// Pauses a goal. Pausing a paused goal keeps when it was paused and takes the time, as the
    /// person's newest choice. True when it wrote.
    pub fn pause_goal(&mut self, id: &str, wall_ms: i64) -> Result<bool, CoreError> {
        self.change_goal(id, wall_ms, Chosen::Status, |goal, at| {
            let status = match goal.status {
                GoalStatus::Active => GoalStatus::Paused {
                    at_ms: at,
                    completed_at_ms: None,
                },
                GoalStatus::Completed { at_ms } => GoalStatus::Paused {
                    at_ms: at,
                    completed_at_ms: Some(at_ms),
                },
                paused @ GoalStatus::Paused { .. } => paused,
            };
            (status, goal.length)
        })
    }

    /// Makes a paused or completed goal active again, and takes the time even when it already was.
    /// True when it wrote.
    pub fn resume_goal(&mut self, id: &str, wall_ms: i64) -> Result<bool, CoreError> {
        self.change_goal(id, wall_ms, Chosen::Status, |goal, _| {
            (GoalStatus::Active, goal.length)
        })
    }

    /// Sets how long the goal runs, and takes the time even when it already had that length. Never
    /// ending reopens a completed goal and forgets when it completed. True when it wrote.
    pub fn set_goal_length(&mut self, id: &str, length: GoalLength, wall_ms: i64) -> Result<bool, CoreError> {
        self.change_goal(id, wall_ms, Chosen::Length, |goal, _| {
            let status = match (length, goal.status) {
                (GoalLength::NeverEnding, GoalStatus::Completed { .. }) => GoalStatus::Active,
                (GoalLength::NeverEnding, GoalStatus::Paused { at_ms, .. }) => GoalStatus::Paused {
                    at_ms,
                    completed_at_ms: None,
                },
                (_, held) => held,
            };
            (status, Some(length))
        })
    }

    /// Deletes a goal and its logged days. Its row stays with its fields as they were and the time
    /// it was deleted, for a later sync. True when it was there.
    pub fn delete_goal(&mut self, id: &str, wall_ms: i64) -> Result<bool, CoreError> {
        let tx = self.conn.transaction()?;
        if read_goal(&tx, id)?.is_none() {
            return Ok(false);
        }
        let at = stamp(&tx, wall_ms)?;
        tx.execute(
            "UPDATE goals SET deleted_at_ms = ?1 WHERE id = ?2",
            params![at, id],
        )?;
        tx.execute("DELETE FROM goal_progress WHERE goal_id = ?1", params![id])?;
        tx.commit()?;
        Ok(true)
    }

    /// Changes the goal's status and length to what `change` gives for the goal as stored now. A
    /// part that changes, or the part the person chose, takes the time; the others keep theirs.
    /// Writes nothing, the clock included, when nothing changes and nothing was chosen.
    fn change_goal(
        &mut self,
        id: &str,
        wall_ms: i64,
        chosen: Chosen,
        change: impl FnOnce(&Goal, i64) -> (GoalStatus, Option<GoalLength>),
    ) -> Result<bool, CoreError> {
        let tx = self.conn.transaction()?;
        let goal = read_goal(&tx, id)?.ok_or(CoreError::NoSuchGoal)?;
        let at = stamp(&tx, wall_ms)?;
        let (status, length) = change(&goal, at);
        let status_moves = status != goal.status || chosen == Chosen::Status;
        let length_moves = length != goal.length || chosen == Chosen::Length;
        if !status_moves && !length_moves {
            // Dropping the transaction takes back the stamp.
            return Ok(false);
        }
        let next = Goal {
            status,
            length,
            status_at_ms: if status_moves { at } else { goal.status_at_ms },
            length_at_ms: if length_moves { at } else { goal.length_at_ms },
            fields_at_ms: at,
            updated_at_ms: at,
            ..goal
        };
        write_goal(&tx, &next)?;
        tx.commit()?;
        Ok(true)
    }
}

/// Writes a goal's status, length and times in one statement, so the table's checks see the row
/// whole. Its details and its made time never change after it is made.
fn write_goal(tx: &Transaction<'_>, goal: &Goal) -> Result<(), CoreError> {
    let (status, completed, archived) = status_columns(goal.status);
    tx.execute(
        "UPDATE goals SET status = ?1, completed_at_ms = ?2, archived_at_ms = ?3, length_days = ?4,
            updated_at_ms = ?5, fields_at_ms = ?6, status_at_ms = ?7, length_at_ms = ?8 WHERE id = ?9",
        params![
            status,
            completed,
            archived,
            length_column(goal.length),
            goal.updated_at_ms,
            goal.fields_at_ms,
            goal.status_at_ms,
            goal.length_at_ms,
            goal.id
        ],
    )?;
    Ok(())
}

pub(crate) fn status_columns(status: GoalStatus) -> (&'static str, Option<i64>, Option<i64>) {
    match status {
        GoalStatus::Active => ("active", None, None),
        GoalStatus::Completed { at_ms } => ("completed", Some(at_ms), None),
        GoalStatus::Paused {
            at_ms,
            completed_at_ms,
        } => ("archived", completed_at_ms, Some(at_ms)),
    }
}

pub(crate) fn length_column(length: Option<GoalLength>) -> Option<u32> {
    length.map(|length| match length {
        GoalLength::Days(days) => days.get(),
        GoalLength::NeverEnding => 0,
    })
}

const GOAL_COLUMNS: &str = "id, kind, title, category, custom_category, accent_color, target_value, unit,
    frequency, notes, length_days, status, completed_at_ms, archived_at_ms, created_at_ms, updated_at_ms,
    fields_at_ms, status_at_ms, length_at_ms, details_at_ms";

/// A goals row as SQLite holds it, before its text is read as this build's values.
struct RawGoal {
    id: String,
    kind: String,
    details: GoalDetails,
    category: String,
    frequency: String,
    length_days: Option<i64>,
    status: String,
    completed_at_ms: Option<i64>,
    archived_at_ms: Option<i64>,
    times: [i64; 6],
}

fn raw_goal(row: &rusqlite::Row<'_>) -> rusqlite::Result<RawGoal> {
    Ok(RawGoal {
        id: row.get(0)?,
        kind: row.get(1)?,
        details: GoalDetails {
            kind: GoalKind::Habit,
            title: row.get(2)?,
            category: GoalCategory::Personal,
            custom_category: row.get(4)?,
            accent_color: row.get(5)?,
            target_value: row.get(6)?,
            unit: row.get(7)?,
            frequency: GoalFrequency::None,
            notes: row.get(9)?,
        },
        category: row.get(3)?,
        frequency: row.get(8)?,
        length_days: row.get(10)?,
        status: row.get(11)?,
        completed_at_ms: row.get(12)?,
        archived_at_ms: row.get(13)?,
        times: [
            row.get(14)?,
            row.get(15)?,
            row.get(16)?,
            row.get(17)?,
            row.get(18)?,
            row.get(19)?,
        ],
    })
}

/// A stored goal this build cannot read is an error, not a guess.
fn goal_from(raw: RawGoal) -> Result<Goal, CoreError> {
    let corrupt = || CoreError::Corrupt(raw.id.clone());
    let status = match (raw.status.as_str(), raw.completed_at_ms, raw.archived_at_ms) {
        ("active", None, None) => GoalStatus::Active,
        ("completed", Some(at_ms), None) => GoalStatus::Completed { at_ms },
        ("archived", completed_at_ms, Some(at_ms)) => GoalStatus::Paused {
            at_ms,
            completed_at_ms,
        },
        _ => return Err(corrupt()),
    };
    let length = match raw.length_days {
        None => None,
        Some(0) => Some(GoalLength::NeverEnding),
        Some(days) => Some(GoalLength::Days(
            u32::try_from(days)
                .ok()
                .and_then(NonZeroU32::new)
                .ok_or_else(corrupt)?,
        )),
    };
    let details = GoalDetails {
        kind: GoalKind::parse(&raw.kind).ok_or_else(corrupt)?,
        category: GoalCategory::parse(&raw.category).ok_or_else(corrupt)?,
        frequency: GoalFrequency::parse(&raw.frequency).ok_or_else(corrupt)?,
        ..raw.details
    };
    let [
        created_at_ms,
        updated_at_ms,
        fields_at_ms,
        status_at_ms,
        length_at_ms,
        details_at_ms,
    ] = raw.times;
    Ok(Goal {
        id: raw.id,
        details,
        status,
        length,
        created_at_ms,
        updated_at_ms,
        fields_at_ms,
        status_at_ms,
        length_at_ms,
        details_at_ms,
    })
}

pub(crate) fn read_goal(conn: &rusqlite::Connection, id: &str) -> Result<Option<Goal>, CoreError> {
    let raw = conn
        .query_row(
            &format!("SELECT {GOAL_COLUMNS} FROM goals WHERE id = ?1 AND deleted_at_ms IS NULL"),
            params![id],
            raw_goal,
        )
        .optional()?;
    raw.map(goal_from).transpose()
}

pub(crate) fn read_logs(conn: &rusqlite::Connection, id: &str) -> Result<Vec<GoalLog>, CoreError> {
    let mut statement = conn.prepare_cached(
        "SELECT date, value, note, created_at_ms FROM goal_progress WHERE goal_id = ?1 ORDER BY date",
    )?;
    let rows = statement.query_map(params![id], |row| {
        Ok((
            row.get::<_, String>(0)?,
            row.get::<_, f64>(1)?,
            row.get::<_, String>(2)?,
            row.get::<_, i64>(3)?,
        ))
    })?;
    rows.map(|row| {
        let (date, value, note, created_at_ms) = row?;
        Ok(GoalLog {
            day: Day::parse(&date).map_err(|_| CoreError::Corrupt(format!("{id} {date}")))?,
            value,
            note,
            created_at_ms,
        })
    })
    .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn day(key: &str) -> Day {
        Day::parse(key).unwrap()
    }

    fn goal(kind: GoalKind, target_value: f64, length: Option<GoalLength>) -> Goal {
        Goal {
            id: "g".to_owned(),
            details: GoalDetails {
                target_value,
                ..GoalDetails::new(kind, "Walk")
            },
            status: GoalStatus::Active,
            length,
            created_at_ms: 1,
            updated_at_ms: 1,
            fields_at_ms: 1,
            status_at_ms: 1,
            length_at_ms: 1,
            details_at_ms: 1,
        }
    }

    fn logs(days: &[(&str, f64)]) -> Vec<GoalLog> {
        days.iter()
            .map(|(key, value)| GoalLog {
                day: day(key),
                value: *value,
                note: String::new(),
                created_at_ms: 1,
            })
            .collect()
    }

    fn days(n: u32) -> Option<GoalLength> {
        Some(GoalLength::Days(NonZeroU32::new(n).unwrap()))
    }

    // goalMath.test.js: deriveCurrentValueFromHistory.
    #[test]
    fn a_habit_sums_its_days_above_0_and_an_average_takes_the_mean_of_every_day() {
        let held = logs(&[("2026-05-10", 2.0), ("2026-05-11", 0.0), ("2026-05-12", 4.0)]);
        let today = day("2026-05-12");
        assert_eq!(
            GoalProgress::of(&goal(GoalKind::Habit, 10.0, None), &held, today).current_value,
            6.0
        );
        assert_eq!(
            GoalProgress::of(&goal(GoalKind::Target, 10.0, None), &held, today).current_value,
            6.0
        );
        assert_eq!(
            GoalProgress::of(&goal(GoalKind::Average, 10.0, None), &held, today).current_value,
            2.0
        );
        assert_eq!(
            GoalProgress::of(&goal(GoalKind::Average, 10.0, None), &[], today).current_value,
            0.0
        );
    }

    // goalMath.test.js: goalProgressPercent edge cases.
    #[test]
    fn percent_counts_days_against_a_length_and_the_value_against_the_target_when_there_is_none() {
        let today = day("2026-05-12");
        let two = logs(&[("2026-05-11", 1.0), ("2026-05-12", 0.0)]);
        assert_eq!(
            GoalProgress::of(&goal(GoalKind::Habit, 99.0, days(4)), &two, today).percent,
            25.0
        );
        assert_eq!(
            GoalProgress::of(
                &goal(GoalKind::Habit, 99.0, Some(GoalLength::NeverEnding)),
                &two,
                today
            )
            .percent,
            0.0
        );
        assert_eq!(
            GoalProgress::of(&goal(GoalKind::Target, 4.0, None), &two, today).percent,
            25.0
        );
        let over = logs(&[("2026-05-11", 50.0)]);
        assert_eq!(
            GoalProgress::of(&goal(GoalKind::Target, 4.0, None), &over, today).percent,
            100.0
        );
        assert_eq!(
            GoalProgress::of(
                &goal(GoalKind::Habit, 1.0, days(1)),
                &logs(&[("2026-05-01", 1.0), ("2026-05-02", 1.0)]),
                today
            )
            .percent,
            100.0
        );
        assert_eq!(
            GoalProgress::of(
                &goal(GoalKind::Average, 4.0, None),
                &logs(&[("2026-05-11", 2.0), ("2026-05-12", 0.0)]),
                today
            )
            .percent,
            25.0
        );
    }

    // goalMath.test.js: computeGoalProgress.
    #[test]
    fn the_streak_runs_back_from_the_day_through_days_above_0_across_a_month_and_a_year() {
        let g = goal(GoalKind::Habit, 10.0, None);
        let held = logs(&[
            ("2025-12-30", 1.0),
            ("2025-12-31", 1.0),
            ("2026-01-01", 1.0),
            ("2026-01-02", 0.0),
            ("2026-01-03", 1.0),
        ]);
        let on = |key| GoalProgress::of(&g, &held, day(key));
        assert_eq!((on("2026-01-01").streak, on("2026-01-01").done_on_day), (3, true));
        assert_eq!(
            (on("2026-01-02").streak, on("2026-01-02").done_on_day),
            (0, false)
        );
        assert_eq!(on("2026-01-03").streak, 1);
        assert_eq!(on("2026-01-04").streak, 0);
        assert_eq!(on("2026-01-04").logged_days, 4);
        assert_eq!(
            GoalProgress::of(&g, &[], day("2026-01-04")),
            GoalProgress {
                current_value: 0.0,
                logged_days: 0,
                percent: 0.0,
                streak: 0,
                done_on_day: false
            }
        );
        let first = logs(&[("0001-01-01", 1.0)]);
        assert_eq!(GoalProgress::of(&g, &first, day("0001-01-01")).streak, 1);
    }

    #[test]
    fn every_stored_id_reads_back_and_ids_differ() {
        for kind in GoalKind::ALL {
            assert_eq!(GoalKind::parse(kind.id()), Some(*kind));
        }
        for category in GoalCategory::ALL {
            assert_eq!(GoalCategory::parse(category.id()), Some(*category));
        }
        for frequency in GoalFrequency::ALL {
            assert_eq!(GoalFrequency::parse(frequency.id()), Some(*frequency));
        }
        assert_eq!(GoalCategory::ALL.len(), 11);
        assert_eq!(GoalKind::parse("Habit"), None);
    }
}

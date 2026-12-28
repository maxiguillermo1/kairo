//! Kairo's core for the iPhone app, through UniFFI.
//!
//! Swift draws the screens and asks which day it is. What a day holds, what a change stamps, and
//! what the year map shows are decided in `kairo-core`. This crate is the edge: it turns text into
//! days, reads the phone's clock, and holds the one open store behind a lock.

// UniFFI generates the C functions Swift calls. That generated code is this crate's only unsafe code.
#![allow(unsafe_code)]

use std::collections::hash_map::RandomState;
use std::hash::{BuildHasher, Hasher};
use std::path::PathBuf;
use std::sync::{Arc, Mutex, MutexGuard};
use std::time::{SystemTime, UNIX_EPOCH};

use kairo_core::{
    CoreError, Day, Entry, GoalDetails, GoalKind, GoalLength, GoalProgress, GoalStatus, Habit, HabitDay,
    Mood, Opened, PhotoStore, ReactNativeExport, Reminder, Span as CoreSpan, StepsGoal, Store,
};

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
            CoreError::BadDay(_)
            | CoreError::BadMood(_)
            | CoreError::BadHabit(_)
            | CoreError::EmptyReminder
            | CoreError::BadReminderTime(_)
            | CoreError::NoSuchReminder
            | CoreError::EmptyGoalTitle
            | CoreError::BadGoalValue(_)
            | CoreError::NoSuchGoal
            | CoreError::NeedsMood(_)
            | CoreError::BadImport(_) => Self::BadRequest { message },
            CoreError::NewerSchema { .. }
            | CoreError::Corrupt(_)
            | CoreError::Files(_)
            | CoreError::NoSpace
            | CoreError::Storage(_) => Self::Storage { message },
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

/// A habit a day can be checked off for.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, uniffi::Enum)]
pub enum HabitKind {
    Workout,
    ReadBook,
    Meditate,
    DrinkWater,
    Journaling,
    EarlyWake,
    NoJunkFood,
}

impl From<Habit> for HabitKind {
    fn from(habit: Habit) -> Self {
        match habit {
            Habit::Workout => Self::Workout,
            Habit::ReadBook => Self::ReadBook,
            Habit::Meditate => Self::Meditate,
            Habit::DrinkWater => Self::DrinkWater,
            Habit::Journaling => Self::Journaling,
            Habit::EarlyWake => Self::EarlyWake,
            Habit::NoJunkFood => Self::NoJunkFood,
        }
    }
}

impl From<HabitKind> for Habit {
    fn from(kind: HabitKind) -> Self {
        match kind {
            HabitKind::Workout => Self::Workout,
            HabitKind::ReadBook => Self::ReadBook,
            HabitKind::Meditate => Self::Meditate,
            HabitKind::DrinkWater => Self::DrinkWater,
            HabitKind::Journaling => Self::Journaling,
            HabitKind::EarlyWake => Self::EarlyWake,
            HabitKind::NoJunkFood => Self::NoJunkFood,
        }
    }
}

/// One habit on one day, with the name to show.
#[derive(Debug, Clone, PartialEq, Eq, uniffi::Record)]
pub struct HabitState {
    pub habit: HabitKind,
    pub label: String,
    /// False when the person has hidden this habit. Its check-offs are kept.
    pub tracked: bool,
    pub checked: bool,
}

impl From<HabitDay> for HabitState {
    fn from(state: HabitDay) -> Self {
        Self {
            habit: state.habit.into(),
            label: state.habit.label().to_owned(),
            tracked: state.tracked,
            checked: state.checked,
        }
    }
}

/// One thing to remember on a day.
#[derive(Debug, Clone, PartialEq, Eq, uniffi::Record)]
pub struct DayReminder {
    pub id: String,
    pub day: String,
    pub title: String,
    pub done: bool,
    /// The time of day to be reminded, in minutes after midnight, or none.
    pub remind_minutes: Option<u16>,
}

impl From<Reminder> for DayReminder {
    fn from(reminder: Reminder) -> Self {
        Self {
            id: reminder.id,
            day: reminder.day.key(),
            title: reminder.title,
            done: reminder.done,
            remind_minutes: reminder.remind_minutes,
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

/// How much of the calendar shows, and how far its arrows move.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, uniffi::Enum)]
pub enum Span {
    Year,
    Month,
    Week,
}

impl From<Span> for CoreSpan {
    fn from(span: Span) -> Self {
        match span {
            Span::Year => CoreSpan::Year,
            Span::Month => CoreSpan::Month,
            Span::Week => CoreSpan::Week,
        }
    }
}

/// One day of a week as the Week view shows it: its mood and note, when it has them.
#[derive(Debug, Clone, PartialEq, Eq, uniffi::Record)]
pub struct WeekDay {
    pub day: String,
    pub entry: Option<DayEntry>,
}

/// The day `by` spans from `day`: `step_day("2026-01-31", Month, 1)` is `2026-02-28`.
#[uniffi::export]
pub fn step_day(day: String, span: Span, by: i32) -> Result<String, KairoError> {
    Day::parse(&day)?
        .step(span.into(), by)
        .map(Day::key)
        .ok_or_else(|| KairoError::BadRequest {
            message: format!("no day {by} steps from {day}"),
        })
}

/// How many days of `year` have come by `today`, today among them: all of an earlier year's, none of
/// a later one's.
#[uniffi::export]
pub fn days_so_far(year: i32, today: String) -> Result<u32, KairoError> {
    let today = Day::parse(&today)?;
    if year > today.year() {
        return Ok(0);
    }
    Ok(kairo_core::year_layout(year)
        .into_iter()
        .map(
            |month| match (year == today.year(), month.month.cmp(&today.month())) {
                (true, std::cmp::Ordering::Equal) => today.day_of_month(),
                (true, std::cmp::Ordering::Greater) => 0,
                _ => month.days,
            },
        )
        .sum())
}

/// The days whose evening asks for a mood, soonest first: the next fourteen, without today once it
/// has a mood or its time has come. `now` and `at` are minutes after midnight.
#[uniffi::export]
pub fn evening_days(today: String, now: u16, at: u16, logged: bool) -> Result<Vec<String>, KairoError> {
    let days = kairo_core::evenings(Day::parse(&today)?, now, at, logged)?;
    Ok(days.into_iter().map(Day::key).collect())
}

/// One colored cell of the year map.
#[derive(Debug, Clone, PartialEq, Eq, uniffi::Record)]
pub struct DayMood {
    pub day: String,
    /// 1 for January.
    pub month: u32,
    pub day_of_month: u32,
    pub mood: MoodGrade,
    /// How many things the day holds besides its mood: a note, each habit done, each reminder
    /// done, each goal shown up for, each photo.
    pub moments: u32,
    pub holds: DayHolds,
}

/// Which kinds of things a day holds besides its mood.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, uniffi::Record)]
pub struct DayHolds {
    pub note: bool,
    pub habit: bool,
    pub photo: bool,
    /// A reminder done or a goal shown up for.
    pub task: bool,
}

/// What a calendar needs to draw one month.
#[derive(Debug, Clone, Copy, PartialEq, Eq, uniffi::Record)]
pub struct MonthShape {
    /// 1 for January.
    pub month: u32,
    pub days: u32,
    /// 0 for Sunday through 6 for Saturday.
    pub first_weekday: u32,
    /// The month's average, when it has a mood.
    pub average: Option<Average>,
}

/// An average of moods: A+ counts 100 %, each grade ten less, F 50 %.
#[derive(Debug, Clone, Copy, PartialEq, Eq, uniffi::Record)]
pub struct Average {
    /// Whole percent.
    pub percent: u32,
    /// The grade the percent is nearest.
    pub grade: MoodGrade,
}

impl Average {
    fn of(moods: impl IntoIterator<Item = Mood>) -> Option<Average> {
        Mood::average(moods).map(|(percent, grade)| Average {
            percent,
            grade: grade.into(),
        })
    }
}

/// A whole year: the shape of its twelve months and the days that have a mood, in calendar order.
#[derive(Debug, Clone, PartialEq, Eq, uniffi::Record)]
pub struct YearMap {
    pub year: i32,
    pub months: Vec<MonthShape>,
    pub days: Vec<DayMood>,
    /// The year's average, when it has a mood.
    pub average: Option<Average>,
    /// The habit the year's better days had in common, when one clearly stands out.
    pub pattern: Option<HabitPattern>,
}

/// One thing that can fairly be said about a year, as `kairo_core::Insight` decides it.
#[derive(Debug, Clone, Copy, PartialEq, Eq, uniffi::Enum)]
pub enum YearInsight {
    /// Points against the same stretch of the year before; the whole year when it is over.
    SinceLastYear {
        change: i32,
        whole_year: bool,
    },
    /// The highest month, or the two that share the top.
    HighestMonth {
        month: u32,
        also: Option<u32>,
        percent: u32,
    },
    SteadiestMonth {
        month: u32,
    },
    /// Weekends against weekdays, in points.
    Weekends {
        change: i32,
    },
}

impl From<kairo_core::Insight> for YearInsight {
    fn from(insight: kairo_core::Insight) -> Self {
        match insight {
            kairo_core::Insight::SinceLastYear { change, whole_year } => {
                YearInsight::SinceLastYear { change, whole_year }
            }
            kairo_core::Insight::HighestMonth { month, also, percent } => {
                YearInsight::HighestMonth { month, also, percent }
            }
            kairo_core::Insight::SteadiestMonth { month } => YearInsight::SteadiestMonth { month },
            kairo_core::Insight::Weekends { change } => YearInsight::Weekends { change },
        }
    }
}

/// Days with this habit averaged `with` percent and the other graded days `without`.
#[derive(Debug, Clone, PartialEq, Eq, uniffi::Record)]
pub struct HabitPattern {
    pub habit: HabitKind,
    pub label: String,
    pub with: u32,
    pub without: u32,
}

/// What reading in an export from the React Native Kairo changed, and what it left in the file.
#[derive(Debug, Clone, Copy, PartialEq, Eq, uniffi::Record)]
pub struct ImportReport {
    pub days_added: u32,
    pub days_changed: u32,
    pub check_offs_added: u32,
    pub habit_choices_changed: u32,
    pub reminders_added: u32,
    pub reminders_changed: u32,
    pub goals_added: u32,
    pub goals_changed: u32,
    /// Days, check-offs, reminders, goals and goals' days the file holds in a form Kairo does not accept.
    pub unreadable: u32,
}

/// The React Native app refuses to write an export larger than this, so a larger file is not one.
const EXPORT_MAX_BYTES: u64 = 48 * 1024 * 1024;

#[uniffi::export]
pub fn note_max_chars() -> u32 {
    u32::try_from(kairo_core::NOTE_MAX_CHARS).unwrap_or(u32::MAX)
}

/// What the note's field holds after a change.
#[derive(Debug, Clone, PartialEq, Eq, uniffi::Record)]
pub struct TypedNote {
    pub text: String,
    /// Return was pressed, which ends the note.
    pub returned: bool,
}

#[uniffi::export]
pub fn typed_note(before: String, now: String) -> TypedNote {
    let (text, returned) = kairo_core::typed_note(&before, &now);
    TypedNote { text, returned }
}

/// The Steps habit: whether it shows, and its daily goal. The step count itself is read from the
/// Health app on the phone and never kept here.
#[derive(Debug, Clone, Copy, PartialEq, Eq, uniffi::Record)]
pub struct Steps {
    pub shown: bool,
    pub goal: u32,
}

impl From<StepsGoal> for Steps {
    fn from(goal: StepsGoal) -> Self {
        Self {
            shown: goal.shown,
            goal: goal.goal,
        }
    }
}

/// True when `count` steps meet `steps`' goal.
#[uniffi::export]
pub fn steps_reached(steps: Steps, count: u32) -> bool {
    StepsGoal {
        shown: steps.shown,
        goal: steps.goal,
    }
    .reached(count)
}

/// A goal as a day shows it: show up on enough days. The core works out the rest.
#[derive(Debug, Clone, PartialEq, uniffi::Record)]
pub struct DayGoal {
    pub id: String,
    pub title: String,
    /// The day was shown up for.
    pub done: bool,
    /// Days in a row ending on the day.
    pub streak: u32,
    /// Days shown up for, of `length_days`.
    pub logged_days: u32,
    pub length_days: u32,
    /// 0 to 100.
    pub percent: f64,
    /// Every day of it is done.
    pub completed: bool,
}

/// How many days a goal made here runs when none is given.
const GOAL_DAYS: u32 = 30;

/// A day as the day editor shows it.
#[derive(Debug, Clone, PartialEq, uniffi::Record)]
pub struct DayView {
    pub entry: Option<DayEntry>,
    pub habits: Vec<HabitState>,
    pub reminders: Vec<DayReminder>,
    /// The paths of its photos, oldest first. They stay on this phone.
    pub photos: Vec<String>,
    /// The goals still going, and those done, with where each stands on the day.
    pub goals: Vec<DayGoal>,
    /// The same day in each of the ten years before that has a mood, the nearest first: what the
    /// day editor shows as "A year ago", "2 years ago" and on. February 29 looks back to February 28.
    pub years_ago: Vec<DayEntry>,
}

/// How many years back a day looks for the same day.
const YEARS_AGO: i32 = 10;

/// The open store. Safe to call from any thread; calls take turns.
#[derive(uniffi::Object)]
pub struct Kairo {
    store: Mutex<Store>,
    photos: Mutex<PhotoStore>,
    /// This phone's own id, kept in the file since its first open.
    device: String,
    rescued_from: Option<i64>,
    /// There while Clear All Data runs. Empty, everything is still to go. With lines in it the days are
    /// settled, and each line that names a photo is one still to go.
    clearing: PathBuf,
}

/// `kairo.db` marks a Clear All Data under way at `kairo.db-clearing`.
fn clearing_mark(path: &str) -> PathBuf {
    PathBuf::from(format!("{path}-clearing"))
}

fn paths(files: Vec<PathBuf>) -> Vec<String> {
    files
        .into_iter()
        .map(|path| path.to_string_lossy().into_owned())
        .collect()
}

/// The made-up person every prototype shows, and the day their Kairo begins.
const PROTOTYPE_SEED: u64 = 2010;
const PROTOTYPE_BEGAN: &str = "2010-01-01";

fn wall_ms() -> i64 {
    ms_of(SystemTime::now())
}

fn ms_of(time: SystemTime) -> i64 {
    time.duration_since(UNIX_EPOCH)
        .map_or(0, |since| i64::try_from(since.as_millis()).unwrap_or(i64::MAX))
}

impl Kairo {
    fn photos(&self) -> Result<MutexGuard<'_, PhotoStore>, KairoError> {
        self.photos.lock().map_err(|_| KairoError::Storage {
            message: "an earlier photo change failed partway; open Kairo again".to_owned(),
        })
    }

    // The four parts of a day, read one at a time. The app reads them together through
    // `day_view`; the tests read them apart.

    /// The goals that show on the day, oldest first: going or done, not paused.
    pub fn day_goals(&self, day: String) -> Result<Vec<DayGoal>, KairoError> {
        let day = Day::parse(&day)?;
        let store = self.store()?;
        let mut shown = Vec::new();
        for goal in store.goals()? {
            if matches!(goal.status, GoalStatus::Paused { .. }) {
                continue;
            }
            let logs = store.goal_logs(&goal.id)?;
            let progress = GoalProgress::of(&goal, &logs, day);
            let length_days = match goal.length {
                Some(GoalLength::Days(days)) => days.get(),
                _ => 0,
            };
            shown.push(DayGoal {
                id: goal.id.clone(),
                title: goal.details.title.clone(),
                done: progress.done_on_day,
                streak: progress.streak,
                logged_days: progress.logged_days,
                length_days,
                percent: progress.percent,
                completed: matches!(goal.status, GoalStatus::Completed { .. }),
            });
        }
        Ok(shown)
    }

    /// The paths of the day's photos, oldest first. Photos stay on this phone (decision 24).
    pub fn day_photos(&self, day: String) -> Result<Vec<String>, KairoError> {
        Ok(paths(self.photos()?.photos(Day::parse(&day)?)))
    }

    /// The day's entry, or nothing when the day has no mood.
    pub fn entry(&self, day: String) -> Result<Option<DayEntry>, KairoError> {
        Ok(self.store()?.entry(Day::parse(&day)?)?.map(DayEntry::from))
    }

    /// Every habit for the day, in a fixed order.
    pub fn day_habits(&self, day: String) -> Result<Vec<HabitState>, KairoError> {
        Ok(self
            .store()?
            .habits_for(Day::parse(&day)?)?
            .into_iter()
            .map(HabitState::from)
            .collect())
    }

    /// The day's reminders in the order they were made.
    pub fn day_reminders(&self, day: String) -> Result<Vec<DayReminder>, KairoError> {
        Ok(self
            .store()?
            .reminders_for(Day::parse(&day)?)?
            .into_iter()
            .map(DayReminder::from)
            .collect())
    }

    /// `asked` just now, or owed since a clear that was cut short.
    fn clear(&self, asked: bool) -> Result<(), KairoError> {
        self.mark_clearing("").map_err(|err| KairoError::Storage {
            message: format!("nothing was cleared: {err}"),
        })?;
        let cleared = self
            .photos()
            .and_then(|photos| Ok(photos.names()?))
            .and_then(|names| {
                self.store()?.clear_all()?;
                Ok(names)
            });
        let names = match cleared {
            Ok(names) => names,
            // Nothing went. A person who just asked is told, and may write more, so nothing may still be
            // owed. One owed from before stays owed: they were never told it had not happened.
            Err(err) => {
                if asked {
                    self.settle(&[]);
                }
                return Err(err);
            }
        };
        // From here the next open owes these photos at most, never the days written since.
        self.settle(&names);
        let gone = self
            .photos()
            .and_then(|mut photos| Ok(photos.remove_named(&names)?));
        if gone.is_ok() && !names.is_empty() {
            self.settle(&[]);
        }
        gone
    }

    /// Leaves only `names` owed. With none the mark goes, and if it will not go it says that nothing is
    /// owed, so the next open clears nothing.
    fn settle(&self, names: &[String]) {
        let written = self.mark_clearing(&format!("\n{}", names.join("\n"))).is_ok();
        if names.is_empty() || !written {
            let _ = std::fs::remove_file(&self.clearing);
        }
    }

    /// Writes the mark whole under its name, or leaves the one that was there.
    fn mark_clearing(&self, names: &str) -> std::io::Result<()> {
        let coming = self.clearing.with_extension("db-clearing-coming");
        std::fs::write(&coming, names)?;
        std::fs::File::open(&coming)?.sync_all()?;
        std::fs::rename(&coming, &self.clearing)
    }

    fn store(&self) -> Result<MutexGuard<'_, Store>, KairoError> {
        self.store.lock().map_err(|_| KairoError::Storage {
            message: "an earlier change failed partway; open Kairo again".to_owned(),
        })
    }
}

#[uniffi::export]
impl Kairo {
    /// Opens the file at `path`, making it when it is not there, and the folder of day photos.
    /// The file's own folder must exist.
    #[uniffi::constructor]
    pub fn open(path: String, photos_folder: String) -> Result<Arc<Self>, KairoError> {
        let clearing = clearing_mark(&path);
        let (mut store, opened) = Store::open_or_rescue(&PathBuf::from(path))?;
        // Random bits from the standard library's hasher seed. Only the first open's are kept.
        let candidate = format!(
            "{:012x}",
            RandomState::new().build_hasher().finish() & 0xffff_ffff_ffff
        );
        let device = store.device_id(&candidate)?;
        let kairo = Self {
            store: Mutex::new(store),
            photos: Mutex::new(PhotoStore::open(&PathBuf::from(photos_folder))?),
            device,
            clearing,
            rescued_from: match opened {
                Opened::AsKept => None,
                Opened::FromCopy(made) => Some(ms_of(made)),
            },
        };
        // Clear All Data was cut short: the person asked for all of it to go, so the rest goes now.
        match std::fs::read_to_string(&kairo.clearing) {
            Ok(names) if names.is_empty() => kairo.clear(false)?,
            // The days had gone and these photos had not. What was written since stays.
            Ok(names) => {
                let names: Vec<String> = names.lines().map(str::to_owned).collect();
                if kairo.photos()?.remove_named(&names).is_ok() {
                    kairo.settle(&[]);
                }
            }
            Err(err) if err.kind() == std::io::ErrorKind::NotFound => {}
            Err(err) => {
                return Err(KairoError::Storage {
                    message: format!("the mark of Clear All Data could not be read: {err}"),
                });
            }
        }
        Ok(Arc::new(kairo))
    }

    /// When the store was found damaged as it opened and its copy took its place: the time that
    /// copy was made, in milliseconds since 1970. Days changed after it are not in it.
    pub fn rescued_from(&self) -> Option<i64> {
        self.rescued_from
    }

    /// Makes the store's safety copy again when something changed since the last one. True when it
    /// made one. For when the person leaves the app, and after a launch.
    pub fn keep_copy(&self) -> Result<bool, KairoError> {
        Ok(self.store()?.keep_copy()?)
    }

    /// Copies the file at `source_path` in as one more photo for the day, and returns the day's
    /// photos as they now are.
    pub fn add_day_photo(&self, day: String, source_path: String) -> Result<Vec<String>, KairoError> {
        let day = Day::parse(&day)?;
        let mut photos = self.photos()?;
        photos.add_photo(day, &PathBuf::from(source_path), wall_ms())?;
        Ok(paths(photos.photos(day)))
    }

    /// Removes the day's photo kept at `path`, and returns the day's photos as they now are. A
    /// path that is not one of the day's photos removes nothing.
    pub fn remove_day_photo(&self, day: String, path: String) -> Result<Vec<String>, KairoError> {
        let day = Day::parse(&day)?;
        let mut photos = self.photos()?;
        photos.remove_one(day, &PathBuf::from(path))?;
        Ok(paths(photos.photos(day)))
    }

    /// Everything the day editor shows for a day, in one call: one trip to the core's queue for
    /// the app instead of four.
    pub fn day_view(&self, day: String) -> Result<DayView, KairoError> {
        Ok(DayView {
            entry: self.entry(day.clone())?,
            habits: self.day_habits(day.clone())?,
            reminders: self.day_reminders(day.clone())?,
            photos: self.day_photos(day.clone())?,
            goals: self.day_goals(day.clone())?,
            years_ago: {
                let (day, store) = (Day::parse(&day)?, self.store()?);
                let mut found = Vec::new();
                for back in 1..=YEARS_AGO {
                    let Some(before) = day.step(CoreSpan::Year, -back) else {
                        break;
                    };
                    if let Some(entry) = store.entry(before)? {
                        found.push(DayEntry::from(entry));
                    }
                }
                found
            },
        })
    }

    /// Whether Steps shows, and its goal.
    pub fn steps(&self) -> Result<Steps, KairoError> {
        Ok(self.store()?.steps_goal()?.into())
    }

    /// Shows or hides Steps and sets its goal, held to 1,000 to 50,000 in steps of 500. Returns
    /// what is kept.
    pub fn set_steps(&self, shown: bool, goal: u32) -> Result<Steps, KairoError> {
        Ok(self.store()?.set_steps_goal(StepsGoal { shown, goal })?.into())
    }

    /// The average of the week `day` is in, Sunday first, when it has a mood.
    pub fn week_average(&self, day: String, today: String) -> Result<Option<Average>, KairoError> {
        let (day, today) = (Day::parse(&day)?, Day::parse(&today)?);
        Ok(Average::of(self.store()?.span_moods(
            day,
            CoreSpan::Week,
            today,
        )?))
    }

    /// What can fairly be said about `year`, `today` being the phone's local day.
    pub fn year_insights(&self, year: i32, today: String) -> Result<Vec<YearInsight>, KairoError> {
        Ok(self
            .store()?
            .insights(year, Day::parse(&today)?)?
            .into_iter()
            .map(YearInsight::from)
            .collect())
    }

    /// The average of the year, month or week `day` is in, less the one before it's, in
    /// percentage points, when both have a mood.
    pub fn average_change(&self, day: String, span: Span, today: String) -> Result<Option<i32>, KairoError> {
        let (day, today) = (Day::parse(&day)?, Day::parse(&today)?);
        Ok(self.store()?.average_change(day, span.into(), today)?)
    }

    /// Makes a goal of showing up on `days` days (30 when 0), and returns the day's goals.
    pub fn add_goal(&self, day: String, title: String, days: u32) -> Result<Vec<DayGoal>, KairoError> {
        // The day is read before anything changes, so a bad one changes nothing.
        Day::parse(&day)?;
        let length =
            std::num::NonZeroU32::new(if days == 0 { GOAL_DAYS } else { days }).map(GoalLength::Days);
        self.store()?.create_goal(
            &GoalDetails::new(GoalKind::Habit, &title),
            length,
            &self.device,
            wall_ms(),
        )?;
        self.day_goals(day)
    }

    /// Marks the day shown up for, or not, and returns the day's goals.
    pub fn set_goal_done(&self, id: String, day: String, done: bool) -> Result<Vec<DayGoal>, KairoError> {
        let parsed = Day::parse(&day)?;
        self.store()?
            .log_goal(&id, parsed, if done { 1.0 } else { 0.0 }, "", wall_ms())?;
        self.day_goals(day)
    }

    /// Removes the goal and its days, and returns the day's goals.
    pub fn remove_goal(&self, id: String, day: String) -> Result<Vec<DayGoal>, KairoError> {
        Day::parse(&day)?;
        self.store()?.delete_goal(&id, wall_ms())?;
        self.day_goals(day)
    }

    /// The seven days of the week `day` is in, Sunday first, each with its entry if it has one.
    pub fn week_view(&self, day: String) -> Result<Vec<WeekDay>, KairoError> {
        let store = self.store()?;
        Day::parse(&day)?
            .week()
            .into_iter()
            .map(|each| {
                Ok(WeekDay {
                    day: each.key(),
                    entry: store.entry(each)?.map(DayEntry::from),
                })
            })
            .collect()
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
        Ok(self.store()?.delete_day(Day::parse(&day)?, wall_ms())?)
    }

    /// The year map for `year`.
    pub fn year_map(&self, year: i32, today: String) -> Result<YearMap, KairoError> {
        let today = Day::parse(&today)?;
        let store = self.store()?;
        let days = store.year(year)?;
        // A day still to come keeps its color and is in no average.
        let so_far: Vec<(Day, Mood)> = days.iter().copied().filter(|(day, _)| *day <= today).collect();
        let mut held = match (Day::from_ymd(year, 1, 1), Day::from_ymd(year, 12, 31)) {
            (Some(first), Some(last)) => store.held(first, last)?,
            _ => Default::default(),
        };
        let mut pictured = std::collections::BTreeSet::new();
        {
            let photos = self.photos()?;
            for day in photos.days().into_iter().filter(|day| day.year() == year) {
                let count = u32::try_from(photos.photos(day).len()).unwrap_or(u32::MAX);
                let held = held.entry(day).or_default();
                held.count = held.count.saturating_add(count);
                if count > 0 {
                    pictured.insert(day);
                }
            }
        }
        let pattern = match (Day::from_ymd(year, 1, 1), Day::from_ymd(year, 12, 31)) {
            (Some(first), Some(last)) if !so_far.is_empty() => {
                kairo_core::strongest_pattern(&so_far, &store.checked_between(first, last)?).map(|p| {
                    HabitPattern {
                        habit: p.habit.into(),
                        label: p.habit.label().to_owned(),
                        with: p.with,
                        without: p.without,
                    }
                })
            }
            _ => None,
        };
        Ok(YearMap {
            year,
            pattern,
            average: Average::of(so_far.iter().map(|(_, mood)| *mood)),
            months: kairo_core::year_layout(year)
                .into_iter()
                .map(|m| MonthShape {
                    month: m.month,
                    days: m.days,
                    first_weekday: m.first_weekday,
                    average: Average::of(
                        so_far
                            .iter()
                            .filter(|(day, _)| day.month() == m.month)
                            .map(|(_, mood)| *mood),
                    ),
                })
                .collect(),
            days: days
                .into_iter()
                .map(|(day, mood)| {
                    let held = held.get(&day).copied().unwrap_or_default();
                    DayMood {
                        day: day.key(),
                        month: day.month(),
                        day_of_month: day.day_of_month(),
                        mood: mood.into(),
                        moments: held.count,
                        holds: DayHolds {
                            note: held.note,
                            habit: held.habit,
                            photo: pictured.contains(&day),
                            task: held.task,
                        },
                    }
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

    /// Checks a habit off for the day, or clears it, and returns the day's habits as they now are.
    pub fn set_habit_checked(
        &self,
        day: String,
        habit: HabitKind,
        checked: bool,
    ) -> Result<Vec<HabitState>, KairoError> {
        let day = Day::parse(&day)?;
        let mut store = self.store()?;
        store.set_habit_checked(day, habit.into(), checked, wall_ms())?;
        Ok(store.habits_for(day)?.into_iter().map(HabitState::from).collect())
    }

    /// Shows or hides a habit everywhere. Its check-offs stay.
    pub fn set_habit_tracked(&self, habit: HabitKind, tracked: bool) -> Result<(), KairoError> {
        self.store()?
            .set_habit_tracked(habit.into(), tracked, wall_ms())?;
        Ok(())
    }

    /// Adds a reminder to the day and returns the day's reminders as they now are.
    pub fn add_reminder(&self, day: String, title: String) -> Result<Vec<DayReminder>, KairoError> {
        let day = Day::parse(&day)?;
        let mut store = self.store()?;
        store.add_reminder(day, &title, &self.device, wall_ms())?;
        Ok(store
            .reminders_for(day)?
            .into_iter()
            .map(DayReminder::from)
            .collect())
    }

    /// Marks a reminder done or not done.
    pub fn set_reminder_done(&self, id: String, done: bool) -> Result<(), KairoError> {
        self.store()?.set_reminder_done(&id, done, wall_ms())?;
        Ok(())
    }

    /// Gives a reminder a time of day, in minutes after midnight, or takes it away with none.
    pub fn set_reminder_time(&self, id: String, minutes: Option<u16>) -> Result<(), KairoError> {
        self.store()?.set_reminder_time(&id, minutes, wall_ms())?;
        Ok(())
    }

    /// Deletes a reminder. True when it was there.
    pub fn delete_reminder(&self, id: String) -> Result<bool, KairoError> {
        Ok(self.store()?.delete_reminder(&id, wall_ms())?)
    }

    /// Export My Data: every day, check-off, habit switch and reminder, in the React Native Kairo's
    /// export format, so either app reads the other's file. Photos stay on this phone (decision 24).
    pub fn export_data(&self) -> Result<String, KairoError> {
        Ok(self.store()?.export(wall_ms())?)
    }

    /// Reads in the file the React Native Kairo wrote with Export My Data, merging it into what the
    /// phone holds: the newer part of each day and reminder wins. All of it comes in or none.
    pub fn import_export(&self, path: String) -> Result<ImportReport, KairoError> {
        let unreadable = |err: std::io::Error| KairoError::Storage {
            message: format!("the file could not be read: {err}"),
        };
        let size = std::fs::metadata(&path).map_err(unreadable)?.len();
        if size > EXPORT_MAX_BYTES {
            return Err(KairoError::BadRequest {
                message: "this file is too large to be a Kairo export".to_owned(),
            });
        }
        let text = std::fs::read_to_string(&path).map_err(|err| match err.kind() {
            std::io::ErrorKind::InvalidData => KairoError::BadRequest {
                message: "this is not a Kairo export this build can read: the file is not text".to_owned(),
            },
            _ => unreadable(err),
        })?;
        let export = ReactNativeExport::parse(&text)?;
        let summary = self.store()?.import(&export)?;
        Ok(ImportReport {
            days_added: summary.days_added,
            days_changed: summary.days_changed,
            check_offs_added: summary.check_offs_added,
            habit_choices_changed: summary.habit_choices_changed,
            reminders_added: summary.reminders_added,
            reminders_changed: summary.reminders_changed,
            goals_added: summary.goals_added,
            goals_changed: summary.goals_changed,
            unreadable: summary.left_out.unreadable,
        })
    }

    /// Removes everything the person has put in: days, habits, reminders and day photos. The days go
    /// first, all or none, and the photos after, so days that would not go still have theirs. A mark is
    /// set down first and taken up last, so one that was cut short is finished by the next open.
    pub fn clear_all(&self) -> Result<(), KairoError> {
        self.clear(true)
    }

    /// Gives the demo year's days things besides their moods, a fixed few each, so what a day
    /// holds can be looked at. Only on the demo file.
    pub fn fill_demo_moments(&self, year: i32, through_day: String) -> Result<(), KairoError> {
        let through = Day::parse(&through_day)?;
        let mut store = self.store()?;
        let habits = [
            Habit::Workout,
            Habit::DrinkWater,
            Habit::ReadBook,
            Habit::Meditate,
            Habit::Journaling,
        ];
        let mut state: u32 = 0x4d4f_4d45 ^ (year as u32).wrapping_mul(2_246_822_519);
        for (day, _) in store.year(year)? {
            if day > through {
                continue;
            }
            state = state.wrapping_mul(1_664_525).wrapping_add(1_013_904_223);
            // Most days hold a little, a few hold a lot, and some only their mood.
            let many = [0, 0, 1, 1, 1, 2, 2, 3, 3, 4, 5][(state >> 16) as usize % 11];
            for habit in habits.iter().take(many) {
                store.set_habit_checked(day, *habit, true, wall_ms())?;
            }
            // Some days have a reminder done too, so every kind but a photo is seen.
            if (state >> 8).is_multiple_of(4) && store.held(day, day)?.get(&day).is_none_or(|held| !held.task)
            {
                let made = store.add_reminder(day, "Call Mom", &format!("demo-{}", day.key()), wall_ms())?;
                store.set_reminder_done(&made.id, true, wall_ms())?;
            }
        }
        Ok(())
    }

    /// Fills the store the app keeps apart for showing Kairo with one made-up person's days, from
    /// 2010 to `today`: moods, notes and habits, simulated in the core from a fixed seed so every
    /// phone shows the same life. Calling it again adds only the days since the last time. The app
    /// calls it only on its prototype file, never on a person's own days. Returns the days added.
    pub fn fill_prototype(&self, today: String) -> Result<u32, KairoError> {
        let today = Day::parse(&today)?;
        let first = Day::parse(PROTOTYPE_BEGAN)?;
        let mut store = self.store()?;
        store.mark_made_up()?;
        // Already there through today or the day before: nothing to add, and no need to look.
        let recent = today.previous().unwrap_or(today);
        if store.entry(today)?.is_some() || store.entry(recent)?.is_some() {
            return Ok(0);
        }
        Ok(store
            .fill_simulated(PROTOTYPE_SEED, first, today, wall_ms())?
            .days_added)
    }

    /// Fills every day of `year` up to `through_day` that has no mood with a made-up one, so the
    /// year map can be looked at full. The app calls this only on its separate demo file.
    pub fn fill_demo_year(&self, year: i32, through_day: String) -> Result<u32, KairoError> {
        let through = Day::parse(&through_day)?;
        let mut store = self.store()?;
        store.mark_made_up()?;
        let mut filled = 0;
        // A fixed sequence (a linear congruential step), so every run paints the same year.
        let mut state: u32 = 0x4b41_4952 ^ (year as u32).wrapping_mul(2_654_435_761);
        for month in kairo_core::year_layout(year) {
            for day_of_month in 1..=month.days {
                state = state.wrapping_mul(1_664_525).wrapping_add(1_013_904_223);
                let Some(day) = Day::from_ymd(year, month.month, day_of_month) else {
                    continue;
                };
                if day > through || store.entry(day)?.is_some() {
                    continue;
                }
                // Mostly good days, as a real year tends to look, and a little better at weekends
                // and in summer (the better of two draws), so "Your year" has something to say.
                let draw = (state >> 16) as usize % 14;
                let lifted = matches!(day.weekday(), 0 | 6) || (6..=8).contains(&month.month);
                let draw = if lifted {
                    draw.min((state >> 3) as usize % 14)
                } else {
                    draw
                };
                let mood = [
                    Mood::APlus,
                    Mood::A,
                    Mood::A,
                    Mood::A,
                    Mood::A,
                    Mood::B,
                    Mood::B,
                    Mood::B,
                    Mood::B,
                    Mood::B,
                    Mood::C,
                    Mood::C,
                    Mood::D,
                    Mood::F,
                ][draw];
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
                // Workouts land more often on the good days, so the year shows a pattern.
                let good = matches!(mood, Mood::APlus | Mood::A);
                if (state >> 4) % 4 < if good { 3 } else { 1 } {
                    store.set_habit_checked(day, Habit::Workout, true, wall_ms())?;
                }
                filled += 1;
            }
        }
        Ok(filled)
    }
}

#[cfg(test)]
mod tests;

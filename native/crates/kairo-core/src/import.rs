//! Reading in what the React Native Kairo exported (its Settings, Export My Data).
//!
//! The file is checked here, at the edge: its envelope must be right or nothing is read, and each
//! day, check-off and reminder inside it is read by the rules the React Native app reads its own
//! storage by. One that breaks them is left out and counted, never guessed at.
//!
//! Reading in is a merge, not a replacement. Each part of a day or a reminder keeps the time it last
//! changed, and the newer part wins, the same rule two phones will sync by. So reading the same file
//! twice changes nothing the second time, and nothing made here after the export is lost to it.
//! Two copies of a part with the same time and different values are settled by the values alone,
//! so two files read in either order leave the same data.

use std::collections::{BTreeMap, HashSet};

use rusqlite::{OptionalExtension, Transaction, params};
use serde_json::{Map, Value};

use crate::goal_file::{GoalsMerged, ImportedGoal, merge_goal, read_goals};
use crate::store::{normalize_reminder_title, observe, read_entry};
use crate::{
    CoreError, Day, Habit, LATEST_SEEN_MS, LATEST_TIME_MS, MINUTES_IN_A_DAY, Mood, Store, normalize_note,
};

pub(crate) const KIND: &str = "kairo.localExport.v1";
pub(crate) const FORMAT_REVISION: i64 = 1;
pub(crate) const ENTRIES_KEY: &str = "kairo.entries";
pub(crate) const HABITS_KEY: &str = "kairo.habitSelections";
/// Kairo's own: when each habit was last checked or cleared on a day.
pub(crate) const HABIT_CHANGES_KEY: &str = "kairo.habitSelections.times";
/// At the file's top level, true when its days are Prototype Mode's.
pub(crate) const MADE_UP_KEY: &str = "madeUp";
pub(crate) const TRACKED_KEY: &str = "kairo.trackedHabits";
pub(crate) const TRACKED_TIMES_KEY: &str = "kairo.trackedHabits.syncTimes";
pub(crate) const GOALS_KEY: &str = "kairo.goals";
pub(crate) const CHANGE_CLOCK_KEY: &str = "kairo.sync.changeClock.v1";
pub(crate) const DAY_REMINDERS_PREFIX: &str = "kairo.tasks.day.";
/// Longer than any id either app makes. A longer one is not an id.
const REMINDER_ID_MAX_CHARS: usize = 128;

/// A day from the file, with the time each part last changed.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ImportedDay {
    pub day: Day,
    pub mood: Mood,
    pub note: String,
    pub created_at_ms: i64,
    pub mood_at_ms: i64,
    pub note_at_ms: i64,
}

/// A habit checked off for a day, or cleared, and when. A file from the React Native app keeps no
/// time for it and no clears, so there it was so by the time the file was made.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct ImportedCheckOff {
    pub day: Day,
    pub habit: Habit,
    pub checked: bool,
    pub at_ms: i64,
}

/// Whether a habit shows, and when that was last switched.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct ImportedTracking {
    pub habit: Habit,
    pub tracked: bool,
    pub switched_at_ms: i64,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ImportedReminder {
    pub id: String,
    pub day: Day,
    pub title: String,
    pub done: bool,
    /// Minutes after midnight, or none.
    pub remind_minutes: Option<u16>,
    /// Its place in the day's list, lowest first.
    pub sort_index: i64,
    pub created_at_ms: i64,
    pub done_at_ms: i64,
    pub remind_at_ms: i64,
    pub order_at_ms: i64,
}

/// What the file holds that this build does not read in. The file is not changed, so a later build
/// that knows these can read the same file again.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct LeftOut {
    /// Days, check-offs, reminders, goals and goals' days the file holds in a form neither app accepts.
    pub unreadable: u32,
}

/// The file's contents, checked and typed. Nothing in here can break a rule the store relies on.
#[derive(Debug, Clone, PartialEq)]
pub struct ReactNativeExport {
    /// The time the file speaks for: the later of when it was made and the newest change its phone
    /// had stamped. That phone's change times run ahead of its clock after the clock is set back, so
    /// the export time alone can be earlier than changes in the file. A fact the file gives no time
    /// for (a habit checked off, a habit hidden long ago) was so as of this time.
    pub as_of_ms: i64,
    pub days: Vec<ImportedDay>,
    pub check_offs: Vec<ImportedCheckOff>,
    pub tracking: Vec<ImportedTracking>,
    pub reminders: Vec<ImportedReminder>,
    pub goals: Vec<ImportedGoal>,
    pub left_out: LeftOut,
}

/// What reading the file in changed.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct ImportSummary {
    pub days_added: u32,
    pub days_changed: u32,
    /// Checked off or cleared.
    pub check_offs_added: u32,
    pub habit_choices_changed: u32,
    pub reminders_added: u32,
    pub reminders_changed: u32,
    pub goals_added: u32,
    pub goals_changed: u32,
    pub left_out: LeftOut,
}

fn bad(why: &str) -> CoreError {
    CoreError::BadImport(why.to_owned())
}

/// A time in whole milliseconds after 1970 and before 2200, or none. One in the last year before 2200
/// is read as that year's start: the clock follows what it reads, and needs room for later changes.
pub(crate) fn time(value: Option<&Value>) -> Option<i64> {
    let number = value?.as_f64()?;
    if number.fract() != 0.0 || number <= 0.0 || number >= LATEST_TIME_MS as f64 {
        return None;
    }
    Some((number as i64).min(LATEST_SEEN_MS))
}

/// The JSON text stored under `key`, parsed. None when the key is absent, an error when its value
/// is not JSON: a whole part of the file that cannot be read stops the import, so nobody is told
/// their days came in when they did not.
fn stored(kv: &Map<String, Value>, key: &str) -> Result<Option<Value>, CoreError> {
    match kv.get(key) {
        None => Ok(None),
        Some(Value::String(text)) => serde_json::from_str(&mend_lone_surrogates(text))
            .map(Some)
            .map_err(|_| bad(&format!("{key} is not readable"))),
        Some(_) => Err(bad(&format!("{key} is not text"))),
    }
}

/// `JSON.parse` keeps half of a surrogate pair written as an escape, and serde_json refuses it.
/// The React Native app can write one: its note limit cuts by UTF-16 unit, through an emoji. Each
/// lone half is read as U+FFFD, so one cut note does not make a whole part of the file unreadable.
fn mend_lone_surrogates(text: &str) -> std::borrow::Cow<'_, str> {
    let bytes = text.as_bytes();
    let unit = |at: usize| -> Option<u16> {
        let hex = bytes.get(at..at + 6)?;
        if hex[0] != b'\\' || hex[1] != b'u' || !hex[2..].iter().all(u8::is_ascii_hexdigit) {
            return None;
        }
        u16::from_str_radix(std::str::from_utf8(&hex[2..]).ok()?, 16).ok()
    };
    let (mut out, mut copied, mut at) = (String::new(), 0, 0);
    while at < bytes.len() {
        if bytes[at] != b'\\' {
            at += 1;
            continue;
        }
        match unit(at) {
            Some(0xD800..=0xDBFF) if matches!(unit(at + 6), Some(0xDC00..=0xDFFF)) => at += 12,
            Some(0xD800..=0xDFFF) => {
                out.push_str(&text[copied..at]);
                out.push_str("\\ufffd");
                at += 6;
                copied = at;
            }
            // Any other escape, an escaped backslash included: step over what it escapes.
            _ => at += 2,
        }
    }
    if copied == 0 {
        std::borrow::Cow::Borrowed(text)
    } else {
        out.push_str(&text[copied..]);
        std::borrow::Cow::Owned(out)
    }
}

impl ReactNativeExport {
    pub fn parse(json: &str) -> Result<ReactNativeExport, CoreError> {
        let root: Value = serde_json::from_str(json).map_err(|_| bad("the file is not JSON"))?;
        let root = root.as_object().ok_or_else(|| bad("the file is not an export"))?;
        if root.get("kind").and_then(Value::as_str) != Some(KIND) {
            return Err(bad("it is not a Kairo export"));
        }
        if root.get("formatRevision").and_then(Value::as_i64) != Some(FORMAT_REVISION) {
            return Err(bad("it was made by a Kairo this build does not know"));
        }
        if root.get(MADE_UP_KEY).and_then(Value::as_bool) == Some(true) {
            return Err(bad("its days are made up, from Prototype Mode"));
        }
        let made_at_ms =
            time(root.get("exportedAtMs")).ok_or_else(|| bad("it does not say when it was made"))?;
        let kv = root
            .get("kv")
            .and_then(Value::as_object)
            .ok_or_else(|| bad("it holds no data"))?;

        // A change clock that cannot be read is not a reason to refuse the file.
        let stamped_ms = stored(kv, CHANGE_CLOCK_KEY)
            .ok()
            .flatten()
            .and_then(|clock| time(Some(&clock)));
        let as_of_ms = made_at_ms.max(stamped_ms.unwrap_or(0));

        let mut left_out = LeftOut::default();
        let days = read_days(stored(kv, ENTRIES_KEY)?, &mut left_out)?;
        let check_offs = read_check_offs(
            stored(kv, HABITS_KEY)?,
            stored(kv, HABIT_CHANGES_KEY)?,
            as_of_ms,
            &mut left_out,
        )?;
        let tracking = read_tracking(
            stored(kv, TRACKED_KEY)?,
            // The React Native app reads unreadable switch times as none.
            stored(kv, TRACKED_TIMES_KEY).ok().flatten(),
            as_of_ms,
        )?;
        let reminders = read_reminders(kv, as_of_ms, &mut left_out);
        let goals = read_goals(stored(kv, GOALS_KEY)?, as_of_ms, &mut left_out.unreadable);

        Ok(ReactNativeExport {
            as_of_ms,
            days,
            check_offs,
            tracking,
            reminders,
            goals,
            left_out,
        })
    }
}

/// `isValidMoodEntry`, `noteTimeOf` and `moodTimeOf` from the React Native app's `data/model/entry.js`.
fn read_day(key: &str, value: &Value) -> Option<ImportedDay> {
    let day = Day::parse(key).ok()?;
    if value.get("date").and_then(Value::as_str) != Some(key) {
        return None;
    }
    let mood = Mood::parse(value.get("mood")?.as_str()?).ok()?;
    let note = normalize_note(value.get("note")?.as_str()?);
    let created_at_ms = time(value.get("createdAt"))?;
    let updated_at_ms = time(value.get("updatedAt"))?;
    if created_at_ms > updated_at_ms {
        return None;
    }
    // A part written before parts had their own time changed when the day did. An empty note with
    // no time was never written, which the React Native app records as 0.
    let mood_at_ms = time(value.get("moodAt"))
        .filter(|at| *at <= updated_at_ms)
        .unwrap_or(updated_at_ms);
    let note_at_ms = if value.get("noteAt").and_then(Value::as_f64) == Some(0.0) {
        0
    } else {
        time(value.get("noteAt"))
            .filter(|at| *at <= updated_at_ms)
            .unwrap_or(if note.is_empty() { 0 } else { updated_at_ms })
    };
    Some(ImportedDay {
        day,
        mood,
        note,
        // A day was made no later than its grade was set. The React Native app can write a grade
        // time of 1 on a day made now, and the day must not then read as changed before it was made.
        created_at_ms: created_at_ms.min(mood_at_ms),
        mood_at_ms,
        note_at_ms,
    })
}

fn read_days(entries: Option<Value>, left_out: &mut LeftOut) -> Result<Vec<ImportedDay>, CoreError> {
    let Some(entries) = entries else {
        return Ok(Vec::new());
    };
    let entries = entries
        .as_object()
        .ok_or_else(|| bad("its days are not readable"))?;
    let mut days = Vec::with_capacity(entries.len());
    for (key, value) in entries {
        match read_day(key, value) {
            Some(day) => days.push(day),
            None => left_out.unreadable += 1,
        }
    }
    Ok(days)
}

fn read_check_offs(
    selections: Option<Value>,
    changes: Option<Value>,
    as_of_ms: i64,
    left_out: &mut LeftOut,
) -> Result<Vec<ImportedCheckOff>, CoreError> {
    let Some(envelope) = selections else {
        return Ok(Vec::new());
    };
    let by_day = envelope
        .get("selections")
        .and_then(Value::as_object)
        .ok_or_else(|| bad("its habits are not readable"))?;
    let mut found: BTreeMap<(Day, Habit), (bool, i64)> = BTreeMap::new();
    for (key, ids) in by_day {
        let (Ok(day), Some(ids)) = (Day::parse(key), ids.as_array()) else {
            left_out.unreadable += 1;
            continue;
        };
        for id in ids {
            match id.as_str().map(Habit::parse) {
                Some(Ok(habit)) => {
                    found.insert((day, habit), (true, as_of_ms));
                }
                _ => left_out.unreadable += 1,
            }
        }
    }
    // The times say more than the list, so where a habit has one it is the one that counts.
    for (key, habits) in changes.as_ref().and_then(Value::as_object).into_iter().flatten() {
        let (Ok(day), Some(habits)) = (Day::parse(key), habits.as_object()) else {
            left_out.unreadable += 1;
            continue;
        };
        for (id, change) in habits {
            let checked = change.get("checked").and_then(Value::as_bool);
            match (Habit::parse(id), checked, time(change.get("at"))) {
                (Ok(habit), Some(checked), Some(at_ms)) => {
                    found.insert((day, habit), (checked, at_ms));
                }
                _ => left_out.unreadable += 1,
            }
        }
    }
    Ok(found
        .into_iter()
        .map(|((day, habit), (checked, at_ms))| ImportedCheckOff {
            day,
            habit,
            checked,
            at_ms,
        })
        .collect())
}

/// A habit the file shows and never switched says nothing: showing is where every habit starts. A
/// hidden habit with no time of its own was hidden by the time the file was made.
fn read_tracking(
    tracked: Option<Value>,
    times: Option<Value>,
    as_of_ms: i64,
) -> Result<Vec<ImportedTracking>, CoreError> {
    let Some(tracked) = tracked else {
        return Ok(Vec::new());
    };
    let tracked = tracked
        .as_array()
        .ok_or_else(|| bad("its habit choices are not readable"))?;
    let shown = |habit: Habit| tracked.iter().any(|id| id.as_str() == Some(habit.id()));
    let mut out = Vec::new();
    for habit in Habit::ALL {
        let switched = time(times.as_ref().and_then(|times| times.get(habit.id())));
        match (shown(habit), switched) {
            (true, None) => {}
            (tracked, Some(switched_at_ms)) => out.push(ImportedTracking {
                habit,
                tracked,
                switched_at_ms,
            }),
            (false, None) => out.push(ImportedTracking {
                habit,
                tracked: false,
                switched_at_ms: as_of_ms,
            }),
        }
    }
    Ok(out)
}

/// `normalizeDayShardItem` from the React Native app's `tasksStorage.js`. A reminder with no made
/// time was there by the time the file was made.
fn read_reminder(day: Day, value: &Value, place: usize, as_of_ms: i64) -> Option<ImportedReminder> {
    let id = value.get("id")?.as_str()?;
    if id.is_empty() || id.chars().count() > REMINDER_ID_MAX_CHARS {
        return None;
    }
    let title = normalize_reminder_title(value.get("title")?.as_str()?)?;
    let created_at_ms = time(value.get("createdAt")).unwrap_or(as_of_ms);
    let done_at_ms = time(value.get("doneAt")).unwrap_or(created_at_ms);
    // The React Native app rounds a time of day to the minute and drops one outside the day. A part
    // with no time of its own was set when the reminder was made.
    let remind_minutes = value
        .get("reminderMinutes")
        .and_then(Value::as_f64)
        .map(f64::round)
        .filter(|minutes| (0.0..f64::from(MINUTES_IN_A_DAY)).contains(minutes))
        .map(|minutes| minutes as u16);
    let remind_at_ms = time(value.get("remindAt")).unwrap_or(created_at_ms);
    // Its place in the day's list, as the person left it. With none written, where it sits in the file.
    let sort_index = value
        .get("sortIndex")
        .and_then(Value::as_f64)
        .filter(|index| index.is_finite() && index.abs() < 1e15)
        .map_or(place as i64, |index| index.floor() as i64);
    let order_at_ms = time(value.get("orderAt")).unwrap_or(created_at_ms);
    Some(ImportedReminder {
        id: id.to_owned(),
        day,
        title,
        done: value.get("done").and_then(Value::as_bool) == Some(true),
        remind_minutes,
        sort_index,
        created_at_ms,
        done_at_ms,
        remind_at_ms,
        order_at_ms,
    })
}

fn read_reminders(kv: &Map<String, Value>, as_of_ms: i64, left_out: &mut LeftOut) -> Vec<ImportedReminder> {
    let mut reminders: Vec<ImportedReminder> = Vec::new();
    let mut ids = HashSet::new();
    for (key, value) in kv {
        let Some(date) = key.strip_prefix(DAY_REMINDERS_PREFIX) else {
            continue;
        };
        let items = value
            .as_str()
            .and_then(|text| serde_json::from_str::<Value>(&mend_lone_surrogates(text)).ok());
        let (Ok(day), Some(Value::Array(items))) = (Day::parse(date), items) else {
            left_out.unreadable += 1;
            continue;
        };
        for (place, item) in items.iter().enumerate() {
            match read_reminder(day, item, place, as_of_ms) {
                // One id is one reminder. A second with the same id is not read.
                Some(reminder) if ids.insert(reminder.id.clone()) => reminders.push(reminder),
                _ => left_out.unreadable += 1,
            }
        }
    }
    reminders
}

impl Store {
    /// Merges the file into what the phone holds, in one transaction: all of it or none. The newer
    /// part wins, part by part. Every time in the file is taken in by the change clock, so the next
    /// change made here orders after everything read in.
    pub fn import(&mut self, export: &ReactNativeExport) -> Result<ImportSummary, CoreError> {
        let tx = self.conn.transaction()?;
        let mut summary = ImportSummary {
            left_out: export.left_out,
            ..ImportSummary::default()
        };
        let mut newest = export.as_of_ms;

        for day in &export.days {
            newest = newest
                .max(day.mood_at_ms)
                .max(day.note_at_ms)
                .max(day.created_at_ms);
            merge_day(&tx, day, &mut summary)?;
        }
        for check_off in &export.check_offs {
            newest = newest.max(check_off.at_ms);
            merge_check_off(&tx, *check_off, &mut summary)?;
        }
        for tracking in &export.tracking {
            newest = newest.max(tracking.switched_at_ms);
            merge_tracking(&tx, *tracking, &mut summary)?;
        }
        for reminder in &export.reminders {
            newest = newest
                .max(reminder.created_at_ms)
                .max(reminder.done_at_ms)
                .max(reminder.remind_at_ms)
                .max(reminder.order_at_ms);
            merge_reminder(&tx, reminder, &mut summary)?;
        }
        let mut merged = GoalsMerged::default();
        for goal in &export.goals {
            newest = newest.max(goal.newest_ms());
            merge_goal(&tx, goal, &mut merged)?;
        }
        summary.goals_added = merged.added;
        summary.goals_changed = merged.changed;

        observe(&tx, newest)?;
        tx.commit()?;
        Ok(summary)
    }
}

/// A day removed here keeps the time of its last removal, and that time is a floor for what a file
/// can bring: a copy of the day whose grade and note are both older than it is not read, and from
/// a copy that is read, a note older than it does not count. This holds whether or not the day has
/// been graded again since, so two files leave the same day in whichever order they are read.
/// A change at the removal's own moment counts as after it.
fn merge_day(tx: &Transaction<'_>, day: &ImportedDay, summary: &mut ImportSummary) -> Result<(), CoreError> {
    let removed_at_ms: i64 = tx
        .query_row(
            "SELECT removed_at_ms FROM removed_days WHERE date = ?1",
            params![day.day.key()],
            |row| row.get(0),
        )
        .optional()?
        .unwrap_or(0);
    if day.mood_at_ms.max(day.note_at_ms) < removed_at_ms {
        return Ok(());
    }
    let (file_note, file_note_at_ms) = if day.note_at_ms >= removed_at_ms {
        (day.note.as_str(), day.note_at_ms)
    } else {
        ("", 0)
    };
    let Some(held) = read_entry(tx, day.day)? else {
        tx.execute(
            "INSERT INTO mood_entries (date, mood, note, created_at_ms, updated_at_ms, mood_at_ms, note_at_ms)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
            params![
                day.day.key(),
                day.mood.as_str(),
                file_note,
                day.created_at_ms,
                day.mood_at_ms.max(file_note_at_ms),
                day.mood_at_ms,
                file_note_at_ms
            ],
        )?;
        summary.days_added += 1;
        return Ok(());
    };
    let (mood, mood_at_ms) = if (day.mood_at_ms, day.mood.as_str()) > (held.mood_at_ms, held.mood.as_str()) {
        (day.mood, day.mood_at_ms)
    } else {
        (held.mood, held.mood_at_ms)
    };
    let (note, note_at_ms) = if (file_note_at_ms, file_note) > (held.note_at_ms, held.note.as_str()) {
        (file_note, file_note_at_ms)
    } else {
        (held.note.as_str(), held.note_at_ms)
    };
    let created_at_ms = held.created_at_ms.min(day.created_at_ms);
    if mood == held.mood
        && note == held.note
        && mood_at_ms == held.mood_at_ms
        && note_at_ms == held.note_at_ms
    {
        if created_at_ms != held.created_at_ms {
            tx.execute(
                "UPDATE mood_entries SET created_at_ms = ?1 WHERE date = ?2",
                params![created_at_ms, day.day.key()],
            )?;
        }
        return Ok(());
    }
    tx.execute(
        "UPDATE mood_entries SET mood = ?1, note = ?2, created_at_ms = ?3, updated_at_ms = ?4, mood_at_ms = ?5, note_at_ms = ?6
         WHERE date = ?7",
        params![
            mood.as_str(),
            note,
            created_at_ms,
            mood_at_ms.max(note_at_ms),
            mood_at_ms,
            note_at_ms,
            day.day.key()
        ],
    )?;
    if mood != held.mood || note != held.note {
        summary.days_changed += 1;
    }
    Ok(())
}

/// The later of the two stands, a check-off over a clear at the same moment.
fn merge_check_off(
    tx: &Transaction<'_>,
    check_off: ImportedCheckOff,
    summary: &mut ImportSummary,
) -> Result<(), CoreError> {
    let held: Option<(bool, i64)> = tx
        .query_row(
            "SELECT checked, changed_at_ms FROM habit_checks WHERE date = ?1 AND habit_id = ?2",
            params![check_off.day.key(), check_off.habit.id()],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .optional()?;
    if held.is_some_and(|(checked, at_ms)| (at_ms, checked) >= (check_off.at_ms, check_off.checked)) {
        return Ok(());
    }
    tx.execute(
        "INSERT INTO habit_checks (date, habit_id, checked, changed_at_ms) VALUES (?1, ?2, ?3, ?4)
         ON CONFLICT(date, habit_id) DO UPDATE SET checked = excluded.checked, changed_at_ms = excluded.changed_at_ms",
        params![
            check_off.day.key(),
            check_off.habit.id(),
            check_off.checked,
            check_off.at_ms
        ],
    )?;
    if held.is_some_and(|(checked, _)| checked) != check_off.checked {
        summary.check_offs_added += 1;
    }
    Ok(())
}

fn merge_tracking(
    tx: &Transaction<'_>,
    tracking: ImportedTracking,
    summary: &mut ImportSummary,
) -> Result<(), CoreError> {
    let held: Option<(bool, i64)> = tx
        .query_row(
            "SELECT tracked, switched_at_ms FROM habit_tracking WHERE habit_id = ?1",
            params![tracking.habit.id()],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .optional()?;
    if held.is_some_and(|(tracked, switched_at_ms)| {
        (switched_at_ms, tracked) >= (tracking.switched_at_ms, tracking.tracked)
    }) {
        return Ok(());
    }
    tx.execute(
        "INSERT INTO habit_tracking (habit_id, tracked, switched_at_ms) VALUES (?1, ?2, ?3)
         ON CONFLICT(habit_id) DO UPDATE SET tracked = excluded.tracked, switched_at_ms = excluded.switched_at_ms",
        params![tracking.habit.id(), tracking.tracked, tracking.switched_at_ms],
    )?;
    if held.is_none_or(|(tracked, _)| tracked) != tracking.tracked {
        summary.habit_choices_changed += 1;
    }
    Ok(())
}

struct HeldReminder {
    date: String,
    title: String,
    title_at_ms: i64,
    sort_index: i64,
    order_at_ms: i64,
    done: bool,
    remind_minutes: Option<u16>,
    created_at_ms: i64,
    done_at_ms: i64,
    remind_at_ms: i64,
    deleted_at_ms: Option<i64>,
}

/// A reminder's words and day never change in the React Native app, so done, the time of day and
/// deleted are what can differ. Each part goes to its newer copy. A reminder deleted here comes back
/// only if the file made it, marked it done or open, or gave it a time of day at or after the
/// delete: the React Native app's rule for two phones (its audit row 74).
fn merge_reminder(
    tx: &Transaction<'_>,
    reminder: &ImportedReminder,
    summary: &mut ImportSummary,
) -> Result<(), CoreError> {
    let held: Option<HeldReminder> = tx
        .query_row(
            "SELECT done, remind_minutes, created_at_ms, done_at_ms, remind_at_ms, deleted_at_ms, date, title, title_at_ms,
                    sort_index, order_at_ms
             FROM reminders WHERE id = ?1",
            params![reminder.id],
            |row| {
                Ok(HeldReminder {
                    done: row.get(0)?,
                    remind_minutes: row.get(1)?,
                    created_at_ms: row.get(2)?,
                    done_at_ms: row.get(3)?,
                    remind_at_ms: row.get(4)?,
                    deleted_at_ms: row.get(5)?,
                    date: row.get(6)?,
                    title: row.get(7)?,
                    title_at_ms: row.get(8)?,
                    sort_index: row.get(9)?,
                    order_at_ms: row.get(10)?,
                })
            },
        )
        .optional()?;
    let Some(held) = held else {
        tx.execute(
            "INSERT INTO reminders (id, date, title, done, remind_minutes, sort_index, created_at_ms, title_at_ms, done_at_ms, remind_at_ms, order_at_ms)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?7, ?8, ?9, ?10)",
            params![
                reminder.id,
                reminder.day.key(),
                reminder.title,
                reminder.done,
                reminder.remind_minutes,
                reminder.sort_index,
                reminder.created_at_ms,
                reminder.done_at_ms,
                reminder.remind_at_ms,
                reminder.order_at_ms
            ],
        )?;
        summary.reminders_added += 1;
        return Ok(());
    };
    let (done_at_ms, done) = (reminder.done_at_ms, reminder.done).max((held.done_at_ms, held.done));
    let (remind_at_ms, remind_minutes) =
        (reminder.remind_at_ms, reminder.remind_minutes).max((held.remind_at_ms, held.remind_minutes));
    // Its place in the list goes to the newer copy too. Moving a reminder does not bring a deleted
    // one back, so the place's time is not part of what keeps it alive.
    let (order_at_ms, sort_index) =
        (reminder.order_at_ms, reminder.sort_index).max((held.order_at_ms, held.sort_index));
    let live_at_ms = reminder
        .created_at_ms
        .max(reminder.done_at_ms)
        .max(reminder.remind_at_ms);
    let comes_back = held
        .deleted_at_ms
        .is_some_and(|deleted_at_ms| live_at_ms >= deleted_at_ms);
    let created_at_ms = held.created_at_ms.min(reminder.created_at_ms);
    // The file keeps no time for a reminder's words or its day: they are as old as the reminder.
    // Two copies that disagree are settled like every other part, by time and then by value.
    let file_day = reminder.day.key();
    let (title_at_ms, title, date) = (reminder.created_at_ms, reminder.title.as_str(), file_day.as_str())
        .max((held.title_at_ms, held.title.as_str(), held.date.as_str()));
    let same = (
        done,
        done_at_ms,
        remind_minutes,
        remind_at_ms,
        created_at_ms,
        title_at_ms,
        title,
        date,
    ) == (
        held.done,
        held.done_at_ms,
        held.remind_minutes,
        held.remind_at_ms,
        held.created_at_ms,
        held.title_at_ms,
        held.title.as_str(),
        held.date.as_str(),
    ) && (sort_index, order_at_ms) == (held.sort_index, held.order_at_ms);
    if same && !comes_back {
        return Ok(());
    }
    tx.execute(
        "UPDATE reminders SET done = ?1, done_at_ms = ?2, remind_minutes = ?3, remind_at_ms = ?4, created_at_ms = ?5,
                deleted_at_ms = CASE WHEN ?6 THEN NULL ELSE deleted_at_ms END,
                title_at_ms = ?8, title = ?9, date = ?10, sort_index = ?11, order_at_ms = ?12
         WHERE id = ?7",
        params![
            done,
            done_at_ms,
            remind_minutes,
            remind_at_ms,
            created_at_ms,
            comes_back,
            reminder.id,
            title_at_ms,
            title,
            date,
            sort_index,
            order_at_ms
        ],
    )?;
    let shows = held.deleted_at_ms.is_none() || comes_back;
    if comes_back || (shows && (done != held.done || remind_minutes != held.remind_minutes)) {
        summary.reminders_changed += 1;
    }
    Ok(())
}

#[cfg(test)]
mod tests;

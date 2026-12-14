//! Goals in the React Native app's export file (`kairo.goals`, its `GoalsRecord` version 2), both
//! ways: read in by `Store::import`, written by `Store::export`.
//!
//! Reading follows that app's `normalizeGoal` (`src/data/model/goal.js`), so a goal comes in as that
//! app would load it. Merging is part by part, as its sync does (audit rows 72 and 77): the goal's
//! status, its length and its details each keep the copy with the later time, and each logged day
//! keeps the copy logged later. A tie goes to the larger value, so two files leave the same goal in
//! whichever order they are read. A goal deleted on this phone stays deleted: a file can't bring
//! it back. Milestones and a goal's reminder are not kept by this build.

use std::collections::BTreeMap;
use std::num::NonZeroU32;

use rusqlite::{OptionalExtension, Transaction, params};
use serde_json::{Map, Value, json};

use crate::goal::{
    GOAL_LOG_NOTE_MAX_CHARS, GOAL_NOTES_MAX_CHARS, GOAL_TITLE_MAX_CHARS, GOAL_UNIT_MAX_CHARS, Goal,
    GoalCategory, GoalDetails, GoalFrequency, GoalKind, GoalLength, GoalLog, GoalProgress, GoalStatus,
    read_goal, read_logs,
};
use crate::store::as_note;
use crate::{CoreError, Day, Store};

/// Longer than any id either app makes. A longer one is not an id.
const GOAL_ID_MAX_CHARS: usize = 128;

/// A goal from the file with its logged days, checked against every rule the store keeps.
#[derive(Debug, Clone, PartialEq)]
pub struct ImportedGoal {
    pub goal: Goal,
    pub logs: Vec<GoalLog>,
}

/// What reading goals in changed.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct GoalsMerged {
    pub added: u32,
    pub changed: u32,
}

/// A time in whole milliseconds after 1970 and before 2200, or none.
fn time(value: Option<&Value>) -> Option<i64> {
    crate::import::time(value)
}

/// The goals in the record. `unreadable` counts each goal or logged day that is not read.
pub(crate) fn read_goals(record: Option<Value>, as_of_ms: i64, unreadable: &mut u32) -> Vec<ImportedGoal> {
    let Some(record) = record else { return Vec::new() };
    let Some(by_id) = record.get("goalsById").and_then(Value::as_object) else {
        *unreadable += 1;
        return Vec::new();
    };
    let mut goals = Vec::new();
    for (key, raw) in by_id {
        match read_goal_entry(key, raw, as_of_ms, unreadable) {
            Some(goal) => goals.push(goal),
            None => *unreadable += 1,
        }
    }
    goals
}

fn read_goal_entry(key: &str, raw: &Value, as_of_ms: i64, unreadable: &mut u32) -> Option<ImportedGoal> {
    let id = raw.get("id").and_then(Value::as_str)?;
    if id.is_empty() || id != key || id.chars().count() > GOAL_ID_MAX_CHARS {
        return None;
    }
    let text = |value: Option<&Value>, max: usize| {
        value
            .and_then(Value::as_str)
            .map_or(String::new(), |s| as_note(s, max))
    };
    let title = text(raw.get("title"), GOAL_TITLE_MAX_CHARS);
    if title.is_empty() {
        return None;
    }
    let progress = raw.get("progress");
    let target_value = progress
        .and_then(|p| p.get("targetValue"))
        .and_then(Value::as_f64)
        .filter(|v| v.is_finite() && *v > 0.0)
        .unwrap_or(1.0);
    let parse = |field: &str| raw.get(field).and_then(Value::as_str);
    let details = GoalDetails {
        kind: parse("type").and_then(GoalKind::parse).unwrap_or(GoalKind::Habit),
        title,
        category: parse("category")
            .and_then(GoalCategory::parse)
            .unwrap_or(GoalCategory::Personal),
        custom_category: parse("customCategory").map(str::to_owned),
        accent_color: parse("accentColor").unwrap_or("#FF9500").to_owned(),
        target_value,
        unit: text(progress.and_then(|p| p.get("unit")), GOAL_UNIT_MAX_CHARS),
        frequency: progress
            .and_then(|p| p.get("frequency"))
            .and_then(Value::as_str)
            .and_then(GoalFrequency::parse)
            .unwrap_or(GoalFrequency::None),
        notes: text(raw.get("notes"), GOAL_NOTES_MAX_CHARS),
    };

    // `normalizeGoal`'s times: a missing creation time is the file's own, a missing update time is
    // the creation time, and a part's time that is missing or after the fields' is the fields' time.
    let updated = time(raw.get("updatedAt"));
    let created_at_ms = time(raw.get("createdAt")).unwrap_or(as_of_ms);
    let updated_at_ms = updated.unwrap_or(created_at_ms);
    let fields_at_ms = time(raw.get("fieldsAt"))
        .filter(|at| *at <= updated_at_ms)
        .unwrap_or(updated_at_ms);
    let part = |field: &str| {
        time(raw.get(field))
            .filter(|at| *at <= fields_at_ms)
            .unwrap_or(fields_at_ms)
    };
    let (status_at_ms, length_at_ms, details_at_ms) = (part("statusAt"), part("lengthAt"), part("detailsAt"));

    let completed_at = time(raw.get("completedAt"));
    let status = match parse("status") {
        Some("completed") => GoalStatus::Completed {
            at_ms: completed_at.unwrap_or(status_at_ms),
        },
        Some("archived") => GoalStatus::Paused {
            at_ms: time(raw.get("archivedAt")).unwrap_or(status_at_ms),
            completed_at_ms: completed_at,
        },
        _ => GoalStatus::Active,
    };
    let length = match raw.get("durationDays") {
        Some(Value::Null) => Some(GoalLength::NeverEnding),
        Some(days) => days
            .as_f64()
            .filter(|d| d.is_finite() && *d >= 1.0)
            .map(|d| d.floor().min(f64::from(u32::MAX)) as u32)
            .and_then(NonZeroU32::new)
            .map(GoalLength::Days),
        None => None,
    };

    // One log per day: of two, the one logged later, as `canonicalizeGoalModel` keeps.
    let mut logs: BTreeMap<Day, GoalLog> = BTreeMap::new();
    for entry in raw.get("history").and_then(Value::as_array).into_iter().flatten() {
        match read_log(entry, as_of_ms) {
            Some(log) => {
                if logs.get(&log.day).is_none_or(|held| later(&log, held)) {
                    logs.insert(log.day, log);
                }
            }
            None => *unreadable += 1,
        }
    }

    Some(ImportedGoal {
        goal: Goal {
            id: id.to_owned(),
            details,
            status,
            length,
            created_at_ms: created_at_ms.min(fields_at_ms),
            updated_at_ms,
            fields_at_ms,
            status_at_ms,
            length_at_ms,
            details_at_ms,
        },
        logs: logs.into_values().collect(),
    })
}

/// `normalizeHistory`: a real day and a number; a number below 0 is 0.
fn read_log(entry: &Value, as_of_ms: i64) -> Option<GoalLog> {
    let day = Day::parse(entry.get("date")?.as_str()?).ok()?;
    let value = entry.get("value")?.as_f64().filter(|v| v.is_finite())?.max(0.0);
    Some(GoalLog {
        day,
        value,
        note: entry
            .get("note")
            .and_then(Value::as_str)
            .map_or(String::new(), |note| as_note(note, GOAL_LOG_NOTE_MAX_CHARS)),
        created_at_ms: time(entry.get("createdAt")).unwrap_or(as_of_ms),
    })
}

/// The log that wins a day: the later one, then the larger amount, then the later note.
fn later(a: &GoalLog, b: &GoalLog) -> bool {
    (a.created_at_ms, a.value, a.note.as_str()) > (b.created_at_ms, b.value, b.note.as_str())
}

/// A part's copy that wins: the later time, then the larger value written out, so the choice does
/// not depend on which copy was here first.
fn wins<T: std::fmt::Debug>(file: (i64, &T), held: (i64, &T)) -> bool {
    (file.0, format!("{:?}", file.1)) > (held.0, format!("{:?}", held.1))
}

/// Merges one goal from the file, its logged days with it. The caller's transaction holds it all.
pub(crate) fn merge_goal(
    tx: &Transaction<'_>,
    file: &ImportedGoal,
    merged: &mut GoalsMerged,
) -> Result<(), CoreError> {
    let deleted: Option<Option<i64>> = tx
        .query_row(
            "SELECT deleted_at_ms FROM goals WHERE id = ?1",
            params![file.goal.id],
            |row| row.get(0),
        )
        .optional()?;
    let held = match deleted {
        Some(Some(_)) => return Ok(()),
        Some(None) => read_goal(tx, &file.goal.id)?,
        None => None,
    };
    let Some(held) = held else {
        insert_goal(tx, &file.goal)?;
        for log in &file.logs {
            put_log(tx, &file.goal.id, log)?;
        }
        merged.added += 1;
        return Ok(());
    };

    let (f, h) = (&file.goal, &held);
    let (status, status_at_ms) = if wins((f.status_at_ms, &f.status), (h.status_at_ms, &h.status)) {
        (f.status, f.status_at_ms)
    } else {
        (h.status, h.status_at_ms)
    };
    let (length, length_at_ms) = if wins((f.length_at_ms, &f.length), (h.length_at_ms, &h.length)) {
        (f.length, f.length_at_ms)
    } else {
        (h.length, h.length_at_ms)
    };
    let (details, details_at_ms) = if wins((f.details_at_ms, &f.details), (h.details_at_ms, &h.details)) {
        (f.details.clone(), f.details_at_ms)
    } else {
        (h.details.clone(), h.details_at_ms)
    };
    let next = Goal {
        id: h.id.clone(),
        details,
        status,
        length,
        created_at_ms: h.created_at_ms.min(f.created_at_ms),
        updated_at_ms: h.updated_at_ms.max(f.updated_at_ms),
        fields_at_ms: h.fields_at_ms.max(f.fields_at_ms),
        status_at_ms,
        length_at_ms,
        details_at_ms,
    };

    let held_logs: BTreeMap<Day, GoalLog> = read_logs(tx, &h.id)?
        .into_iter()
        .map(|log| (log.day, log))
        .collect();
    let mut logs_changed = false;
    for log in &file.logs {
        if held_logs.get(&log.day).is_none_or(|held| later(log, held)) {
            put_log(tx, &h.id, log)?;
            logs_changed = true;
        }
    }
    if next != held {
        update_goal(tx, &next)?;
    }
    if next.details != held.details
        || next.status != held.status
        || next.length != held.length
        || logs_changed
    {
        merged.changed += 1;
    }
    Ok(())
}

fn insert_goal(tx: &Transaction<'_>, goal: &Goal) -> Result<(), CoreError> {
    write_whole(tx, goal)
}

fn update_goal(tx: &Transaction<'_>, goal: &Goal) -> Result<(), CoreError> {
    write_whole(tx, goal)
}

/// Writes every column of the goal, making its row when there is none.
fn write_whole(tx: &Transaction<'_>, goal: &Goal) -> Result<(), CoreError> {
    let d = &goal.details;
    let (status, completed, archived) = crate::goal::status_columns(goal.status);
    tx.execute(
        "INSERT INTO goals (id, kind, title, category, custom_category, accent_color, target_value, unit,
            frequency, notes, length_days, status, completed_at_ms, archived_at_ms, created_at_ms,
            updated_at_ms, fields_at_ms, status_at_ms, length_at_ms, details_at_ms)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16, ?17, ?18, ?19, ?20)
         ON CONFLICT(id) DO UPDATE SET kind = excluded.kind, title = excluded.title,
            category = excluded.category, custom_category = excluded.custom_category,
            accent_color = excluded.accent_color, target_value = excluded.target_value,
            unit = excluded.unit, frequency = excluded.frequency, notes = excluded.notes,
            length_days = excluded.length_days, status = excluded.status,
            completed_at_ms = excluded.completed_at_ms, archived_at_ms = excluded.archived_at_ms,
            created_at_ms = excluded.created_at_ms, updated_at_ms = excluded.updated_at_ms,
            fields_at_ms = excluded.fields_at_ms, status_at_ms = excluded.status_at_ms,
            length_at_ms = excluded.length_at_ms, details_at_ms = excluded.details_at_ms",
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
            crate::goal::length_column(goal.length),
            status,
            completed,
            archived,
            goal.created_at_ms,
            goal.updated_at_ms,
            goal.fields_at_ms,
            goal.status_at_ms,
            goal.length_at_ms,
            goal.details_at_ms
        ],
    )?;
    Ok(())
}

fn put_log(tx: &Transaction<'_>, id: &str, log: &GoalLog) -> Result<(), CoreError> {
    tx.execute(
        "INSERT INTO goal_progress (goal_id, date, value, note, created_at_ms) VALUES (?1, ?2, ?3, ?4, ?5)
         ON CONFLICT(goal_id, date) DO UPDATE SET value = excluded.value, note = excluded.note,
            created_at_ms = excluded.created_at_ms",
        params![id, log.day.key(), log.value, log.note, log.created_at_ms],
    )?;
    Ok(())
}

impl ImportedGoal {
    /// Every time the goal carries, for the change clock.
    pub(crate) fn newest_ms(&self) -> i64 {
        self.logs
            .iter()
            .map(|log| log.created_at_ms)
            .fold(self.goal.updated_at_ms, i64::max)
    }
}

impl Store {
    /// Every goal not deleted, as the React Native app's `GoalsRecord` version 2.
    pub(crate) fn goals_record(&self) -> Result<Value, CoreError> {
        let mut by_id = Map::new();
        for goal in self.goals()? {
            let logs = read_logs(&self.conn, &goal.id)?;
            let d = &goal.details;
            let (status, completed_at, archived_at) = crate::goal::status_columns(goal.status);
            let history: Vec<Value> = logs
                .iter()
                .map(|log| {
                    json!({
                        "id": format!("{}:{}", goal.id, log.day.key()),
                        "date": log.day.key(),
                        "value": log.value,
                        "note": log.note,
                        "createdAt": log.created_at_ms,
                    })
                })
                .collect();
            // The current value is worked out from the days, as the React Native app does on load.
            let current = logs
                .last()
                .map_or(0.0, |last| GoalProgress::of(&goal, &logs, last.day).current_value);
            let mut entry = json!({
                "id": goal.id,
                "type": d.kind.id(),
                "status": status,
                "title": d.title,
                "category": d.category.id(),
                "customCategory": d.custom_category,
                "accentColor": d.accent_color,
                "progress": {
                    "currentValue": current,
                    "targetValue": d.target_value,
                    "unit": d.unit,
                    "frequency": d.frequency.id(),
                },
                "reminder": null,
                "milestones": [],
                "history": history,
                "notes": d.notes,
                "createdAt": goal.created_at_ms,
                "updatedAt": goal.updated_at_ms,
                "fieldsAt": goal.fields_at_ms,
                "statusAt": goal.status_at_ms,
                "lengthAt": goal.length_at_ms,
                "detailsAt": goal.details_at_ms,
                "completedAt": completed_at,
                "archivedAt": archived_at,
            });
            // No length is a missing `durationDays`; never ending is `null`.
            if let Some(length) = goal.length {
                entry["durationDays"] = match length {
                    GoalLength::Days(days) => json!(days.get()),
                    GoalLength::NeverEnding => Value::Null,
                };
            }
            by_id.insert(goal.id.clone(), entry);
        }
        Ok(json!({ "version": 2, "goalsById": by_id }))
    }
}

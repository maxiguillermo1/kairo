//! What of Kairo travels, and how it is read in. Kairo's own rules for merging a day are in its core.
//!
//! So far this is a day: its grade, its note when the person syncs notes, and its removal. Habits,
//! reminders and goals do not travel yet, and nothing here pretends they do.

use std::path::Path;

use kairo_core::{CarriedDay, CarriedGrade, CarriedNote, Day, Mood, Store};
use serde_json::{Value, json};
use vault::{Item, Product};

pub const APP: &str = "kairo";

pub struct Days {
    pub store: Store,
    notes: bool,
}

fn write(day: &CarriedDay, notes: bool) -> Vec<u8> {
    let grade = day
        .grade
        .as_ref()
        .map(|g| json!([g.mood.as_str(), g.at_ms, g.created_at_ms]));
    let note = day
        .note
        .as_ref()
        .filter(|_| notes)
        .map(|n| json!([n.text, n.at_ms]));
    json!({ "day": day.day.key(), "removed": day.removed_at_ms, "grade": grade, "note": note })
        .to_string()
        .into_bytes()
}

fn read(content: &[u8]) -> Option<CarriedDay> {
    let said: Value = serde_json::from_slice(content).ok()?;
    let grade = match &said["grade"] {
        Value::Null => None,
        g => Some(CarriedGrade {
            mood: Mood::parse(g[0].as_str()?).ok()?,
            at_ms: g[1].as_i64()?,
            created_at_ms: g[2].as_i64()?,
        }),
    };
    let note = match &said["note"] {
        Value::Null => None,
        n => Some(CarriedNote {
            text: n[0].as_str()?.to_owned(),
            at_ms: n[1].as_i64()?,
        }),
    };
    Some(CarriedDay {
        day: Day::parse(said["day"].as_str()?).ok()?,
        removed_at_ms: said["removed"].as_i64()?,
        grade,
        note,
    })
}

pub fn items_of(store: &Store, notes: bool) -> Result<Vec<Item>, String> {
    let days = store.carried_days().map_err(|e| e.to_string())?;
    Ok(days
        .iter()
        .map(|day| Item {
            key: day.day.key(),
            content: write(day, notes),
        })
        .collect())
}

/// The terms of a person who chose to have notes travel (decision 20). Without them a day says nothing
/// about its note.
pub const NOTES: &str = "notes";

impl Product for Days {
    fn open(folder: &Path, terms: &str) -> Result<Days, String> {
        // As the app opens it: a damaged file is replaced by its safety copy. The mark in the store then
        // says it is an older one, and what it lost is read again.
        let (store, _) = Store::open_or_rescue(&folder.join("kairo.db")).map_err(|e| e.to_string())?;
        Ok(Days {
            store,
            notes: terms == NOTES,
        })
    }

    fn set_terms(&mut self, terms: &str) {
        self.notes = terms == NOTES;
    }

    fn items(&self) -> Result<Vec<Item>, String> {
        items_of(&self.store, self.notes)
    }

    fn whole_items(&self) -> Result<Vec<Item>, String> {
        items_of(&self.store, true)
    }

    fn lesser(content: &[u8]) -> Option<Vec<u8>> {
        let day = read(content)?;
        day.note.is_some().then(|| write(&day, false))
    }

    fn as_agreed(&self, content: Vec<u8>) -> Vec<u8> {
        if self.notes {
            content
        } else {
            Self::lesser(&content).unwrap_or(content)
        }
    }

    fn apply(&mut self, contents: &[Vec<u8>], clears: &[String]) -> Result<bool, String> {
        let days: Option<Vec<CarriedDay>> = contents.iter().map(|c| read(c)).collect();
        self.store
            .merge_carried(&days.ok_or("a change that is not a day")?, clears)
            .map_err(|e| e.to_string())
    }

    fn key_of(content: &[u8]) -> Option<String> {
        read(content).map(|day| day.day.key())
    }

    fn clears(&self) -> Result<Vec<String>, String> {
        self.store.clears().map_err(|e| e.to_string())
    }

    fn mark(&self) -> Result<Option<String>, String> {
        self.store.sync_mark().map_err(|e| e.to_string())
    }

    fn set_mark(&mut self, mark: &str) -> Result<(), String> {
        self.store.set_sync_mark(mark).map_err(|e| e.to_string())
    }
}

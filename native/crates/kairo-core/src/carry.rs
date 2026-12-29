//! A day as it travels between one person's phones: its grade, its note and when it was last removed,
//! each with its own time.
//!
//! The export leaves removed days out, so a day removed on one phone would come back from another.
//! Here the removal travels too. Merging is part by part, the later time wins and a tie goes to the
//! larger value, and it can be done twice, late or in any order: a phone holding more than what it was
//! sent has something to send back, and that is what brings every phone to the same day.

use rusqlite::{Connection, OptionalExtension, Transaction, params};

use crate::clock::LATEST_SEEN_MS;
use crate::store::{normalize_note, observe, read_entry};
use crate::{CoreError, Day, Mood, Store};

const CLEARS_KEY: &str = "clears";
const SYNC_MARK_KEY: &str = "sync_mark";

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CarriedGrade {
    pub mood: Mood,
    pub at_ms: i64,
    pub created_at_ms: i64,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CarriedNote {
    pub text: String,
    pub at_ms: i64,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CarriedDay {
    pub day: Day,
    /// 0 when it never was.
    pub removed_at_ms: i64,
    pub grade: Option<CarriedGrade>,
    /// None when the sender does not say: a phone that keeps its notes to itself, or no note yet.
    pub note: Option<CarriedNote>,
}

impl CarriedDay {
    fn newest_ms(&self) -> i64 {
        let grade = self.grade.as_ref().map_or(0, |g| g.at_ms.max(g.created_at_ms));
        let note = self.note.as_ref().map_or(0, |n| n.at_ms);
        self.removed_at_ms.max(grade).max(note)
    }

    fn times_can_be_real(&self) -> bool {
        let grade = self.grade.as_ref().map_or([0, 0], |g| [g.at_ms, g.created_at_ms]);
        let note = self.note.as_ref().map_or(0, |n| n.at_ms);
        [self.removed_at_ms, grade[0], grade[1], note]
            .iter()
            .all(|at| (0..=LATEST_SEEN_MS).contains(at))
    }
}

impl Store {
    /// Every day this store knows something about, removed ones among them, in calendar order.
    pub fn carried_days(&self) -> Result<Vec<CarriedDay>, CoreError> {
        let mut statement = self.conn.prepare(
            "SELECT date, coalesce((SELECT removed_at_ms FROM removed_days r WHERE r.date = d.date), 0)
             FROM (SELECT date FROM mood_entries UNION SELECT date FROM removed_days) d ORDER BY date",
        )?;
        let rows = statement.query_map([], |row| Ok((row.get::<_, String>(0)?, row.get::<_, i64>(1)?)))?;
        let mut days = Vec::new();
        for row in rows {
            let (date, removed_at_ms) = row?;
            let day = Day::parse(&date).map_err(|_| CoreError::Corrupt(date))?;
            let entry = read_entry(&self.conn, day)?;
            days.push(CarriedDay {
                day,
                removed_at_ms,
                grade: entry.as_ref().map(|e| CarriedGrade {
                    mood: e.mood,
                    at_ms: e.mood_at_ms,
                    created_at_ms: e.created_at_ms,
                }),
                note: entry.filter(|e| e.note_at_ms > 0).map(|e| CarriedNote {
                    text: e.note,
                    at_ms: e.note_at_ms,
                }),
            });
        }
        Ok(days)
    }

    /// Merges days from another phone, all of them or none. A day with a time no phone could have
    /// given it is refused with the rest: this phone's clock must not follow it.
    ///
    /// `clears` is what `clears()` said when these days were asked for. False, and nothing changed,
    /// when there has been another since: days on their way at that moment do not come in after it.
    pub fn merge_carried(&mut self, days: &[CarriedDay], clears: &[String]) -> Result<bool, CoreError> {
        if let Some(bad) = days.iter().find(|day| !day.times_can_be_real()) {
            return Err(CoreError::Corrupt(bad.day.key()));
        }
        let tx = self.conn.transaction()?;
        if read_clears(&tx)? != clears {
            return Ok(false);
        }
        for day in days {
            merge(&tx, day)?;
        }
        observe(&tx, days.iter().map(CarriedDay::newest_ms).max().unwrap_or(0))?;
        tx.commit()?;
        Ok(true)
    }

    /// One name for each time everything here was cleared, oldest first. It is written in the clear's
    /// own transaction, so whoever has to tell another phone or a server of a clear asks the store, and
    /// there is no note beside the store that can outlive its clear. The names are random: a store put
    /// back from an older copy and cleared again does not use one twice.
    pub fn clears(&self) -> Result<Vec<String>, CoreError> {
        read_clears(&self.conn)
    }

    /// A word an exchange with other phones leaves in the store, so that it can tell this file from an
    /// older copy of it put in its place.
    pub fn sync_mark(&self) -> Result<Option<String>, CoreError> {
        read_meta(&self.conn, SYNC_MARK_KEY)
    }

    pub fn set_sync_mark(&mut self, mark: &str) -> Result<(), CoreError> {
        self.conn.execute(
            "INSERT INTO kairo_meta (key, value) VALUES (?1, ?2) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
            params![SYNC_MARK_KEY, mark],
        )?;
        Ok(())
    }
}

fn read_meta(conn: &Connection, key: &str) -> Result<Option<String>, CoreError> {
    Ok(conn
        .query_row(
            "SELECT value FROM kairo_meta WHERE key = ?1",
            params![key],
            |row| row.get(0),
        )
        .optional()?)
}

fn read_clears(conn: &Connection) -> Result<Vec<String>, CoreError> {
    let held = read_meta(conn, CLEARS_KEY)?.unwrap_or_default();
    Ok(held.lines().map(str::to_owned).collect())
}

pub(crate) fn name_a_clear(tx: &Transaction<'_>) -> Result<(), CoreError> {
    tx.execute(
        "INSERT INTO kairo_meta (key, value) VALUES (?1, lower(hex(randomblob(16))))
         ON CONFLICT(key) DO UPDATE SET value = value || char(10) || excluded.value",
        params![CLEARS_KEY],
    )?;
    Ok(())
}

fn merge(tx: &Transaction<'_>, sent: &CarriedDay) -> Result<(), CoreError> {
    let date = sent.day.key();
    let held_removal: i64 = tx
        .query_row(
            "SELECT removed_at_ms FROM removed_days WHERE date = ?1",
            params![date],
            |row| row.get(0),
        )
        .optional()?
        .unwrap_or(0);
    let removed_at_ms = held_removal.max(sent.removed_at_ms);
    if removed_at_ms > held_removal {
        tx.execute(
            "INSERT INTO removed_days (date, removed_at_ms) VALUES (?1, ?2)
             ON CONFLICT(date) DO UPDATE SET removed_at_ms = excluded.removed_at_ms",
            params![date, removed_at_ms],
        )?;
    }

    let held = read_entry(tx, sent.day)?;
    let held_grade = held.as_ref().map(|e| (e.mood_at_ms, e.mood, e.created_at_ms));
    let sent_grade = sent.grade.as_ref().map(|g| (g.at_ms, g.mood, g.created_at_ms));
    let grade = match (held_grade, sent_grade) {
        (Some(a), Some(b)) => {
            let (at, mood, _) = if (b.0, b.1.as_str()) > (a.0, a.1.as_str()) {
                b
            } else {
                a
            };
            Some((at, mood, a.2.min(b.2)))
        }
        (one, other) => one.or(other),
    };
    let held_note = held
        .as_ref()
        .map_or((0, String::new()), |e| (e.note_at_ms, e.note.clone()));
    let sent_note = sent
        .note
        .as_ref()
        .map_or((0, String::new()), |n| (n.at_ms, normalize_note(&n.text)));
    let mut note = held_note.max(sent_note);

    let Some((mood_at_ms, mood, created_at_ms)) = grade else {
        return Ok(());
    };
    // Removed after everything known about it.
    if mood_at_ms.max(note.0) < removed_at_ms {
        tx.execute("DELETE FROM mood_entries WHERE date = ?1", params![date])?;
        return Ok(());
    }
    if note.0 < removed_at_ms {
        note = (0, String::new());
    }
    tx.execute(
        "INSERT INTO mood_entries (date, mood, note, created_at_ms, updated_at_ms, mood_at_ms, note_at_ms)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)
         ON CONFLICT(date) DO UPDATE SET mood = excluded.mood, note = excluded.note, created_at_ms = excluded.created_at_ms,
            updated_at_ms = excluded.updated_at_ms, mood_at_ms = excluded.mood_at_ms, note_at_ms = excluded.note_at_ms",
        params![date, mood.as_str(), note.1, created_at_ms, mood_at_ms.max(note.0), mood_at_ms, note.0],
    )?;
    Ok(())
}

#[cfg(test)]
mod tests;

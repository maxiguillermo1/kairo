use std::path::Path;

use rusqlite::{Connection, OptionalExtension, Transaction, params};

use crate::{ChangeClock, CoreError, Day, Mood};

/// The schema this build writes. `PRAGMA user_version` holds the file's.
const SCHEMA_VERSION: i64 = 1;
const CLOCK_KEY: &str = "change_clock_ms";

/// A note is short on purpose. Counted in characters, as the person sees them.
pub const NOTE_MAX_CHARS: usize = 200;

/// One day as the person left it. The grade and the note each keep the time they last changed, so
/// two phones that change different parts of a day can both keep their change (the React Native
/// app's audit rows 53 and 71).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Entry {
    pub day: Day,
    pub mood: Mood,
    pub note: String,
    pub created_at_ms: i64,
    pub updated_at_ms: i64,
    pub mood_at_ms: i64,
    pub note_at_ms: i64,
}

/// A note as it is stored: runs of whitespace become one space, the ends are trimmed, and it stops
/// at `NOTE_MAX_CHARS` characters.
pub fn normalize_note(note: &str) -> String {
    let collapsed = note.split_whitespace().collect::<Vec<_>>().join(" ");
    let cut: String = collapsed.chars().take(NOTE_MAX_CHARS).collect();
    cut.trim_end().to_owned()
}

/// The file that holds every day. One connection, used from one thread at a time.
pub struct Store {
    conn: Connection,
}

impl Store {
    pub fn open(path: &Path) -> Result<Store, CoreError> {
        let conn = Connection::open(path)?;
        // Write-ahead log: a kill mid-write leaves the last committed change, and reads don't wait on a write.
        conn.pragma_update(None, "journal_mode", "WAL")?;
        Store::prepare(conn)
    }

    pub fn open_in_memory() -> Result<Store, CoreError> {
        Store::prepare(Connection::open_in_memory()?)
    }

    fn prepare(mut conn: Connection) -> Result<Store, CoreError> {
        let found: i64 = conn.query_row("PRAGMA user_version", [], |row| row.get(0))?;
        if found > SCHEMA_VERSION {
            return Err(CoreError::NewerSchema {
                found,
                known: SCHEMA_VERSION,
            });
        }
        if found < 1 {
            let tx = conn.transaction()?;
            // The columns are the React Native app's `mood_entries`, so its file can be read in later.
            tx.execute_batch(
                "CREATE TABLE mood_entries (
                    date TEXT PRIMARY KEY NOT NULL CHECK (length(date) = 10),
                    mood TEXT NOT NULL CHECK (mood IN ('A+', 'A', 'B', 'C', 'D', 'F')),
                    note TEXT NOT NULL DEFAULT '',
                    created_at_ms INTEGER NOT NULL,
                    updated_at_ms INTEGER NOT NULL,
                    mood_at_ms INTEGER NOT NULL,
                    note_at_ms INTEGER NOT NULL
                 ) WITHOUT ROWID;
                 CREATE TABLE kairo_meta (key TEXT PRIMARY KEY NOT NULL, value TEXT NOT NULL) WITHOUT ROWID;
                 PRAGMA user_version = 1;",
            )?;
            tx.commit()?;
        }
        Ok(Store { conn })
    }

    /// The day's entry, or none when the day has no mood.
    pub fn entry(&self, day: Day) -> Result<Option<Entry>, CoreError> {
        read_entry(&self.conn, day)
    }

    /// Sets the day's grade, making the day if it had none. The same grade again changes nothing.
    pub fn set_mood(&mut self, day: Day, mood: Mood, wall_ms: i64) -> Result<Entry, CoreError> {
        let tx = self.conn.transaction()?;
        let entry = match read_entry(&tx, day)? {
            Some(held) if held.mood == mood => held,
            Some(held) => {
                let at = stamp(&tx, wall_ms)?;
                tx.execute(
                    "UPDATE mood_entries SET mood = ?1, mood_at_ms = ?2, updated_at_ms = ?2 WHERE date = ?3",
                    params![mood.as_str(), at, day.key()],
                )?;
                Entry {
                    mood,
                    mood_at_ms: at,
                    updated_at_ms: at,
                    ..held
                }
            }
            None => {
                let at = stamp(&tx, wall_ms)?;
                tx.execute(
                    "INSERT INTO mood_entries (date, mood, note, created_at_ms, updated_at_ms, mood_at_ms, note_at_ms)
                     VALUES (?1, ?2, '', ?3, ?3, ?3, ?3)",
                    params![day.key(), mood.as_str(), at],
                )?;
                Entry {
                    day,
                    mood,
                    note: String::new(),
                    created_at_ms: at,
                    updated_at_ms: at,
                    mood_at_ms: at,
                    note_at_ms: at,
                }
            }
        };
        tx.commit()?;
        Ok(entry)
    }

    /// Sets the day's note. The day needs a mood first. The same note again changes nothing.
    pub fn set_note(&mut self, day: Day, note: &str, wall_ms: i64) -> Result<Entry, CoreError> {
        let note = normalize_note(note);
        let tx = self.conn.transaction()?;
        let held = read_entry(&tx, day)?.ok_or_else(|| CoreError::NeedsMood(day.key()))?;
        let entry = if held.note == note {
            held
        } else {
            let at = stamp(&tx, wall_ms)?;
            tx.execute(
                "UPDATE mood_entries SET note = ?1, note_at_ms = ?2, updated_at_ms = ?2 WHERE date = ?3",
                params![note, at, day.key()],
            )?;
            Entry {
                note,
                note_at_ms: at,
                updated_at_ms: at,
                ..held
            }
        };
        tx.commit()?;
        Ok(entry)
    }

    /// Removes the day. True when there was one.
    pub fn delete_day(&mut self, day: Day) -> Result<bool, CoreError> {
        Ok(self
            .conn
            .execute("DELETE FROM mood_entries WHERE date = ?1", params![day.key()])?
            > 0)
    }

    /// Every day of `year` that has a mood, in calendar order: the year map's colors.
    pub fn year(&self, year: i32) -> Result<Vec<(Day, Mood)>, CoreError> {
        let (Some(first), Some(last)) = (Day::from_ymd(year, 1, 1), Day::from_ymd(year, 12, 31)) else {
            return Ok(Vec::new());
        };
        let mut statement = self.conn.prepare_cached(
            "SELECT date, mood FROM mood_entries WHERE date BETWEEN ?1 AND ?2 ORDER BY date",
        )?;
        let rows = statement.query_map(params![first.key(), last.key()], |row| {
            Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))
        })?;
        let mut days = Vec::new();
        for row in rows {
            let (date, mood) = row?;
            days.push((
                Day::parse(&date).map_err(|_| CoreError::Corrupt(date.clone()))?,
                parse_mood(&date, &mood)?,
            ));
        }
        Ok(days)
    }

    /// Entries newest day first, at most `limit`, starting before `before` when given.
    pub fn journal(&self, before: Option<Day>, limit: u32) -> Result<Vec<Entry>, CoreError> {
        // Past every real key, so "before nothing" means from the newest day.
        let upper = before.map_or_else(|| "9999-12-32".to_owned(), Day::key);
        let mut statement = self.conn.prepare_cached(&format!(
            "SELECT {COLUMNS} FROM mood_entries WHERE date < ?1 ORDER BY date DESC LIMIT ?2"
        ))?;
        let rows = statement.query_map(params![upper, limit], raw_entry)?;
        rows.map(|row| entry_from(row?)).collect()
    }

    pub fn count(&self) -> Result<u64, CoreError> {
        let count: i64 = self
            .conn
            .query_row("SELECT count(*) FROM mood_entries", [], |row| row.get(0))?;
        Ok(u64::try_from(count).unwrap_or(0))
    }

    /// The change clock as the file holds it.
    pub fn change_clock(&self) -> Result<ChangeClock, CoreError> {
        load_clock(&self.conn)
    }
}

const COLUMNS: &str = "date, mood, note, created_at_ms, updated_at_ms, mood_at_ms, note_at_ms";
type RawEntry = (String, String, String, i64, i64, i64, i64);

fn raw_entry(row: &rusqlite::Row<'_>) -> rusqlite::Result<RawEntry> {
    Ok((
        row.get(0)?,
        row.get(1)?,
        row.get(2)?,
        row.get(3)?,
        row.get(4)?,
        row.get(5)?,
        row.get(6)?,
    ))
}

fn parse_mood(date: &str, mood: &str) -> Result<Mood, CoreError> {
    Mood::parse(mood).map_err(|_| CoreError::Corrupt(date.to_owned()))
}

fn entry_from(raw: RawEntry) -> Result<Entry, CoreError> {
    let (date, mood, note, created_at_ms, updated_at_ms, mood_at_ms, note_at_ms) = raw;
    Ok(Entry {
        day: Day::parse(&date).map_err(|_| CoreError::Corrupt(date.clone()))?,
        mood: parse_mood(&date, &mood)?,
        note,
        created_at_ms,
        updated_at_ms,
        mood_at_ms,
        note_at_ms,
    })
}

fn read_entry(conn: &Connection, day: Day) -> Result<Option<Entry>, CoreError> {
    let raw = conn
        .query_row(
            &format!("SELECT {COLUMNS} FROM mood_entries WHERE date = ?1"),
            params![day.key()],
            raw_entry,
        )
        .optional()?;
    raw.map(entry_from).transpose()
}

fn load_clock(conn: &Connection) -> Result<ChangeClock, CoreError> {
    let stored: Option<String> = conn
        .query_row(
            "SELECT value FROM kairo_meta WHERE key = ?1",
            params![CLOCK_KEY],
            |row| row.get(0),
        )
        .optional()?;
    let last = match stored {
        Some(text) => text
            .parse()
            .map_err(|_| CoreError::Corrupt(CLOCK_KEY.to_owned()))?,
        None => 0,
    };
    Ok(ChangeClock::starting_after(last))
}

/// The time for a change in this transaction. The clock is saved with the change, so a change that
/// commits has always moved it.
fn stamp(tx: &Transaction<'_>, wall_ms: i64) -> Result<i64, CoreError> {
    let mut clock = load_clock(tx)?;
    let at = clock.next(wall_ms);
    tx.execute(
        "INSERT INTO kairo_meta (key, value) VALUES (?1, ?2) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
        params![CLOCK_KEY, at.to_string()],
    )?;
    Ok(at)
}

#[cfg(test)]
mod tests {
    use super::*;
    use proptest::prelude::*;
    use std::collections::BTreeMap;

    fn day(key: &str) -> Day {
        Day::parse(key).unwrap()
    }

    #[test]
    fn a_grade_makes_the_day_and_a_note_joins_it() {
        let mut store = Store::open_in_memory().unwrap();
        let d = day("2026-03-01");
        assert_eq!(store.entry(d).unwrap(), None);
        let made = store.set_mood(d, Mood::B, 1_000).unwrap();
        assert_eq!(
            (
                made.mood,
                made.note.as_str(),
                made.created_at_ms,
                made.mood_at_ms,
                made.note_at_ms
            ),
            (Mood::B, "", 1_000, 1_000, 1_000)
        );
        let noted = store.set_note(d, "  Long   walk\nby the river ", 2_000).unwrap();
        assert_eq!(noted.note, "Long walk by the river");
        assert_eq!(
            (
                noted.mood_at_ms,
                noted.note_at_ms,
                noted.updated_at_ms,
                noted.created_at_ms
            ),
            (1_000, 2_000, 2_000, 1_000)
        );
        assert_eq!(store.entry(d).unwrap(), Some(noted));
    }

    #[test]
    fn a_change_moves_only_its_own_part_time() {
        let mut store = Store::open_in_memory().unwrap();
        let d = day("2026-03-01");
        store.set_mood(d, Mood::B, 1_000).unwrap();
        store.set_note(d, "first", 2_000).unwrap();
        let regraded = store.set_mood(d, Mood::A, 3_000).unwrap();
        assert_eq!(
            (regraded.mood_at_ms, regraded.note_at_ms, regraded.updated_at_ms),
            (3_000, 2_000, 3_000)
        );
        assert_eq!(regraded.note, "first");
    }

    #[test]
    fn saving_what_the_day_already_holds_writes_nothing() {
        let mut store = Store::open_in_memory().unwrap();
        let d = day("2026-03-01");
        store.set_mood(d, Mood::B, 1_000).unwrap();
        let noted = store.set_note(d, "same", 2_000).unwrap();
        assert_eq!(store.set_mood(d, Mood::B, 9_000).unwrap(), noted);
        assert_eq!(store.set_note(d, " same ", 9_500).unwrap(), noted);
        assert_eq!(store.change_clock().unwrap().last_ms(), 2_000);
    }

    #[test]
    fn a_note_needs_a_mood_first() {
        let mut store = Store::open_in_memory().unwrap();
        let err = store
            .set_note(day("2026-03-01"), "no grade yet", 1_000)
            .unwrap_err();
        assert!(
            matches!(err, CoreError::NeedsMood(ref key) if key == "2026-03-01"),
            "{err}"
        );
        assert_eq!(store.count().unwrap(), 0);
    }

    #[test]
    fn a_note_stops_at_the_limit_counted_in_characters() {
        let long = "é".repeat(NOTE_MAX_CHARS + 50);
        assert_eq!(normalize_note(&long).chars().count(), NOTE_MAX_CHARS);
        assert_eq!(
            normalize_note(&format!("{} tail", "a".repeat(NOTE_MAX_CHARS - 1)))
                .chars()
                .count(),
            NOTE_MAX_CHARS - 1
        );
        assert_eq!(normalize_note(" \n\t "), "");
    }

    #[test]
    fn changes_keep_their_order_when_the_clock_goes_back() {
        let mut store = Store::open_in_memory().unwrap();
        let d = day("2026-03-01");
        let first = store.set_mood(d, Mood::B, 50_000).unwrap();
        let second = store.set_note(d, "clock set back an hour", 10).unwrap();
        let third = store.set_mood(d, Mood::C, 10).unwrap();
        assert!(first.updated_at_ms < second.note_at_ms && second.note_at_ms < third.mood_at_ms);
    }

    #[test]
    fn deleting_a_day_removes_it_and_only_it() {
        let mut store = Store::open_in_memory().unwrap();
        store.set_mood(day("2026-03-01"), Mood::B, 1_000).unwrap();
        store.set_mood(day("2026-03-02"), Mood::C, 2_000).unwrap();
        assert!(store.delete_day(day("2026-03-01")).unwrap());
        assert!(!store.delete_day(day("2026-03-01")).unwrap());
        assert_eq!(store.entry(day("2026-03-01")).unwrap(), None);
        assert_eq!(store.count().unwrap(), 1);
        // A day made again is a new day, stamped after everything before it.
        let again = store.set_mood(day("2026-03-01"), Mood::A, 5).unwrap();
        assert_eq!((again.created_at_ms, again.note.as_str()), (2_001, ""));
    }

    #[test]
    fn the_year_map_gets_that_years_days_in_order() {
        let mut store = Store::open_in_memory().unwrap();
        for (key, mood) in [
            ("2025-12-31", Mood::F),
            ("2026-12-31", Mood::A),
            ("2026-01-01", Mood::B),
            ("2027-01-01", Mood::D),
            ("2026-06-15", Mood::APlus),
        ] {
            store.set_mood(day(key), mood, 1_000).unwrap();
        }
        let year: Vec<(String, Mood)> = store
            .year(2026)
            .unwrap()
            .into_iter()
            .map(|(d, m)| (d.key(), m))
            .collect();
        assert_eq!(
            year,
            [
                ("2026-01-01".to_owned(), Mood::B),
                ("2026-06-15".to_owned(), Mood::APlus),
                ("2026-12-31".to_owned(), Mood::A)
            ]
        );
        assert!(store.year(1999).unwrap().is_empty());
        assert!(store.year(0).unwrap().is_empty());
    }

    #[test]
    fn the_journal_pages_from_the_newest_day_back() {
        let mut store = Store::open_in_memory().unwrap();
        for d in 1..=5 {
            store
                .set_mood(Day::from_ymd(2026, 3, d).unwrap(), Mood::B, i64::from(d))
                .unwrap();
        }
        let keys = |entries: Vec<Entry>| entries.into_iter().map(|e| e.day.key()).collect::<Vec<_>>();
        let first = store.journal(None, 2).unwrap();
        assert_eq!(keys(first.clone()), ["2026-03-05", "2026-03-04"]);
        let next = store.journal(Some(first[1].day), 2).unwrap();
        assert_eq!(keys(next), ["2026-03-03", "2026-03-02"]);
        assert_eq!(
            keys(store.journal(Some(day("2026-03-02")), 10).unwrap()),
            ["2026-03-01"]
        );
        assert!(store.journal(Some(day("2026-03-01")), 10).unwrap().is_empty());
    }

    #[test]
    fn the_file_keeps_everything_when_opened_again() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("kairo.db");
        let d = day("2026-03-01");
        let saved = {
            let mut store = Store::open(&path).unwrap();
            store.set_mood(d, Mood::B, 7_000).unwrap();
            store.set_note(d, "kept", 8_000).unwrap()
        };
        let mut store = Store::open(&path).unwrap();
        assert_eq!(store.entry(d).unwrap(), Some(saved));
        // The clock came back with it: a change on a clock set back still orders after the last one.
        assert_eq!(store.set_mood(d, Mood::A, 5).unwrap().mood_at_ms, 8_001);
    }

    #[test]
    fn a_file_from_a_newer_kairo_is_refused_and_left_alone() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("kairo.db");
        Store::open(&path)
            .unwrap()
            .set_mood(day("2026-03-01"), Mood::B, 1)
            .unwrap();
        Connection::open(&path)
            .unwrap()
            .pragma_update(None, "user_version", SCHEMA_VERSION + 1)
            .unwrap();
        let err = Store::open(&path).err().unwrap();
        assert!(
            matches!(err, CoreError::NewerSchema { found, known } if found == SCHEMA_VERSION + 1 && known == SCHEMA_VERSION),
            "{err}"
        );
        let conn = Connection::open(&path).unwrap();
        let rows: i64 = conn
            .query_row("SELECT count(*) FROM mood_entries", [], |row| row.get(0))
            .unwrap();
        assert_eq!(rows, 1);
    }

    #[test]
    fn a_stored_row_this_build_cannot_read_is_an_error_not_a_guess() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("kairo.db");
        drop(Store::open(&path).unwrap());
        Connection::open(&path)
            .unwrap()
            .execute(
                "INSERT INTO mood_entries VALUES ('2026-02-30', 'B', '', 1, 1, 1, 1)",
                [],
            )
            .unwrap();
        let store = Store::open(&path).unwrap();
        assert!(matches!(store.year(2026).unwrap_err(), CoreError::Corrupt(ref key) if key == "2026-02-30"));
        assert!(matches!(
            store.journal(None, 10).unwrap_err(),
            CoreError::Corrupt(_)
        ));
    }

    #[derive(Debug, Clone)]
    enum Op {
        Mood(u32, Mood),
        Note(u32, String),
        Delete(u32),
        Reopen,
    }

    fn op() -> impl Strategy<Value = Op> {
        let mood = prop::sample::select(Mood::ALL.to_vec());
        prop_oneof![
            4 => (1u32..=3, mood).prop_map(|(d, m)| Op::Mood(d, m)),
            3 => (1u32..=3, "[a-c ]{0,6}").prop_map(|(d, n)| Op::Note(d, n)),
            1 => (1u32..=3).prop_map(Op::Delete),
            1 => Just(Op::Reopen),
        ]
    }

    proptest! {
        #![proptest_config(ProptestConfig::with_cases(128))]

        /// Whatever a person does to a few days, with the phone's clock reading anything and the app
        /// closed and opened at any point: every day holds its last grade and note, a change stamps
        /// only its own part, and each stamp is later than every stamp before it.
        #[test]
        fn days_hold_what_they_were_last_given(ops in prop::collection::vec((op(), 0i64..5_000), 0..40)) {
            let dir = tempfile::tempdir().unwrap();
            let path = dir.path().join("kairo.db");
            let mut store = Store::open(&path).unwrap();
            let mut model: BTreeMap<u32, (Mood, String)> = BTreeMap::new();
            let mut newest = 0i64;
            for (op, wall_ms) in ops {
                match op {
                    Op::Mood(d, mood) => {
                        let before = store.entry(Day::from_ymd(2026, 3, d).unwrap()).unwrap();
                        let after = store.set_mood(Day::from_ymd(2026, 3, d).unwrap(), mood, wall_ms).unwrap();
                        let changed = before.as_ref().is_none_or(|b| b.mood != mood);
                        if changed {
                            prop_assert!(after.mood_at_ms > newest, "a grade stamped {} after {}", after.mood_at_ms, newest);
                            newest = after.mood_at_ms;
                        } else {
                            prop_assert_eq!(Some(&after), before.as_ref());
                        }
                        if let Some(b) = before {
                            prop_assert_eq!(after.note_at_ms, b.note_at_ms);
                        }
                        model.entry(d).or_insert((mood, String::new())).0 = mood;
                    }
                    Op::Note(d, note) => {
                        let day = Day::from_ymd(2026, 3, d).unwrap();
                        let before = store.entry(day).unwrap();
                        match (store.set_note(day, &note, wall_ms), model.get_mut(&d)) {
                            (Ok(after), Some(held)) => {
                                let b = before.unwrap();
                                prop_assert_eq!(after.mood_at_ms, b.mood_at_ms);
                                if b.note != normalize_note(&note) {
                                    prop_assert!(after.note_at_ms > newest);
                                    newest = after.note_at_ms;
                                }
                                held.1 = normalize_note(&note);
                            }
                            (Err(CoreError::NeedsMood(_)), None) => {}
                            (result, held) => prop_assert!(false, "note on day {d}: {result:?} with model {held:?}"),
                        }
                    }
                    Op::Delete(d) => {
                        let removed = store.delete_day(Day::from_ymd(2026, 3, d).unwrap()).unwrap();
                        prop_assert_eq!(removed, model.remove(&d).is_some());
                    }
                    Op::Reopen => {
                        drop(store);
                        store = Store::open(&path).unwrap();
                    }
                }
                let held: BTreeMap<u32, (Mood, String)> = store
                    .journal(None, 10)
                    .unwrap()
                    .into_iter()
                    .map(|e| (e.day.day_of_month(), (e.mood, e.note)))
                    .collect();
                prop_assert_eq!(&held, &model);
                let map: Vec<(u32, Mood)> = store.year(2026).unwrap().into_iter().map(|(d, m)| (d.day_of_month(), m)).collect();
                prop_assert_eq!(map, model.iter().map(|(d, (m, _))| (*d, *m)).collect::<Vec<_>>());
                prop_assert_eq!(store.change_clock().unwrap().last_ms(), newest);
            }
        }
    }
}

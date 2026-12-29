use std::collections::BTreeSet;
use std::path::{Path, PathBuf};

use rusqlite::{Connection, OptionalExtension, Transaction, params};

use crate::{ChangeClock, CoreError, Day, Habit, HabitDay, Mood};

/// The schema this build writes. `PRAGMA user_version` holds the file's.
const SCHEMA_VERSION: i64 = 7;
const CLOCK_KEY: &str = "change_clock_ms";
const PHOTOS_OWED_KEY: &str = "photos_owed";

/// A reminder is one line. The React Native app's limit, so its reminders come in whole.
pub const REMINDER_TITLE_MAX_CHARS: usize = 200;

/// One thing to remember on a day. Its done state keeps its own time, apart from its words, so two
/// phones that change different parts can both keep their change (the React Native app's audit row 74).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Reminder {
    /// Unique across phones: this phone's own id, then the time the reminder was made.
    pub id: String,
    pub day: Day,
    pub title: String,
    pub done: bool,
    /// The time of day to be reminded, in minutes after midnight, or none. A cue inside the app:
    /// Kairo sends no notification.
    pub remind_minutes: Option<u16>,
    /// Its place in the day's list, lowest first. The person's own order, when they have set one.
    pub sort_index: i64,
    pub created_at_ms: i64,
    pub title_at_ms: i64,
    pub done_at_ms: i64,
    pub remind_at_ms: i64,
    pub order_at_ms: i64,
}

/// A day has this many minutes. A reminder's time of day is below it.
pub const MINUTES_IN_A_DAY: u16 = 24 * 60;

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

/// A note as it is stored: tidied as the React Native app's `normalizeNote` does (`as_note`), and
/// at most `NOTE_MAX_CHARS` characters.
pub fn normalize_note(note: &str) -> String {
    as_note(note, NOTE_MAX_CHARS)
}

/// What JavaScript's `\s` matches, so text is split where the React Native app splits it. Rust's
/// `char::is_whitespace` differs at U+FEFF (JavaScript's counts it, Rust's does not) and U+0085
/// (the other way round).
fn js_space(c: char) -> bool {
    matches!(
        c,
        '\t' | '\n' | '\u{b}' | '\u{c}' | '\r' | ' ' | '\u{a0}' | '\u{1680}' | '\u{2000}'
            ..='\u{200a}' | '\u{2028}' | '\u{2029}' | '\u{202f}' | '\u{205f}' | '\u{3000}' | '\u{feff}'
    )
}

/// Text tidied as the React Native app's `normalizeNote` and a field's own cut tidy it, which mood
/// notes and every goal text go through there: runs of `\s` become one space, the ends are
/// trimmed, then it stops at `limit` characters. Two differences are by design. The cut never goes
/// through a character a person sees as one, where JavaScript cuts UTF-16 units. And a space just
/// before the cut is trimmed, where that app keeps it: that app trims it again the next time it
/// tidies the same note, so keeping it would make tidying twice differ from tidying once
/// (`tests/held_claims.rs`). `tests/goal_engine_corpus.rs` holds this to that app's own answers.
pub(crate) fn as_note(text: &str, limit: usize) -> String {
    let mut collapsed = String::with_capacity(text.len());
    for word in text.split(js_space).filter(|word| !word.is_empty()) {
        if !collapsed.is_empty() {
            collapsed.push(' ');
        }
        collapsed.push_str(word);
    }
    whole_characters(&collapsed, limit)
        .trim_end_matches(' ')
        .to_owned()
}

/// Text as it is stored: runs of whitespace become one space, the ends are trimmed, and it stops at
/// `limit` characters without cutting through one.
pub(crate) fn one_line(text: &str, limit: usize) -> String {
    let collapsed = text.split_whitespace().collect::<Vec<_>>().join(" ");
    whole_characters(&collapsed, limit).trim_end().to_owned()
}

/// The note's field after a change from `before` to `now`: one paragraph, at most `NOTE_MAX_CHARS`,
/// and whether the change was Return, which ends the note. A pasted line break is a space, so the
/// words either side of it stay two words.
pub fn typed_note(before: &str, now: &str) -> (String, bool) {
    let line_end = |c: char| {
        matches!(
            c,
            '\n' | '\r' | '\u{b}' | '\u{c}' | '\u{85}' | '\u{2028}' | '\u{2029}'
        )
    };
    let returned = now.contains(line_end) && now.chars().filter(|c| !line_end(*c)).eq(before.chars());
    if returned {
        return (before.to_owned(), true);
    }
    // One break, at the very end, is Return as well: the last letters typed, or a word the keyboard put
    // right, can arrive in the same change.
    if let Some(typed) = now.strip_suffix(line_end)
        && !typed.contains(line_end)
    {
        return (whole_characters(typed, NOTE_MAX_CHARS).to_owned(), true);
    }
    let one = if now.contains(line_end) {
        now.split(line_end)
            .filter(|line| !line.is_empty())
            .collect::<Vec<_>>()
            .join(" ")
    } else {
        now.to_owned()
    };
    (whole_characters(&one, NOTE_MAX_CHARS).to_owned(), false)
}

/// The start of `text` that fits in `limit` Unicode scalars without cutting through a character
/// as the person sees one: a letter keeps its accent, a flag both its halves, a family emoji all
/// its people. What does not fit whole is left out whole.
fn whole_characters(text: &str, limit: usize) -> &str {
    use unicode_segmentation::UnicodeSegmentation;
    let mut scalars = 0;
    let mut end = 0;
    for (at, cluster) in text.grapheme_indices(true) {
        scalars += cluster.chars().count();
        if scalars > limit {
            break;
        }
        end = at + cluster.len();
    }
    &text[..end]
}

/// A reminder's words as stored: one line, trimmed, at most `REMINDER_TITLE_MAX_CHARS`. None when empty.
pub(crate) fn normalize_reminder_title(title: &str) -> Option<String> {
    let cut = one_line(title, REMINDER_TITLE_MAX_CHARS);
    if cut.is_empty() { None } else { Some(cut) }
}

/// The file that holds every day. One connection, used from one thread at a time.
pub struct Store {
    pub(crate) conn: Connection,
    /// None in memory.
    pub(crate) path: Option<PathBuf>,
    /// SQLite's count of rows this connection had changed when the copy beside the store was last
    /// known to hold everything. None until that is looked at: what an earlier run changed before
    /// it was killed is not in this connection's count.
    pub(crate) copied_at: Option<u64>,
    /// True while the log may still hold words that were deleted: something else was reading the
    /// file when they went, or an earlier run was killed first. The next `keep_copy` folds it.
    pub(crate) owes_folding: bool,
}

impl Store {
    /// Opens the file, on a full phone too. SQLite keeps the index of the write-ahead log in a small
    /// file beside the store and makes it at the first read, so with no room left even looking failed.
    /// Kept in memory instead, it takes no room; the file is then this connection's alone until it
    /// closes, and Kairo has only one.
    pub fn open(path: &Path) -> Result<Store, CoreError> {
        match Store::open_with(path, false) {
            Err(CoreError::NoSpace) => Store::open_with(path, true),
            opened => opened,
        }
    }

    fn open_with(path: &Path, index_in_memory: bool) -> Result<Store, CoreError> {
        let conn = Connection::open(path)?;
        if index_in_memory {
            // Before the log is first touched, which is when SQLite chooses (sqlite.org/wal.html#noshm).
            conn.pragma_update(None, "locking_mode", "EXCLUSIVE")?;
        }
        // Write-ahead log: a kill mid-write leaves the last committed change, and reads don't wait on a write.
        conn.pragma_update(None, "journal_mode", "WAL")?;
        // A deleted row is overwritten with zeros, so a removed note is not left in free pages.
        conn.pragma_update(None, "secure_delete", "ON")?;
        // On an iPhone a plain fsync leaves the bytes in the drive's own cache, and this SQLite is
        // built here, without Apple's changes. When the log is folded into the file the file must
        // truly be on the drive before the log is reused, or a dead battery at that moment can leave
        // pages of both. This asks for F_FULLFSYNC then, and only then: a commit stays as fast as it was
        // (sqlite.org/pragma.html#pragma_checkpoint_fullfsync; nothing on other systems).
        conn.pragma_update(None, "checkpoint_fullfsync", "ON")?;
        let mut store = Store::prepare(conn)?;
        store.path = Some(path.to_owned());
        Ok(store)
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
        if found < 2 {
            let tx = conn.transaction()?;
            // A check-off that was cleared stays as a row with its time, so a later sync can tell a
            // clear from a day never checked (the React Native app's audit row 44). A habit never
            // switched has no row in habit_tracking and shows by default.
            tx.execute_batch(
                "CREATE TABLE habit_checks (
                    date TEXT NOT NULL CHECK (length(date) = 10),
                    habit_id TEXT NOT NULL,
                    checked INTEGER NOT NULL CHECK (checked IN (0, 1)),
                    changed_at_ms INTEGER NOT NULL,
                    PRIMARY KEY (date, habit_id)
                 ) WITHOUT ROWID;
                 CREATE TABLE habit_tracking (
                    habit_id TEXT PRIMARY KEY NOT NULL,
                    tracked INTEGER NOT NULL CHECK (tracked IN (0, 1)),
                    switched_at_ms INTEGER NOT NULL
                 ) WITHOUT ROWID;
                 PRAGMA user_version = 2;",
            )?;
            tx.commit()?;
        }
        if found < 3 {
            let tx = conn.transaction()?;
            // A deleted reminder stays as a row with the time it was deleted, for a later sync.
            tx.execute_batch(
                "CREATE TABLE reminders (
                    id TEXT PRIMARY KEY NOT NULL,
                    date TEXT NOT NULL CHECK (length(date) = 10),
                    title TEXT NOT NULL,
                    done INTEGER NOT NULL CHECK (done IN (0, 1)),
                    created_at_ms INTEGER NOT NULL,
                    title_at_ms INTEGER NOT NULL,
                    done_at_ms INTEGER NOT NULL,
                    deleted_at_ms INTEGER
                 ) WITHOUT ROWID;
                 CREATE INDEX reminders_by_date ON reminders (date, created_at_ms);
                 PRAGMA user_version = 3;",
            )?;
            tx.commit()?;
        }
        if found < 4 {
            let tx = conn.transaction()?;
            // A removed day leaves the time it was removed, so an older copy of the day arriving later
            // (an export read in again, another phone) does not bring it back. The record stays when
            // the day is graded again: it is a floor for every older part of the day.
            tx.execute_batch(
                "CREATE TABLE removed_days (
                    date TEXT PRIMARY KEY NOT NULL CHECK (length(date) = 10),
                    removed_at_ms INTEGER NOT NULL
                 ) WITHOUT ROWID;
                 PRAGMA user_version = 4;",
            )?;
            tx.commit()?;
        }
        if found < 5 {
            let tx = conn.transaction()?;
            // A reminder's time of day, with the time it last changed. A reminder made before this
            // has no time of day, and that was so from when it was made.
            tx.execute_batch(
                "ALTER TABLE reminders ADD COLUMN remind_minutes INTEGER
                    CHECK (remind_minutes IS NULL OR (remind_minutes >= 0 AND remind_minutes < 1440));
                 ALTER TABLE reminders ADD COLUMN remind_at_ms INTEGER NOT NULL DEFAULT 0;
                 UPDATE reminders SET remind_at_ms = created_at_ms;
                 PRAGMA user_version = 5;",
            )?;
            tx.commit()?;
        }
        if found < 6 {
            let tx = conn.transaction()?;
            // A reminder's place in its day's list, with the time that last changed. Reminders made
            // before this keep the order they showed in: the order they were made.
            tx.execute_batch(
                "ALTER TABLE reminders ADD COLUMN sort_index INTEGER NOT NULL DEFAULT 0;
                 ALTER TABLE reminders ADD COLUMN order_at_ms INTEGER NOT NULL DEFAULT 0;
                 UPDATE reminders SET order_at_ms = created_at_ms, sort_index = (
                     SELECT count(*) FROM reminders earlier
                     WHERE earlier.date = reminders.date
                       AND (earlier.created_at_ms < reminders.created_at_ms
                            OR (earlier.created_at_ms = reminders.created_at_ms AND earlier.id < reminders.id)));
                 PRAGMA user_version = 6;",
            )?;
            tx.commit()?;
        }
        if found < 7 {
            let tx = conn.transaction()?;
            tx.execute_batch(crate::goal::SCHEMA_7)?;
            tx.commit()?;
        }
        Ok(Store {
            conn,
            path: None,
            copied_at: None,
            owes_folding: true,
        })
    }

    /// The day's reminders in the order they were made. Deleted ones are not shown.
    pub fn reminders_for(&self, day: Day) -> Result<Vec<Reminder>, CoreError> {
        let mut statement = self.conn.prepare_cached(
            "SELECT id, title, done, remind_minutes, sort_index, created_at_ms, title_at_ms, done_at_ms, remind_at_ms, order_at_ms
             FROM reminders WHERE date = ?1 AND deleted_at_ms IS NULL ORDER BY sort_index, created_at_ms, id",
        )?;
        let rows = statement.query_map(params![day.key()], |row| {
            Ok(Reminder {
                id: row.get(0)?,
                day,
                title: row.get(1)?,
                done: row.get(2)?,
                remind_minutes: row.get(3)?,
                sort_index: row.get(4)?,
                created_at_ms: row.get(5)?,
                title_at_ms: row.get(6)?,
                done_at_ms: row.get(7)?,
                remind_at_ms: row.get(8)?,
                order_at_ms: row.get(9)?,
            })
        })?;
        Ok(rows.collect::<Result<Vec<_>, _>>()?)
    }

    /// Adds a reminder to the day. `device` is this phone's own id, which makes the reminder's id
    /// different from one made on another phone at the same moment.
    pub fn add_reminder(
        &mut self,
        day: Day,
        title: &str,
        device: &str,
        wall_ms: i64,
    ) -> Result<Reminder, CoreError> {
        let title = normalize_reminder_title(title).ok_or(CoreError::EmptyReminder)?;
        let tx = self.conn.transaction()?;
        // The id is this phone's own id and the time of the change. A file read in can already
        // hold that very id, so the next free moment is taken.
        let (id, at) = loop {
            let at = stamp(&tx, wall_ms)?;
            let id = format!("{device}-{at}");
            let taken: bool = tx.query_row(
                "SELECT EXISTS (SELECT 1 FROM reminders WHERE id = ?1)",
                params![id],
                |row| row.get(0),
            )?;
            if !taken {
                break (id, at);
            }
        };
        // A new reminder goes last, after every reminder the day has had, deleted ones included,
        // so one that comes back from another phone does not land on top of it.
        let sort_index: i64 = tx.query_row(
            "SELECT COALESCE(MAX(sort_index) + 1, 0) FROM reminders WHERE date = ?1",
            params![day.key()],
            |row| row.get(0),
        )?;
        tx.execute(
            "INSERT INTO reminders (id, date, title, done, sort_index, created_at_ms, title_at_ms, done_at_ms, remind_at_ms, order_at_ms)
             VALUES (?1, ?2, ?3, 0, ?4, ?5, ?5, ?5, ?5, ?5)",
            params![id, day.key(), title, sort_index, at],
        )?;
        tx.commit()?;
        Ok(Reminder {
            id,
            day,
            title,
            done: false,
            remind_minutes: None,
            sort_index,
            created_at_ms: at,
            title_at_ms: at,
            done_at_ms: at,
            remind_at_ms: at,
            order_at_ms: at,
        })
    }

    /// Gives a reminder a time of day, in minutes after midnight, or takes it away. Asking for what
    /// it already has changes nothing. True when it changed.
    pub fn set_reminder_time(
        &mut self,
        id: &str,
        minutes: Option<u16>,
        wall_ms: i64,
    ) -> Result<bool, CoreError> {
        if let Some(minutes) = minutes.filter(|minutes| *minutes >= MINUTES_IN_A_DAY) {
            return Err(CoreError::BadReminderTime(minutes));
        }
        let tx = self.conn.transaction()?;
        let held: Option<u16> = tx
            .query_row(
                "SELECT remind_minutes FROM reminders WHERE id = ?1 AND deleted_at_ms IS NULL",
                params![id],
                |row| row.get(0),
            )
            .optional()?
            .ok_or(CoreError::NoSuchReminder)?;
        if held == minutes {
            return Ok(false);
        }
        let at = stamp(&tx, wall_ms)?;
        tx.execute(
            "UPDATE reminders SET remind_minutes = ?1, remind_at_ms = ?2 WHERE id = ?3",
            params![minutes, at, id],
        )?;
        tx.commit()?;
        Ok(true)
    }

    /// Marks a reminder done or not done. Asking for what it already is changes nothing. True when it changed.
    pub fn set_reminder_done(&mut self, id: &str, done: bool, wall_ms: i64) -> Result<bool, CoreError> {
        let tx = self.conn.transaction()?;
        let held: bool = tx
            .query_row(
                "SELECT done FROM reminders WHERE id = ?1 AND deleted_at_ms IS NULL",
                params![id],
                |row| row.get(0),
            )
            .optional()?
            .ok_or(CoreError::NoSuchReminder)?;
        if held == done {
            return Ok(false);
        }
        let at = stamp(&tx, wall_ms)?;
        tx.execute(
            "UPDATE reminders SET done = ?1, done_at_ms = ?2 WHERE id = ?3",
            params![done, at, id],
        )?;
        tx.commit()?;
        Ok(true)
    }

    /// Deletes a reminder. True when it was there.
    pub fn delete_reminder(&mut self, id: &str, wall_ms: i64) -> Result<bool, CoreError> {
        let tx = self.conn.transaction()?;
        let live: Option<i64> = tx
            .query_row(
                "SELECT 1 FROM reminders WHERE id = ?1 AND deleted_at_ms IS NULL",
                params![id],
                |row| row.get(0),
            )
            .optional()?;
        if live.is_none() {
            return Ok(false);
        }
        let at = stamp(&tx, wall_ms)?;
        tx.execute(
            "UPDATE reminders SET deleted_at_ms = ?1 WHERE id = ?2",
            params![at, id],
        )?;
        tx.commit()?;
        Ok(true)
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
                // A note nobody has written has no time, as in the React Native app. Stamped with
                // the grade's time it would count as newer than a real note written on another
                // phone, and that note would be dropped when the two meet.
                tx.execute(
                    "INSERT INTO mood_entries (date, mood, note, created_at_ms, updated_at_ms, mood_at_ms, note_at_ms)
                     VALUES (?1, ?2, '', ?3, ?3, ?3, 0)",
                    params![day.key(), mood.as_str(), at],
                )?;
                Entry {
                    day,
                    mood,
                    note: String::new(),
                    created_at_ms: at,
                    updated_at_ms: at,
                    mood_at_ms: at,
                    note_at_ms: 0,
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

    /// Removes the day and records when. True when there was one. A day that is not there is left
    /// alone and nothing is recorded.
    ///
    /// The record is the time of the day's last removal, and it stays when the day is graded again:
    /// a copy of the day from before that time, arriving later from a file or another phone, is
    /// older than the removal whether or not the day has since come back.
    pub fn delete_day(&mut self, day: Day, wall_ms: i64) -> Result<bool, CoreError> {
        let tx = self.conn.transaction()?;
        if tx.execute("DELETE FROM mood_entries WHERE date = ?1", params![day.key()])? == 0 {
            return Ok(false);
        }
        let at = stamp(&tx, wall_ms)?;
        tx.execute(
            "INSERT INTO removed_days (date, removed_at_ms) VALUES (?1, ?2)
             ON CONFLICT(date) DO UPDATE SET removed_at_ms = excluded.removed_at_ms",
            params![day.key(), at],
        )?;
        Store::forget_copies(self.path.as_deref())?;
        tx.commit()?;
        self.forget_old_pages();
        Ok(true)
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

    /// Every habit for the day, in the catalog's order: whether it shows and whether it is checked.
    pub fn habits_for(&self, day: Day) -> Result<Vec<HabitDay>, CoreError> {
        let mut checked = Vec::new();
        let mut statement = self
            .conn
            .prepare_cached("SELECT habit_id FROM habit_checks WHERE date = ?1 AND checked = 1")?;
        for id in statement.query_map(params![day.key()], |row| row.get::<_, String>(0))? {
            // An id from a newer build is left in the file and not shown.
            if let Ok(habit) = Habit::parse(&id?) {
                checked.push(habit);
            }
        }
        let mut hidden = Vec::new();
        let mut statement = self
            .conn
            .prepare_cached("SELECT habit_id FROM habit_tracking WHERE tracked = 0")?;
        for id in statement.query_map([], |row| row.get::<_, String>(0))? {
            if let Ok(habit) = Habit::parse(&id?) {
                hidden.push(habit);
            }
        }
        Ok(Habit::ALL
            .into_iter()
            .map(|habit| HabitDay {
                habit,
                tracked: !hidden.contains(&habit),
                checked: checked.contains(&habit),
            })
            .collect())
    }

    /// Every habit checked off on a day from `first` to `last`, both included.
    pub fn checked_between(&self, first: Day, last: Day) -> Result<BTreeSet<(Day, Habit)>, CoreError> {
        let mut statement = self.conn.prepare_cached(
            "SELECT date, habit_id FROM habit_checks WHERE date BETWEEN ?1 AND ?2 AND checked = 1",
        )?;
        let rows = statement.query_map(params![first.key(), last.key()], |row| {
            Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))
        })?;
        let mut checked = BTreeSet::new();
        for row in rows {
            let (date, id) = row?;
            // An id from a newer build is left in the file and not counted.
            if let Ok(habit) = Habit::parse(&id) {
                checked.insert((
                    Day::parse(&date).map_err(|_| CoreError::Corrupt(date.clone()))?,
                    habit,
                ));
            }
        }
        Ok(checked)
    }

    /// Checks the habit off for the day, or clears it. Asking for what the day already holds changes
    /// nothing. True when it changed.
    pub fn set_habit_checked(
        &mut self,
        day: Day,
        habit: Habit,
        checked: bool,
        wall_ms: i64,
    ) -> Result<bool, CoreError> {
        let tx = self.conn.transaction()?;
        let held: Option<bool> = tx
            .query_row(
                "SELECT checked FROM habit_checks WHERE date = ?1 AND habit_id = ?2",
                params![day.key(), habit.id()],
                |row| row.get(0),
            )
            .optional()?;
        if held.unwrap_or(false) == checked {
            return Ok(false);
        }
        let at = stamp(&tx, wall_ms)?;
        tx.execute(
            "INSERT INTO habit_checks (date, habit_id, checked, changed_at_ms) VALUES (?1, ?2, ?3, ?4)
             ON CONFLICT(date, habit_id) DO UPDATE SET checked = excluded.checked, changed_at_ms = excluded.changed_at_ms",
            params![day.key(), habit.id(), checked, at],
        )?;
        tx.commit()?;
        Ok(true)
    }

    /// Shows or hides a habit. Its check-offs stay either way. True when it changed.
    pub fn set_habit_tracked(
        &mut self,
        habit: Habit,
        tracked: bool,
        wall_ms: i64,
    ) -> Result<bool, CoreError> {
        let tx = self.conn.transaction()?;
        let held: Option<bool> = tx
            .query_row(
                "SELECT tracked FROM habit_tracking WHERE habit_id = ?1",
                params![habit.id()],
                |row| row.get(0),
            )
            .optional()?;
        if held.unwrap_or(true) == tracked {
            return Ok(false);
        }
        let at = stamp(&tx, wall_ms)?;
        tx.execute(
            "INSERT INTO habit_tracking (habit_id, tracked, switched_at_ms) VALUES (?1, ?2, ?3)
             ON CONFLICT(habit_id) DO UPDATE SET tracked = excluded.tracked, switched_at_ms = excluded.switched_at_ms",
            params![habit.id(), tracked, at],
        )?;
        tx.commit()?;
        Ok(true)
    }

    pub fn count(&self) -> Result<u64, CoreError> {
        let count: i64 = self
            .conn
            .query_row("SELECT count(*) FROM mood_entries", [], |row| row.get(0))?;
        Ok(u64::try_from(count).unwrap_or(0))
    }

    /// Marks this store as holding made-up days. Its export says so, and no Kairo reads that file in
    /// among a person's own days.
    pub fn mark_made_up(&mut self) -> Result<(), CoreError> {
        self.conn.execute(
            "INSERT OR IGNORE INTO kairo_meta (key, value) VALUES ('made_up', '1')",
            [],
        )?;
        Ok(())
    }

    pub(crate) fn is_made_up(&self) -> Result<bool, CoreError> {
        Ok(self
            .conn
            .query_row("SELECT 1 FROM kairo_meta WHERE key = 'made_up'", [], |_| Ok(()))
            .optional()?
            .is_some())
    }

    /// Removes every day, habit check-off, habit choice, reminder and goal: what Clear All Data promises.
    /// The phone's own id and the change clock stay, so what is made next still orders after
    /// everything made before.
    pub fn clear_all(&mut self) -> Result<(), CoreError> {
        self.clear_all_owing(&[])
    }

    /// `clear_all`, and in the same transaction a note of the photos that go with it, which are files
    /// and can only go afterwards. So the days are gone and the photos owed, or nothing happened:
    /// no kill and no failed write leaves a clear that is still to come, which could take what was
    /// written since.
    pub fn clear_all_owing(&mut self, photos: &[String]) -> Result<(), CoreError> {
        let tx = self.conn.transaction()?;
        tx.execute_batch(
            "DELETE FROM mood_entries; DELETE FROM removed_days; DELETE FROM habit_checks; DELETE FROM habit_tracking; DELETE FROM reminders;
             DELETE FROM goals; DELETE FROM goal_progress;",
        )?;
        if !photos.is_empty() {
            tx.execute(
                "INSERT INTO kairo_meta (key, value) VALUES (?1, ?2) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
                params![PHOTOS_OWED_KEY, photos.join("\n")],
            )?;
        }
        Store::forget_copies(self.path.as_deref())?;
        tx.commit()?;
        self.forget_old_pages();
        Ok(())
    }

    /// The names of the photos a Clear All Data still has to remove.
    pub fn photos_owed(&self) -> Result<Vec<String>, CoreError> {
        let owed: Option<String> = self
            .conn
            .query_row(
                "SELECT value FROM kairo_meta WHERE key = ?1",
                params![PHOTOS_OWED_KEY],
                |row| row.get(0),
            )
            .optional()?;
        Ok(owed
            .iter()
            .flat_map(|names| names.lines())
            .map(str::to_owned)
            .collect())
    }

    /// Every photo owed is gone, or its list may be read once more: removing them twice does nothing.
    pub fn photos_settled(&mut self) -> Result<(), CoreError> {
        self.conn
            .execute("DELETE FROM kairo_meta WHERE key = ?1", params![PHOTOS_OWED_KEY])?;
        Ok(())
    }

    /// Folds the write-ahead log into the file and empties it, so text just deleted is not still
    /// sitting in the log's older copies of its pages. With `secure_delete` the file's own pages
    /// are already zeroed.
    /// The deletion has happened either way, and saying it failed would be untrue. A log that would
    /// not go now, because something else is reading it, is owed, and `keep_copy` tries again.
    pub(crate) fn forget_old_pages(&mut self) {
        let busy = self
            .conn
            .query_row("PRAGMA wal_checkpoint(TRUNCATE)", [], |row| row.get::<_, i64>(0));
        self.owes_folding = busy != Ok(0);
    }

    /// This phone's own id, which goes into the ids of things made here. The first call keeps
    /// `candidate`; every later call returns what the first one kept.
    pub fn device_id(&mut self, candidate: &str) -> Result<String, CoreError> {
        self.conn.execute(
            "INSERT OR IGNORE INTO kairo_meta (key, value) VALUES ('device_id', ?1)",
            params![candidate],
        )?;
        Ok(self.conn.query_row(
            "SELECT value FROM kairo_meta WHERE key = 'device_id'",
            [],
            |row| row.get(0),
        )?)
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

pub(crate) fn read_entry(conn: &Connection, day: Day) -> Result<Option<Entry>, CoreError> {
    let raw = conn
        .query_row(
            &format!("SELECT {COLUMNS} FROM mood_entries WHERE date = ?1"),
            params![day.key()],
            raw_entry,
        )
        .optional()?;
    raw.map(entry_from).transpose()
}

pub(crate) fn load_clock(conn: &Connection) -> Result<ChangeClock, CoreError> {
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
pub(crate) fn stamp(tx: &Transaction<'_>, wall_ms: i64) -> Result<i64, CoreError> {
    let mut clock = load_clock(tx)?;
    let at = clock.next(wall_ms);
    tx.execute(
        "INSERT INTO kairo_meta (key, value) VALUES (?1, ?2) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
        params![CLOCK_KEY, at.to_string()],
    )?;
    Ok(at)
}

/// Takes in a time seen on a change from somewhere else, in the same transaction as that change.
pub(crate) fn observe(tx: &Transaction<'_>, seen_ms: i64) -> Result<(), CoreError> {
    let mut clock = load_clock(tx)?;
    clock.observe(seen_ms);
    tx.execute(
        "INSERT INTO kairo_meta (key, value) VALUES (?1, ?2) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
        params![CLOCK_KEY, clock.last_ms().to_string()],
    )?;
    Ok(())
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
    fn return_ends_a_note_and_a_pasted_line_break_is_a_space() {
        let typed = |before: &str, now: &str| typed_note(before, now);
        assert_eq!(typed("Long wal", "Long walk"), ("Long walk".to_owned(), false));
        assert_eq!(typed("Long walk", "Long walk\n"), ("Long walk".to_owned(), true));
        assert_eq!(typed("Long walk", "Long\n walk"), ("Long walk".to_owned(), true));
        assert_eq!(
            typed("Today: ", "Today: gym\r\n\ncalled home"),
            ("Today: gym called home".to_owned(), false)
        );
        // Letters, or a word put right by the keyboard, can come in the same change as Return.
        assert_eq!(
            typed("by the rive", "by the river\n"),
            ("by the river".to_owned(), true)
        );
        assert_eq!(typed("by teh", "by the\n"), ("by the".to_owned(), true));
        let family = "👨‍👩‍👧";
        let long = format!("{}{family}", "a".repeat(NOTE_MAX_CHARS - 2));
        assert_eq!(typed("", &long), ("a".repeat(NOTE_MAX_CHARS - 2), false));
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
            // The note nobody has written yet has no time.
            (Mood::B, "", 1_000, 1_000, 0)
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
        assert_eq!(regraded.mood, Mood::A);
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
        // Split where JavaScript's \s splits: U+FEFF is a space there, U+0085 is not.
        assert_eq!(normalize_note("\u{feff}a\u{feff}\u{feff}b\u{feff}"), "a b");
        assert_eq!(normalize_note("a\u{85}b"), "a\u{85}b");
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
        assert!(store.delete_day(day("2026-03-01"), 5).unwrap());
        assert!(!store.delete_day(day("2026-03-01"), 5).unwrap());
        assert_eq!(store.entry(day("2026-03-01")).unwrap(), None);
        assert_eq!(store.count().unwrap(), 1);
        // A day made again is a new day, stamped after everything before it, the removal included.
        let again = store.set_mood(day("2026-03-01"), Mood::A, 5).unwrap();
        assert_eq!((again.created_at_ms, again.note.as_str()), (2_002, ""));
    }

    fn removed_days(store: &Store) -> Vec<(String, i64)> {
        let mut statement = store
            .conn
            .prepare("SELECT date, removed_at_ms FROM removed_days ORDER BY date")
            .unwrap();
        let rows = statement
            .query_map([], |row| Ok((row.get(0)?, row.get(1)?)))
            .unwrap();
        rows.map(Result::unwrap).collect()
    }

    #[test]
    fn a_removed_day_keeps_when_it_was_last_removed() {
        let mut store = Store::open_in_memory().unwrap();
        let d = day("2026-03-01");
        store.set_mood(d, Mood::B, 1_000).unwrap();
        store.set_note(d, "soon gone", 2_000).unwrap();
        // The phone's clock reads earlier than the day's last change: the removal still orders after it.
        assert!(store.delete_day(d, 10).unwrap());
        assert_eq!(removed_days(&store), vec![("2026-03-01".to_owned(), 2_001)]);
        assert_eq!(store.change_clock().unwrap().last_ms(), 2_001);
        // Removing a day that is not there writes nothing and moves no clock.
        assert!(!store.delete_day(d, 9_000).unwrap());
        assert!(!store.delete_day(day("2026-03-02"), 9_000).unwrap());
        assert_eq!(removed_days(&store), vec![("2026-03-01".to_owned(), 2_001)]);
        assert_eq!(store.change_clock().unwrap().last_ms(), 2_001);
        // Graded again: the day is live, and when it was last removed is still kept, since a copy
        // of the day from before then is no newer for the day having come back.
        store.set_mood(d, Mood::A, 10).unwrap();
        assert_eq!(removed_days(&store), vec![("2026-03-01".to_owned(), 2_001)]);
        // Removed a second time: the newer removal is the one kept.
        assert!(store.delete_day(d, 10).unwrap());
        assert_eq!(removed_days(&store), vec![("2026-03-01".to_owned(), 2_003)]);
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

    /// Clear All Data and removing a day leave no trace of a note in the file: not in SQLite's free
    /// pages, not in the write-ahead log (e/acc's review, 2026-12-16).
    #[test]
    fn a_cleared_note_leaves_nothing_in_the_files() {
        let words = "ZEBRA-QUIET-7719 a note that must not outlive Clear All";
        for clear in ["all", "day"] {
            let dir = tempfile::tempdir().unwrap();
            let path = dir.path().join("kairo.db");
            let mut store = Store::open(&path).unwrap();
            for n in 1..=20 {
                let d = day(&format!("2026-03-{n:02}"));
                store.set_mood(d, Mood::B, 1_000 + n).unwrap();
                store.set_note(d, words, 2_000 + n).unwrap();
            }
            // The safety copy, and a damaged file once set aside, hold the note too.
            store.keep_copy().unwrap();
            std::fs::copy(&path, dir.path().join("kairo.db-damaged")).unwrap();
            if clear == "all" {
                store.clear_all().unwrap();
            } else {
                for n in 1..=20 {
                    store
                        .delete_day(day(&format!("2026-03-{n:02}")), 9_000 + n)
                        .unwrap();
                }
            }
            let mut found = Vec::new();
            for entry in std::fs::read_dir(dir.path()).unwrap() {
                let file = entry.unwrap().path();
                let bytes = std::fs::read(&file).unwrap();
                if bytes.windows(16).any(|w| w == &words.as_bytes()[..16]) {
                    found.push(file.file_name().unwrap().to_string_lossy().into_owned());
                }
            }
            assert!(
                found.is_empty(),
                "after clearing {clear}, the note is still in {found:?}"
            );
        }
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

    #[test]
    fn a_habit_is_checked_off_for_its_day_only_and_can_be_cleared() {
        let mut store = Store::open_in_memory().unwrap();
        let (d1, d2) = (day("2026-03-01"), day("2026-03-02"));
        let checked = |store: &Store, d: Day| -> Vec<Habit> {
            store
                .habits_for(d)
                .unwrap()
                .into_iter()
                .filter(|h| h.checked)
                .map(|h| h.habit)
                .collect()
        };
        assert_eq!(store.habits_for(d1).unwrap().len(), Habit::ALL.len());
        assert!(
            store
                .habits_for(d1)
                .unwrap()
                .iter()
                .all(|h| h.tracked && !h.checked)
        );
        assert!(store.set_habit_checked(d1, Habit::Meditate, true, 1_000).unwrap());
        assert!(store.set_habit_checked(d1, Habit::Workout, true, 2_000).unwrap());
        assert_eq!(checked(&store, d1), [Habit::Workout, Habit::Meditate]);
        assert_eq!(checked(&store, d2), []);
        assert!(
            store
                .set_habit_checked(d1, Habit::Meditate, false, 3_000)
                .unwrap()
        );
        assert_eq!(checked(&store, d1), [Habit::Workout]);
        // A day needs no mood to have a habit checked off.
        assert_eq!(store.entry(d1).unwrap(), None);
    }

    #[test]
    fn checked_between_holds_only_check_offs_inside_the_range() {
        let mut store = Store::open_in_memory().unwrap();
        let (before, first, last, after) = (
            day("2026-02-28"),
            day("2026-03-01"),
            day("2026-03-31"),
            day("2026-04-01"),
        );
        for d in [before, first, last, after] {
            store.set_habit_checked(d, Habit::Workout, true, 1_000).unwrap();
        }
        store
            .set_habit_checked(last, Habit::Meditate, true, 2_000)
            .unwrap();
        store
            .set_habit_checked(last, Habit::Meditate, false, 3_000)
            .unwrap();
        store
            .conn
            .execute(
                "INSERT INTO habit_checks VALUES ('2026-03-10', 'from_a_newer_build', 1, 4000)",
                [],
            )
            .unwrap();
        assert_eq!(
            store.checked_between(first, last).unwrap(),
            BTreeSet::from([(first, Habit::Workout), (last, Habit::Workout)])
        );
    }

    #[test]
    fn asking_for_what_a_habit_already_holds_writes_nothing() {
        let mut store = Store::open_in_memory().unwrap();
        let d = day("2026-03-01");
        assert!(!store.set_habit_checked(d, Habit::Workout, false, 500).unwrap());
        assert!(!store.set_habit_tracked(Habit::Workout, true, 600).unwrap());
        assert_eq!(store.change_clock().unwrap().last_ms(), 0);
        assert!(store.set_habit_checked(d, Habit::Workout, true, 1_000).unwrap());
        assert!(!store.set_habit_checked(d, Habit::Workout, true, 9_000).unwrap());
        assert_eq!(store.change_clock().unwrap().last_ms(), 1_000);
    }

    #[test]
    fn a_hidden_habit_keeps_its_check_offs_and_comes_back_with_them() {
        let mut store = Store::open_in_memory().unwrap();
        let d = day("2026-03-01");
        store.set_habit_checked(d, Habit::ReadBook, true, 1_000).unwrap();
        assert!(store.set_habit_tracked(Habit::ReadBook, false, 2_000).unwrap());
        let read = |store: &Store| {
            store
                .habits_for(d)
                .unwrap()
                .into_iter()
                .find(|h| h.habit == Habit::ReadBook)
                .unwrap()
        };
        assert_eq!(
            read(&store),
            HabitDay {
                habit: Habit::ReadBook,
                tracked: false,
                checked: true
            }
        );
        assert!(store.set_habit_tracked(Habit::ReadBook, true, 3_000).unwrap());
        assert_eq!(
            read(&store),
            HabitDay {
                habit: Habit::ReadBook,
                tracked: true,
                checked: true
            }
        );
    }

    #[test]
    fn a_habit_id_from_a_newer_build_is_kept_in_the_file_and_not_shown() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("kairo.db");
        drop(Store::open(&path).unwrap());
        let conn = Connection::open(&path).unwrap();
        conn.execute(
            "INSERT INTO habit_checks VALUES ('2026-03-01', 'cold_plunge', 1, 5)",
            [],
        )
        .unwrap();
        conn.execute("INSERT INTO habit_tracking VALUES ('cold_plunge', 0, 5)", [])
            .unwrap();
        drop(conn);
        let mut store = Store::open(&path).unwrap();
        assert!(
            store
                .habits_for(day("2026-03-01"))
                .unwrap()
                .iter()
                .all(|h| h.tracked && !h.checked)
        );
        store
            .set_habit_checked(day("2026-03-01"), Habit::Workout, true, 10)
            .unwrap();
        drop(store);
        let conn = Connection::open(&path).unwrap();
        let kept: i64 = conn
            .query_row(
                "SELECT count(*) FROM habit_checks WHERE habit_id = 'cold_plunge'",
                [],
                |r| r.get(0),
            )
            .unwrap();
        assert_eq!(kept, 1);
    }

    #[test]
    fn reminders_belong_to_their_day_in_the_order_they_were_made() {
        let mut store = Store::open_in_memory().unwrap();
        let (d1, d2) = (day("2026-03-01"), day("2026-03-02"));
        let bank = store
            .add_reminder(d1, "  Call   the bank ", "phoneA", 1_000)
            .unwrap();
        let plants = store
            .add_reminder(d1, "Water the plants", "phoneA", 1_000)
            .unwrap();
        store.add_reminder(d2, "Other day", "phoneA", 500).unwrap();
        assert_eq!(
            (bank.title.as_str(), bank.done, bank.id.as_str()),
            ("Call the bank", false, "phoneA-1000")
        );
        assert_ne!(bank.id, plants.id);
        let titles = |store: &Store, d: Day| {
            store
                .reminders_for(d)
                .unwrap()
                .into_iter()
                .map(|r| r.title)
                .collect::<Vec<_>>()
        };
        assert_eq!(titles(&store, d1), ["Call the bank", "Water the plants"]);
        assert_eq!(titles(&store, d2), ["Other day"]);
        assert!(matches!(
            store.add_reminder(d1, " \n ", "phoneA", 2_000),
            Err(CoreError::EmptyReminder)
        ));
        let long = store.add_reminder(d1, &"x".repeat(500), "phoneA", 3_000).unwrap();
        assert_eq!(long.title.chars().count(), REMINDER_TITLE_MAX_CHARS);
    }

    #[test]
    fn done_moves_only_its_own_time_and_the_same_state_again_writes_nothing() {
        let mut store = Store::open_in_memory().unwrap();
        let d = day("2026-03-01");
        let made = store.add_reminder(d, "Call the bank", "phoneA", 1_000).unwrap();
        assert!(!store.set_reminder_done(&made.id, false, 5_000).unwrap());
        assert_eq!(store.change_clock().unwrap().last_ms(), 1_000);
        assert!(store.set_reminder_done(&made.id, true, 2_000).unwrap());
        let held = store.reminders_for(d).unwrap().remove(0);
        assert_eq!(
            (held.done, held.done_at_ms, held.title_at_ms, held.created_at_ms),
            (true, 2_000, 1_000, 1_000)
        );
        assert!(store.set_reminder_done(&made.id, false, 10).unwrap());
        assert_eq!(store.reminders_for(d).unwrap()[0].done_at_ms, 2_001);
    }

    #[test]
    fn a_reminders_time_of_day_is_set_changed_and_taken_away_with_its_own_time() {
        let mut store = Store::open_in_memory().unwrap();
        let d = day("2026-03-01");
        let made = store.add_reminder(d, "Call the bank", "phoneA", 1_000).unwrap();
        assert_eq!((made.remind_minutes, made.remind_at_ms), (None, 1_000));
        // What was handed back is what the file holds.
        assert_eq!(store.reminders_for(d).unwrap(), vec![made.clone()]);
        // Taking away a time it does not have writes nothing.
        assert!(!store.set_reminder_time(&made.id, None, 5_000).unwrap());
        assert_eq!(store.change_clock().unwrap().last_ms(), 1_000);

        assert!(
            store
                .set_reminder_time(&made.id, Some(9 * 60 + 30), 2_000)
                .unwrap()
        );
        let held = store.reminders_for(d).unwrap().remove(0);
        assert_eq!((held.remind_minutes, held.remind_at_ms), (Some(570), 2_000));
        // Only the time of day's own time moved.
        assert_eq!(
            (held.done_at_ms, held.title_at_ms, held.created_at_ms),
            (1_000, 1_000, 1_000)
        );
        assert!(!store.set_reminder_time(&made.id, Some(570), 9_000).unwrap());
        assert_eq!(store.change_clock().unwrap().last_ms(), 2_000);

        // The first and the last minute of the day are times. The minute after the last is not.
        assert!(store.set_reminder_time(&made.id, Some(0), 10).unwrap());
        assert!(store.set_reminder_time(&made.id, Some(1_439), 10).unwrap());
        assert!(matches!(
            store.set_reminder_time(&made.id, Some(1_440), 10),
            Err(CoreError::BadReminderTime(1_440))
        ));
        assert_eq!(store.reminders_for(d).unwrap()[0].remind_minutes, Some(1_439));

        assert!(store.set_reminder_time(&made.id, None, 10).unwrap());
        let held = store.reminders_for(d).unwrap().remove(0);
        assert_eq!((held.remind_minutes, held.remind_at_ms), (None, 2_003));

        // A reminder that is gone has no time to set.
        store.delete_reminder(&made.id, 10).unwrap();
        assert!(matches!(
            store.set_reminder_time(&made.id, Some(60), 10),
            Err(CoreError::NoSuchReminder)
        ));
        assert!(matches!(
            store.set_reminder_time("phoneA-404", Some(60), 10),
            Err(CoreError::NoSuchReminder)
        ));
    }

    #[test]
    fn reminders_keep_the_order_they_were_made_in_and_a_new_one_goes_last() {
        let mut store = Store::open_in_memory().unwrap();
        let d = day("2026-03-01");
        let first = store.add_reminder(d, "first", "phoneA", 1_000).unwrap();
        let second = store.add_reminder(d, "second", "phoneA", 2_000).unwrap();
        assert_eq!((first.sort_index, first.order_at_ms), (0, 1_000));
        assert_eq!((second.sort_index, second.order_at_ms), (1, 2_000));
        // A deleted reminder keeps its place, so a new one does not take it.
        store.delete_reminder(&second.id, 3_000).unwrap();
        let third = store.add_reminder(d, "third", "phoneA", 4_000).unwrap();
        assert_eq!(third.sort_index, 2);
        // Another day starts its own count.
        assert_eq!(
            store
                .add_reminder(day("2026-03-02"), "elsewhere", "phoneA", 5_000)
                .unwrap()
                .sort_index,
            0
        );
        let titles: Vec<String> = store
            .reminders_for(d)
            .unwrap()
            .into_iter()
            .map(|r| r.title)
            .collect();
        assert_eq!(titles, ["first", "third"]);
        assert_eq!(store.reminders_for(d).unwrap(), vec![first, third]);
    }

    #[test]
    fn reminders_from_before_they_had_a_place_keep_the_order_they_showed_in() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("kairo.db");
        {
            // A file as schema 5 left it: reminders without the two columns, shown in the order made.
            let mut store = Store::open(&path).unwrap();
            store
                .add_reminder(day("2026-03-01"), "made first", "phoneA", 1_000)
                .unwrap();
            store
                .add_reminder(day("2026-03-01"), "made second", "phoneA", 2_000)
                .unwrap();
            store
                .add_reminder(day("2026-03-02"), "another day", "phoneA", 3_000)
                .unwrap();
            store
                .conn
                .execute_batch(
                    "ALTER TABLE reminders DROP COLUMN sort_index;
                 ALTER TABLE reminders DROP COLUMN order_at_ms;
                 DROP TABLE goals;
                 DROP TABLE goal_progress;
                 PRAGMA user_version = 5;",
                )
                .unwrap();
        }
        let mut store = Store::open(&path).unwrap();
        let held = store.reminders_for(day("2026-03-01")).unwrap();
        let places: Vec<(&str, i64, i64)> = held
            .iter()
            .map(|r| (r.title.as_str(), r.sort_index, r.order_at_ms))
            .collect();
        assert_eq!(places, [("made first", 0, 1_000), ("made second", 1, 2_000)]);
        assert_eq!(store.reminders_for(day("2026-03-02")).unwrap()[0].sort_index, 0);
        assert_eq!(
            store
                .add_reminder(day("2026-03-01"), "made third", "phoneA", 5)
                .unwrap()
                .sort_index,
            2
        );
    }

    #[test]
    fn a_note_cut_at_the_limit_keeps_whole_characters() {
        // 199 letters, then a character made of two scalars: it does not fit whole, so it is left out.
        let accented = normalize_note(&format!("{}e\u{301}", "a".repeat(199)));
        assert_eq!(accented, "a".repeat(199));
        // The same character fits whole one letter earlier.
        let fits = normalize_note(&format!("{}e\u{301}", "a".repeat(198)));
        assert_eq!(fits.chars().count(), 200);
        assert!(fits.ends_with("e\u{301}"));
        // A family of four is seven scalars and one character: 28 fit in 200, never a broken 29th.
        let family = "\u{1F468}\u{200D}\u{1F469}\u{200D}\u{1F467}\u{200D}\u{1F466}";
        assert_eq!(normalize_note(&family.repeat(60)), family.repeat(28));
        // Plain text is cut where it always was.
        assert_eq!(normalize_note(&"a".repeat(250)), "a".repeat(200));
        assert_eq!(
            normalize_reminder_title(&format!("{}\u{1F1FA}\u{1F1F8}", "a".repeat(199))),
            Some("a".repeat(199))
        );
    }

    #[test]
    fn a_reminder_from_before_times_of_day_has_none_as_of_when_it_was_made() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("kairo.db");
        {
            // A file as schema 4 left it: reminders without the two columns.
            let mut store = Store::open(&path).unwrap();
            store
                .add_reminder(day("2026-03-01"), "Made before", "phoneA", 1_000)
                .unwrap();
            store
                .conn
                .execute_batch(
                    "ALTER TABLE reminders DROP COLUMN remind_minutes;
                 ALTER TABLE reminders DROP COLUMN remind_at_ms;
                 ALTER TABLE reminders DROP COLUMN sort_index;
                 ALTER TABLE reminders DROP COLUMN order_at_ms;
                 DROP TABLE goals;
                 DROP TABLE goal_progress;
                 PRAGMA user_version = 4;",
                )
                .unwrap();
        }
        let mut store = Store::open(&path).unwrap();
        let held = store.reminders_for(day("2026-03-01")).unwrap().remove(0);
        assert_eq!(
            (held.title.as_str(), held.remind_minutes, held.remind_at_ms),
            ("Made before", None, 1_000)
        );
        assert!(store.set_reminder_time(&held.id, Some(480), 5).unwrap());
        drop(store);
        let store = Store::open(&path).unwrap();
        assert_eq!(
            store.reminders_for(day("2026-03-01")).unwrap()[0].remind_minutes,
            Some(480)
        );
    }

    #[test]
    fn a_deleted_reminder_is_gone_from_the_day_and_kept_as_a_dated_row() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("kairo.db");
        let mut store = Store::open(&path).unwrap();
        let d = day("2026-03-01");
        let made = store.add_reminder(d, "Call the bank", "phoneA", 1_000).unwrap();
        let other = store
            .add_reminder(d, "Water the plants", "phoneA", 2_000)
            .unwrap();
        assert!(store.delete_reminder(&made.id, 3_000).unwrap());
        assert!(!store.delete_reminder(&made.id, 4_000).unwrap());
        assert!(matches!(
            store.set_reminder_done(&made.id, true, 5_000),
            Err(CoreError::NoSuchReminder)
        ));
        assert!(matches!(
            store.set_reminder_done("never-made", true, 5_000),
            Err(CoreError::NoSuchReminder)
        ));
        assert_eq!(
            store
                .reminders_for(d)
                .unwrap()
                .into_iter()
                .map(|r| r.id)
                .collect::<Vec<_>>(),
            [other.id]
        );
        drop(store);
        let conn = Connection::open(&path).unwrap();
        let deleted_at: i64 = conn
            .query_row(
                "SELECT deleted_at_ms FROM reminders WHERE id = ?1",
                params![made.id],
                |r| r.get(0),
            )
            .unwrap();
        assert_eq!(deleted_at, 3_000);
    }

    #[test]
    fn clearing_everything_leaves_no_day_habit_or_reminder_and_keeps_the_clock_and_the_phones_id() {
        let mut store = Store::open_in_memory().unwrap();
        let d = day("2026-03-01");
        let device = store.device_id("phoneA").unwrap();
        store.set_mood(d, Mood::B, 1_000).unwrap();
        store.set_note(d, "gone soon", 2_000).unwrap();
        store.set_habit_checked(d, Habit::Workout, true, 3_000).unwrap();
        store.set_habit_tracked(Habit::Meditate, false, 4_000).unwrap();
        let reminder = store.add_reminder(d, "Call the bank", &device, 5_000).unwrap();
        store.delete_reminder(&reminder.id, 6_000).unwrap();
        store.add_reminder(d, "Water the plants", &device, 7_000).unwrap();
        store.set_mood(day("2026-03-05"), Mood::C, 8_000).unwrap();
        store.delete_day(day("2026-03-05"), 8_500).unwrap();
        let goal = crate::GoalDetails::new(crate::GoalKind::Habit, "Walk");
        let kept = store.create_goal(&goal, None, &device, 8_600).unwrap();
        store.log_goal(&kept.id, d, 0.0, "", 8_700).unwrap();
        let gone = store.create_goal(&goal, None, &device, 8_800).unwrap();
        store.delete_goal(&gone.id, 8_900).unwrap();

        store.clear_all().unwrap();

        assert_eq!(store.count().unwrap(), 0);
        assert!(store.year(2026).unwrap().is_empty());
        assert!(store.journal(None, 10).unwrap().is_empty());
        assert!(store.reminders_for(d).unwrap().is_empty());
        assert!(
            store
                .habits_for(d)
                .unwrap()
                .iter()
                .all(|h| h.tracked && !h.checked)
        );
        for table in [
            "mood_entries",
            "removed_days",
            "habit_checks",
            "habit_tracking",
            "reminders",
            "goals",
            "goal_progress",
        ] {
            let rows: i64 = store
                .conn
                .query_row(&format!("SELECT count(*) FROM {table}"), [], |r| r.get(0))
                .unwrap();
            assert_eq!(rows, 0, "{table} still holds rows");
        }
        assert_eq!(store.device_id("other").unwrap(), "phoneA");
        assert_eq!(store.set_mood(d, Mood::A, 5).unwrap().created_at_ms, 8_901);
    }

    #[test]
    fn the_phones_own_id_is_chosen_once_and_kept() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("kairo.db");
        let mut store = Store::open(&path).unwrap();
        assert_eq!(store.device_id("first").unwrap(), "first");
        assert_eq!(store.device_id("second").unwrap(), "first");
        drop(store);
        assert_eq!(Store::open(&path).unwrap().device_id("third").unwrap(), "first");
    }

    /// The file as the first native build made it (schema 1), with a day in it.
    #[test]
    fn the_store_asks_for_a_real_flush_when_the_log_is_folded_in() {
        let dir = tempfile::tempdir().unwrap();
        let store = Store::open(&dir.path().join("kairo.db")).unwrap();
        let asked: i64 = store
            .conn
            .query_row("PRAGMA checkpoint_fullfsync", [], |row| row.get(0))
            .unwrap();
        assert_eq!(asked, 1);
    }

    /// The phone has no room left: the store may not grow by one more page.
    fn room(store: &Store, pages: i64) {
        let _: i64 = store
            .conn
            .query_row(&format!("PRAGMA max_page_count = {pages}"), [], |row| row.get(0))
            .unwrap();
    }

    #[test]
    fn a_phone_with_no_room_refuses_the_change_whole_and_says_so() {
        let dir = tempfile::tempdir().unwrap();
        let mut store = Store::open(&dir.path().join("kairo.db")).unwrap();
        let first = day("2026-03-01");
        store.set_mood(first, Mood::B, 1_000).unwrap();
        store.set_note(first, "kept", 2_000).unwrap();
        let pages: i64 = store
            .conn
            .query_row("PRAGMA page_count", [], |row| row.get(0))
            .unwrap();
        room(&store, pages);

        // Days with long notes, until one needs a page the phone does not have.
        let long = "word ".repeat(NOTE_MAX_CHARS / 5);
        let mut next = first;
        let (refused, err, held) = loop {
            next = next.next().unwrap();
            assert!(next < day("2027-03-01"), "the store never ran out of room");
            let held = (
                store.entry(next).unwrap(),
                store.change_clock().unwrap().last_ms(),
            );
            if let Err(err) = store.set_mood(next, Mood::A, 3_000) {
                break (next, err, held);
            }
            let held = (
                store.entry(next).unwrap(),
                store.change_clock().unwrap().last_ms(),
            );
            if let Err(err) = store.set_note(next, &long, 4_000) {
                break (next, err, held);
            }
        };
        assert!(matches!(err, CoreError::NoSpace), "{err:?}");
        assert!(err.to_string().contains("out of space"), "{err}");

        // Nothing of the refused change is there, and the clock did not move for it.
        assert_eq!(store.entry(refused).unwrap(), held.0);
        assert_eq!(store.change_clock().unwrap().last_ms(), held.1);
        // What was there reads as it did, and every page is whole.
        assert_eq!(store.entry(first).unwrap().unwrap().note, "kept");
        store.sound().unwrap();

        // With room again the same change goes in.
        room(&store, 1_000_000);
        if held.0.is_none() {
            store.set_mood(refused, Mood::A, 3_000).unwrap();
        }
        assert_eq!(
            store.set_note(refused, &long, 4_000).unwrap().note,
            normalize_note(&long)
        );
    }

    #[test]
    fn a_step_to_a_newer_schema_that_fails_leaves_the_file_as_it_was() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("kairo.db");
        {
            // A file as schema 5 left it, but already holding the second of the two columns step 6
            // adds. The step's first line works and its second fails.
            let mut store = Store::open(&path).unwrap();
            store
                .add_reminder(day("2026-03-01"), "kept", "phoneA", 1_000)
                .unwrap();
            store
                .conn
                .execute_batch(
                    "ALTER TABLE reminders DROP COLUMN sort_index;
                 DROP TABLE goals;
                 DROP TABLE goal_progress;
                 PRAGMA user_version = 5;",
                )
                .unwrap();
        }
        let err = Store::open(&path).map(|_| ()).unwrap_err();
        assert!(matches!(err, CoreError::Storage(_)), "{err:?}");

        let conn = Connection::open(&path).unwrap();
        let version: i64 = conn
            .query_row("PRAGMA user_version", [], |row| row.get(0))
            .unwrap();
        assert_eq!(version, 5, "the file says it is at a schema it did not reach");
        let columns: Vec<String> = conn
            .prepare("SELECT name FROM pragma_table_info('reminders')")
            .unwrap()
            .query_map([], |row| row.get(0))
            .unwrap()
            .map(Result::unwrap)
            .collect();
        assert!(
            !columns.contains(&"sort_index".to_owned()),
            "half of the step stayed: {columns:?}"
        );
        let kept: i64 = conn
            .query_row("SELECT count(*) FROM reminders WHERE title = 'kept'", [], |row| {
                row.get(0)
            })
            .unwrap();
        assert_eq!(kept, 1);
    }

    fn schema_1_file(path: &std::path::Path) {
        let conn = Connection::open(path).unwrap();
        conn.execute_batch(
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
             INSERT INTO mood_entries VALUES ('2026-03-01', 'B', 'from the first build', 100, 200, 100, 200);
             INSERT INTO kairo_meta VALUES ('change_clock_ms', '200');
             PRAGMA user_version = 1;",
        )
        .unwrap();
    }

    #[test]
    fn a_file_from_the_first_build_gains_habits_and_keeps_its_days_and_its_clock() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("kairo.db");
        schema_1_file(&path);
        let mut store = Store::open(&path).unwrap();
        let held = store.entry(day("2026-03-01")).unwrap().unwrap();
        assert_eq!(
            (held.mood, held.note.as_str(), held.mood_at_ms, held.note_at_ms),
            (Mood::B, "from the first build", 100, 200)
        );
        assert!(
            store
                .set_habit_checked(day("2026-03-01"), Habit::Workout, true, 5)
                .unwrap()
        );
        assert_eq!(store.change_clock().unwrap().last_ms(), 201);
        let added = store
            .add_reminder(day("2026-03-01"), "after the upgrade", "phoneA", 5)
            .unwrap();
        assert_eq!(added.id, "phoneA-202");
        // A day removed after the upgrade leaves its record, in the table the upgrade added.
        store.set_mood(day("2026-03-02"), Mood::C, 5).unwrap();
        assert!(store.delete_day(day("2026-03-02"), 5).unwrap());
        assert_eq!(removed_days(&store), vec![("2026-03-02".to_owned(), 204)]);
        drop(store);
        // Opening it again changes nothing more.
        let store = Store::open(&path).unwrap();
        assert_eq!(store.count().unwrap(), 1);
        assert!(
            store
                .habits_for(day("2026-03-01"))
                .unwrap()
                .iter()
                .any(|h| h.habit == Habit::Workout && h.checked)
        );
    }

    #[derive(Debug, Clone)]
    enum Op {
        Mood(u32, Mood),
        Note(u32, String),
        Delete(u32),
        Check(u32, Habit, bool),
        Track(Habit, bool),
        Reopen,
    }

    fn op() -> impl Strategy<Value = Op> {
        let mood = prop::sample::select(Mood::ALL.to_vec());
        prop_oneof![
            4 => (1u32..=3, mood).prop_map(|(d, m)| Op::Mood(d, m)),
            3 => (1u32..=3, "[a-c ]{0,6}").prop_map(|(d, n)| Op::Note(d, n)),
            1 => (1u32..=3).prop_map(Op::Delete),
            3 => (1u32..=3, prop::sample::select(Habit::ALL[..3].to_vec()), any::<bool>()).prop_map(|(d, h, on)| Op::Check(d, h, on)),
            1 => (prop::sample::select(Habit::ALL[..3].to_vec()), any::<bool>()).prop_map(|(h, on)| Op::Track(h, on)),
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
            let mut checks: BTreeMap<(u32, Habit), bool> = BTreeMap::new();
            let mut hidden: BTreeMap<Habit, bool> = BTreeMap::new();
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
                        let removed = store.delete_day(Day::from_ymd(2026, 3, d).unwrap(), wall_ms).unwrap();
                        prop_assert_eq!(removed, model.remove(&d).is_some());
                        if removed {
                            prop_assert!(store.change_clock().unwrap().last_ms() > newest);
                            newest = store.change_clock().unwrap().last_ms();
                        }
                    }
                    Op::Check(d, habit, on) => {
                        let changed = store.set_habit_checked(Day::from_ymd(2026, 3, d).unwrap(), habit, on, wall_ms).unwrap();
                        prop_assert_eq!(changed, checks.get(&(d, habit)).copied().unwrap_or(false) != on);
                        checks.insert((d, habit), on);
                        if changed {
                            prop_assert!(store.change_clock().unwrap().last_ms() > newest);
                            newest = store.change_clock().unwrap().last_ms();
                        }
                    }
                    Op::Track(habit, on) => {
                        let changed = store.set_habit_tracked(habit, on, wall_ms).unwrap();
                        prop_assert_eq!(changed, !hidden.get(&habit).copied().unwrap_or(false) != on);
                        hidden.insert(habit, !on);
                        if changed {
                            newest = store.change_clock().unwrap().last_ms();
                        }
                    }
                    Op::Reopen => {
                        drop(store);
                        store = Store::open(&path).unwrap();
                    }
                }
                // Habits: every day shows each habit as last left, and deleting a day's mood leaves them.
                for d in 1u32..=3 {
                    for state in store.habits_for(Day::from_ymd(2026, 3, d).unwrap()).unwrap() {
                        prop_assert_eq!(state.checked, checks.get(&(d, state.habit)).copied().unwrap_or(false), "day {} {:?}", d, state.habit);
                        prop_assert_eq!(state.tracked, !hidden.get(&state.habit).copied().unwrap_or(false), "{:?}", state.habit);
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
                // A day that is live after a removal was graded after it: nothing from before a
                // removal is ever live.
                let older: i64 = store
                    .conn
                    .query_row(
                        "SELECT count(*) FROM removed_days r JOIN mood_entries m ON m.date = r.date
                         WHERE m.mood_at_ms <= r.removed_at_ms OR (m.note_at_ms <> 0 AND m.note_at_ms <= r.removed_at_ms)",
                        [],
                        |r| r.get(0),
                    )
                    .unwrap();
                prop_assert_eq!(older, 0);
            }
        }
    }
}

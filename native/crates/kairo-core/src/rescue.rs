use std::fs;
use std::path::{Path, PathBuf};
use std::time::SystemTime;

use rusqlite::ErrorCode;

use crate::{CoreError, Day, Store};

/// Opening a store whose file was damaged.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Opened {
    /// The file was sound, or new.
    AsKept,
    /// The file was damaged or missing. The copy made at this time took its place, and the damaged
    /// file was set aside beside it.
    FromCopy(SystemTime),
}

/// `name.db` keeps its copy at `name.db-copy`.
pub(crate) fn beside(path: &Path, end: &str) -> PathBuf {
    let mut name = path.as_os_str().to_owned();
    name.push(end);
    PathBuf::from(name)
}

fn is_damage(err: &CoreError) -> bool {
    matches!(
        err,
        CoreError::Storage(rusqlite::Error::SqliteFailure(inner, _))
            if matches!(inner.code, ErrorCode::DatabaseCorrupt | ErrorCode::NotADatabase)
    )
}

fn no_kairo(why: &str) -> CoreError {
    CoreError::Storage(rusqlite::Error::SqliteFailure(
        rusqlite::ffi::Error::new(rusqlite::ffi::SQLITE_NOTADB),
        Some(why.to_owned()),
    ))
}

fn files(err: std::io::Error) -> CoreError {
    CoreError::files(&err)
}

fn remove(path: &Path) -> Result<(), CoreError> {
    match fs::remove_file(path) {
        Err(err) if err.kind() != std::io::ErrorKind::NotFound => Err(files(err)),
        _ => Ok(()),
    }
}

impl Store {
    /// Opens the file, and when it is damaged puts the last copy in its place. With no sound copy
    /// the error is the damage itself and no file has been touched. Any other error, a newer
    /// Kairo's file or a locked phone, is not damage and is returned as it is.
    pub fn open_or_rescue(path: &Path) -> Result<(Store, Opened), CoreError> {
        let copy = beside(path, "-copy");
        let log_kept = Store::set_log_aside(path)?;
        let damage = if Store::emptied(path) {
            no_kairo("the file holds no Kairo, and something beside it says there was one")
        } else {
            match Store::open(path).and_then(|store| store.sound().map(|()| store)) {
                Ok(store) => {
                    // The log alone held every page, and SQLite read them from it.
                    if log_kept {
                        remove(&beside(path, "-damaged-wal"))?;
                    }
                    return Ok((store, Opened::AsKept));
                }
                Err(err) if is_damage(&err) => err,
                Err(err) => return Err(err),
            }
        };
        let Ok(made) = Store::usable_copy(&copy) else {
            return Err(damage);
        };
        match Store::put_copy_in_place(path, !log_kept, damage) {
            Ok(()) => Ok((Store::open(path)?, Opened::FromCopy(made))),
            Err(err) => {
                // What was begun would sit in the last room a full phone has.
                Store::forget_coming(path)?;
                Err(err)
            }
        }
    }

    /// Puts the copy where the damaged file is, which is set aside. In this order a kill at any point
    /// leaves the damaged file or the whole copy at `path`, never nothing: the next open then rescues
    /// again or finds a sound file. `damage` is the error when the copy is no Kairo.
    fn put_copy_in_place(path: &Path, keep_log: bool, damage: CoreError) -> Result<(), CoreError> {
        let coming = beside(path, "-coming");
        Store::forget_coming(path)?;
        fs::copy(beside(path, "-copy"), &coming).map_err(files)?;
        // Opened and read as a Kairo before it takes anything's place. A copy that is none is refused
        // with the damaged file still where it was.
        match Store::open(&coming).and_then(Store::read_whole_and_close) {
            Ok(()) => {}
            Err(CoreError::NoSpace) => return Err(CoreError::NoSpace),
            Err(_) => return Err(damage),
        }
        fs::File::open(&coming)
            .and_then(|file| file.sync_all())
            .map_err(files)?;
        if path.exists() {
            Store::set_aside(path, "", "-damaged")?;
        }
        if keep_log && beside(path, "-wal").exists() {
            Store::set_aside(path, "-wal", "-damaged-wal")?;
        }
        // The damaged file's log must not be replayed into the copy.
        remove(&beside(path, "-wal"))?;
        remove(&beside(path, "-shm"))?;
        fs::rename(&coming, path).map_err(files)
    }

    /// Keeps a copy of the file at `path` + `from` as `path` + `to`: whole, or not at all, with what was
    /// there before still there.
    fn set_aside(path: &Path, from: &str, to: &str) -> Result<(), CoreError> {
        let aside = beside(path, "-coming-aside");
        fs::copy(beside(path, from), &aside)
            .and_then(|_| fs::rename(&aside, beside(path, to)))
            .map_err(|err| {
                let _ = fs::remove_file(&aside);
                files(err)
            })
    }

    /// Keeps the log of a file that no longer starts as a database does, before SQLite opens it: what
    /// changed since the last copy may be nowhere else, and SQLite removes the log as it finds the
    /// damage. A sound file costs a read of sixteen bytes. True when a log was set aside.
    fn set_log_aside(path: &Path) -> Result<bool, CoreError> {
        use std::io::Read;
        let mut start = Vec::new();
        if let Ok(file) = fs::File::open(path) {
            file.take(16).read_to_end(&mut start).map_err(files)?;
        }
        let log = beside(path, "-wal");
        if start == b"SQLite format 3\0" || !fs::metadata(&log).is_ok_and(|about| about.len() > 0) {
            return Ok(false);
        }
        Store::set_aside(path, "-wal", "-damaged-wal")?;
        Ok(true)
    }

    /// True when the file is gone or holds no Kairo and something beside it says there was one. SQLite
    /// opens such a file as new and calls it whole. With nothing beside it, it is a new Kairo.
    /// Asked before SQLite opens the file for writing, which removes the log of a file of no bytes.
    fn emptied(path: &Path) -> bool {
        let bytes = |path: &Path| fs::metadata(path).map_or(0, |about| about.len());
        // True only for a whole database with no Kairo in it. One that cannot be read is not that.
        let blank = |path: &Path| {
            rusqlite::Connection::open_with_flags(path, rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY)
                .and_then(|conn| conn.query_row("PRAGMA user_version", [], |row| row.get::<_, i64>(0)))
                .is_ok_and(|schema| schema < 1)
        };
        let copy = beside(path, "-copy");
        let was_one = || copy.exists() && !blank(&copy);
        if bytes(path) == 0 {
            return was_one() || bytes(&beside(path, "-wal")) > 0;
        }
        blank(path) && was_one()
    }

    /// Reads every part a screen reads, then folds the log away, so the file stands alone.
    fn read_whole_and_close(self) -> Result<(), CoreError> {
        self.sound()?;
        self.journal(None, u32::MAX)?;
        self.goals_record()?;
        self.export(1)?;
        for table in ["removed_days", "habit_checks", "reminders", "goal_progress"] {
            let mut dates = self.conn.prepare(&format!("SELECT DISTINCT date FROM {table}"))?;
            let mut dates = dates.query([])?;
            while let Some(row) = dates.next()? {
                let date: String = row.get(0)?;
                Day::parse(&date).map_err(|_| CoreError::Corrupt(date.clone()))?;
            }
        }
        self.conn
            .query_row("PRAGMA journal_mode = DELETE", [], |_| Ok(()))?;
        self.conn.close().map_err(|(_, err)| CoreError::Storage(err))
    }

    /// Removes what a rescue cut short left behind.
    fn forget_coming(path: &Path) -> Result<(), CoreError> {
        for end in [
            "-coming",
            "-coming-wal",
            "-coming-shm",
            "-coming-journal",
            "-coming-aside",
        ] {
            remove(&beside(path, end))?;
        }
        Ok(())
    }

    /// When the copy was made, if it can be opened and is sound.
    fn usable_copy(copy: &Path) -> Result<SystemTime, CoreError> {
        let made = fs::metadata(copy)
            .and_then(|about| about.modified())
            .map_err(files)?;
        // Read only: looking at the copy must not change it.
        let conn = rusqlite::Connection::open_with_flags(copy, rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY)?;
        Store::check(&conn)?;
        // An empty file is a database SQLite calls whole, and it holds nobody's days.
        let schema: i64 = conn.query_row("PRAGMA user_version", [], |row| row.get(0))?;
        if schema < 1 {
            return Err(no_kairo("the copy holds no Kairo"));
        }
        Ok(made)
    }

    /// Reads every page and says whether SQLite finds them whole.
    pub fn sound(&self) -> Result<(), CoreError> {
        Store::check(&self.conn)
    }

    fn check(conn: &rusqlite::Connection) -> Result<(), CoreError> {
        let said: String = conn.query_row("PRAGMA quick_check(1)", [], |row| row.get(0))?;
        if said == "ok" {
            return Ok(());
        }
        Err(CoreError::Storage(rusqlite::Error::SqliteFailure(
            rusqlite::ffi::Error::new(rusqlite::ffi::SQLITE_CORRUPT),
            Some(said),
        )))
    }

    /// Makes a whole copy of the store beside it, for `open_or_rescue`, unless the one there already
    /// holds everything. True when it made one. A damaged store is never copied over a sound copy,
    /// and the new copy is complete before it takes the old one's name.
    pub fn keep_copy(&mut self) -> Result<bool, CoreError> {
        if self.owes_folding {
            self.forget_old_pages();
        }
        let Some(path) = &self.path else { return Ok(false) };
        let copy = beside(path, "-copy");
        let changes = self.conn.total_changes();
        let fresh = match self.copied_at {
            Some(at) => at == changes && copy.exists(),
            // The first time since this store was opened, its count says nothing about what was
            // changed before a kill, so the copy itself is read and compared.
            None => self.same_as(&copy).unwrap_or(false),
        };
        if fresh {
            self.copied_at = Some(changes);
            return Ok(false);
        }
        self.sound()?;
        let coming = beside(path, "-copy-coming");
        remove(&coming)?;
        let made = self
            .conn
            .execute("VACUUM INTO ?1", [coming.to_string_lossy()])
            .map_err(CoreError::from)
            .and_then(|_| {
                fs::File::open(&coming)
                    .and_then(|file| file.sync_all())
                    .and_then(|()| fs::rename(&coming, copy))
                    .map_err(files)
            });
        if made.is_err() {
            // Half a copy would sit in the last room a full phone has, where the next note should go.
            remove(&coming)?;
        }
        made?;
        self.copied_at = Some(changes);
        Ok(true)
    }

    /// True when the copy is sound and holds what this store holds, row for row. A difference that is
    /// not one costs a copy; a missed one would leave the copy old, so anything unread is a difference.
    fn same_as(&self, copy: &Path) -> Result<bool, CoreError> {
        Store::usable_copy(copy)?;
        let copy = rusqlite::Connection::open_with_flags(copy, rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY)?;
        let tables = |conn: &rusqlite::Connection| -> Result<Vec<(String, String)>, rusqlite::Error> {
            conn.prepare("SELECT name, sql FROM sqlite_master WHERE type = 'table' ORDER BY name")?
                .query_map([], |row| Ok((row.get(0)?, row.get(1)?)))?
                .collect()
        };
        let mine = tables(&self.conn)?;
        if mine != tables(&copy)? {
            return Ok(false);
        }
        for (table, _) in mine {
            // Every table is WITHOUT ROWID, so both are read in the order of their keys.
            let all = format!("SELECT * FROM \"{table}\"");
            let (mut here, mut there) = (self.conn.prepare(&all)?, copy.prepare(&all)?);
            let columns = here.column_count();
            let (mut here, mut there) = (here.query([])?, there.query([])?);
            loop {
                match (here.next()?, there.next()?) {
                    (None, None) => break,
                    (Some(a), Some(b)) => {
                        for column in 0..columns {
                            if a.get_ref(column)? != b.get_ref(column)? {
                                return Ok(false);
                            }
                        }
                    }
                    _ => return Ok(false),
                }
            }
        }
        Ok(true)
    }

    /// Removes every other file that could still hold what the person is deleting.
    /// Called before the deletion is committed: cut short between the two, a deleted day is never
    /// left in a copy that could bring it back.
    pub(crate) fn forget_copies(path: Option<&Path>) -> Result<(), CoreError> {
        let Some(path) = path else { return Ok(()) };
        for end in ["-copy", "-copy-coming", "-damaged", "-damaged-wal"] {
            remove(&beside(path, end))?;
        }
        Store::forget_coming(path)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{Day, Mood};

    fn day(n: u32) -> Day {
        Day::from_ymd(2026, 1 + n / 28, 1 + n % 28).unwrap()
    }

    /// A year of days with a copy made after 200 of them, and the file closed.
    fn kept(path: &Path) {
        let mut store = Store::open(path).unwrap();
        for n in 0..300 {
            store.set_mood(day(n), Mood::B, i64::from(n)).unwrap();
            store
                .set_note(day(n), &format!("note {n} {}", "x".repeat(200)), i64::from(n))
                .unwrap();
            if n == 199 {
                store.keep_copy().unwrap();
            }
        }
    }

    fn damage(path: &Path, from: usize) {
        let mut bytes = fs::read(path).unwrap();
        for byte in bytes.iter_mut().skip(from).take(9_000) {
            *byte = 0x5a;
        }
        fs::write(path, bytes).unwrap();
    }

    #[test]
    fn a_copy_is_made_again_only_when_something_changed() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("kairo.db");
        let mut store = Store::open(&path).unwrap();
        assert!(store.keep_copy().unwrap(), "there was none");
        assert!(!store.keep_copy().unwrap());
        store.set_mood(day(0), Mood::A, 1).unwrap();
        assert!(store.keep_copy().unwrap(), "a mood is not in the copy");
        store.delete_day(day(0), 2).unwrap();
        assert!(
            !beside(&path, "-copy").exists(),
            "the copy still held a deleted day"
        );
        assert!(store.keep_copy().unwrap());
        drop(store);
        assert!(
            !Store::open(&path).unwrap().keep_copy().unwrap(),
            "a launch with nothing new copied again"
        );
    }

    #[test]
    fn a_sound_file_opens_as_it_is() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("kairo.db");
        assert_eq!(
            Store::open_or_rescue(&path).unwrap().1,
            Opened::AsKept,
            "a new file"
        );
        kept(&path);
        let (store, opened) = Store::open_or_rescue(&path).unwrap();
        assert_eq!(opened, Opened::AsKept);
        assert!(store.entry(day(299)).unwrap().is_some());
    }

    /// Damage at the start, where SQLite sees it at once, and in the middle, where only reading the
    /// page shows it.
    #[test]
    fn a_damaged_file_comes_back_from_its_copy_and_is_set_aside() {
        for from in [0, 20_000] {
            let dir = tempfile::tempdir().unwrap();
            let path = dir.path().join("kairo.db");
            kept(&path);
            damage(&path, from);
            let broken = fs::read(&path).unwrap();
            let (mut store, opened) = Store::open_or_rescue(&path).unwrap();
            assert!(
                matches!(opened, Opened::FromCopy(_)),
                "damage at {from} went unseen"
            );
            assert!(store.entry(day(199)).unwrap().is_some());
            assert!(store.entry(day(200)).unwrap().is_none(), "from after the copy");
            assert_eq!(fs::read(beside(&path, "-damaged")).unwrap(), broken);
            store.set_mood(day(200), Mood::A, 9_000).unwrap();
            drop(store);
            assert_eq!(
                Store::open_or_rescue(&path).unwrap().1,
                Opened::AsKept,
                "rescued once is enough"
            );
        }
    }

    /// The app as it is killed: the store is never closed, so its newest changes are still in the
    /// write-ahead log. The main file is then ruined. Whatever SQLite makes of that, the days must
    /// be there afterwards, and never an empty store opened as if nothing had happened.
    #[test]
    fn a_file_ruined_under_a_live_log_still_gives_the_days() {
        for ruin in ["short", "long"] {
            let dir = tempfile::tempdir().unwrap();
            let path = dir.path().join("kairo.db");
            let mut store = Store::open(&path).unwrap();
            store.set_mood(day(1), Mood::B, 1).unwrap();
            store.keep_copy().unwrap();
            store.set_mood(day(2), Mood::A, 2).unwrap();
            // Killed: no close, so no checkpoint.
            std::mem::forget(store);
            let size = fs::metadata(&path).unwrap().len() as usize;
            fs::write(
                &path,
                if ruin == "short" {
                    b"ruined".to_vec()
                } else {
                    vec![0x5a; size.max(8192)]
                },
            )
            .unwrap();
            let (store, opened) = Store::open_or_rescue(&path).unwrap();
            assert!(
                store.entry(day(1)).unwrap().is_some(),
                "{ruin}: the days are gone, and it opened {opened:?}"
            );
        }
    }

    /// Damage in the middle of the file with changes still in the log. They came after the copy and
    /// may be nowhere else, so they stay in what is set aside: folded into the damaged file as SQLite
    /// closed it, or in its log.
    #[test]
    fn what_came_after_the_copy_stays_beside_a_damaged_file() {
        let dir = tempfile::tempdir().unwrap();
        let (path, killed) = (dir.path().join("a.db"), dir.path().join("kairo.db"));
        kept(&path);
        let mut store = Store::open(&path).unwrap();
        store.set_mood(day(0), Mood::A, 90_000).unwrap();
        store.set_note(day(0), "after the copy", 90_001).unwrap();
        // As a kill leaves them, under a name SQLite knows nothing of in this process.
        for end in ["", "-wal", "-copy"] {
            fs::copy(beside(&path, end), beside(&killed, end)).unwrap();
        }
        damage(&killed, 20_000);
        let (_, opened) = Store::open_or_rescue(&killed).unwrap();
        assert!(matches!(opened, Opened::FromCopy(_)));
        let found = ["-damaged", "-damaged-wal"].iter().any(|end| {
            fs::read(beside(&killed, end))
                .is_ok_and(|bytes| bytes.windows(14).any(|at| at == b"after the copy"))
        });
        assert!(found, "the newest note is on the phone nowhere");
    }

    /// Small damage anywhere in the copy: what comes back is a store SQLite finds whole, or nothing does.
    #[test]
    fn a_copy_damaged_a_little_anywhere_never_takes_the_place() {
        let dir = tempfile::tempdir().unwrap();
        let sound = dir.path().join("kairo.db");
        kept(&sound);
        let copy = fs::read(beside(&sound, "-copy")).unwrap();
        let (mut refused, mut whole) = (0, 0);
        for (n, at) in (100..copy.len() - 60).step_by(1_000).enumerate() {
            let path = dir.path().join(format!("{n}.db"));
            fs::write(&path, vec![0x5a; 9_000]).unwrap();
            let mut bytes = copy.clone();
            bytes[at..at + 60].fill(0x5a);
            fs::write(beside(&path, "-copy"), bytes).unwrap();
            match Store::open_or_rescue(&path) {
                Ok((store, _)) => {
                    store
                        .sound()
                        .unwrap_or_else(|err| panic!("damage at {at}: {err}"));
                    whole += 1;
                }
                Err(_) => refused += 1,
            }
        }
        assert!(refused > 5 && whole > 0, "{refused} refused, {whole} whole");
    }

    /// The first copy after a launch compares every column, the last of each table too.
    #[test]
    fn a_choice_changed_before_a_kill_is_in_the_next_copy() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("kairo.db");
        let choose = |goal| {
            let mut store = Store::open(&path).unwrap();
            store
                .set_steps_goal(crate::StepsGoal { shown: true, goal })
                .unwrap();
            store
        };
        choose(8_000).keep_copy().unwrap();
        drop(choose(9_000));
        assert!(
            Store::open(&path).unwrap().keep_copy().unwrap(),
            "the copy holds the old goal"
        );
    }

    #[test]
    fn a_missing_file_comes_back_from_its_copy() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("kairo.db");
        kept(&path);
        fs::remove_file(&path).unwrap();
        let (store, opened) = Store::open_or_rescue(&path).unwrap();
        assert!(matches!(opened, Opened::FromCopy(_)));
        assert!(store.entry(day(0)).unwrap().is_some());
    }

    #[test]
    fn damage_with_no_sound_copy_is_an_error_and_touches_nothing() {
        for copy_too in [false, true] {
            let dir = tempfile::tempdir().unwrap();
            let path = dir.path().join("kairo.db");
            kept(&path);
            if copy_too {
                damage(&beside(&path, "-copy"), 20_000);
            } else {
                fs::remove_file(beside(&path, "-copy")).unwrap();
            }
            damage(&path, 0);
            let before = fs::read(&path).unwrap();
            assert!(Store::open_or_rescue(&path).is_err());
            assert_eq!(fs::read(&path).unwrap(), before);
        }
    }

    /// An empty file is a database SQLite calls whole. Opening from it would swap a damaged year for
    /// no days at all and say they had come back.
    #[test]
    fn a_copy_that_holds_no_kairo_is_not_a_copy() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("kairo.db");
        kept(&path);
        fs::write(beside(&path, "-copy"), b"").unwrap();
        damage(&path, 0);
        let before = fs::read(&path).unwrap();
        assert!(Store::open_or_rescue(&path).is_err());
        assert_eq!(fs::read(&path).unwrap(), before);

        // With no store at all beside it, it is no reason to refuse a new Kairo either.
        let new = dir.path().join("new.db");
        fs::write(beside(&new, "-copy"), b"").unwrap();
        let (store, opened) = Store::open_or_rescue(&new).unwrap();
        assert_eq!(opened, Opened::AsKept);
        assert_eq!(store.count().unwrap(), 0);
    }

    /// A kill after a copy was written and before it took the old one's name leaves the written
    /// file there. SQLite will not write a copy over a file, so it has to go first.
    #[test]
    fn a_copy_left_unfinished_does_not_stop_the_next() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("kairo.db");
        kept(&path);
        fs::copy(beside(&path, "-copy"), beside(&path, "-copy-coming")).unwrap();
        {
            let mut store = Store::open(&path).unwrap();
            store.set_note(day(0), "after", 9_000).unwrap();
            assert!(store.keep_copy().unwrap());
        }
        assert!(!beside(&path, "-copy-coming").exists());
        damage(&path, 0);
        let (store, opened) = Store::open_or_rescue(&path).unwrap();
        assert!(matches!(opened, Opened::FromCopy(_)));
        assert_eq!(store.entry(day(0)).unwrap().unwrap().note, "after");
    }

    /// Clear All Data, or one day deleted, and then the store is damaged: nothing that was removed
    /// may come back. The copy, the file a rescue set aside and a copy half made all hold it.
    #[test]
    fn what_was_removed_cannot_come_back_from_a_copy() {
        for clear_everything in [true, false] {
            let dir = tempfile::tempdir().unwrap();
            let path = dir.path().join("kairo.db");
            kept(&path);
            // As an earlier rescue and a kill mid-copy would have left them.
            fs::copy(beside(&path, "-copy"), beside(&path, "-damaged")).unwrap();
            fs::copy(beside(&path, "-copy"), beside(&path, "-copy-coming")).unwrap();
            fs::copy(beside(&path, "-copy"), beside(&path, "-coming")).unwrap();
            {
                let mut store = Store::open(&path).unwrap();
                if clear_everything {
                    store.clear_all().unwrap();
                } else {
                    store.delete_day(day(0), 9_000).unwrap();
                }
            }
            for end in ["-copy", "-damaged", "-copy-coming", "-coming"] {
                assert!(!beside(&path, end).exists(), "{end} still holds what was removed");
            }
            damage(&path, 0);
            assert!(
                Store::open_or_rescue(&path).is_err(),
                "a damaged store came back with days after they were removed"
            );
        }
    }

    /// Killed after an edit and before the next copy: the next launch counts no change of its own,
    /// and must still see that the copy is from before the edit.
    #[test]
    fn a_change_made_before_a_kill_is_copied_at_the_next_launch() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("kairo.db");
        let mut store = Store::open(&path).unwrap();
        store.set_mood(day(0), Mood::B, 1).unwrap();
        store.keep_copy().unwrap();
        store.set_note(day(0), "after the copy", 2).unwrap();
        // Killed: no close.
        std::mem::forget(store);
        let mut next = Store::open_or_rescue(&path).unwrap().0;
        assert!(next.keep_copy().unwrap(), "the copy was taken for a fresh one");
        assert!(!next.keep_copy().unwrap(), "and then made again for nothing");
        drop(next);
        damage(&path, 0);
        let (store, _) = Store::open_or_rescue(&path).unwrap();
        assert_eq!(store.entry(day(0)).unwrap().unwrap().note, "after the copy");
    }

    /// A copy that is itself damaged is no copy, whether or not anything changed since.
    #[test]
    fn a_damaged_copy_is_made_again() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("kairo.db");
        kept(&path);
        assert!(Store::open(&path).unwrap().keep_copy().unwrap());
        damage(&beside(&path, "-copy"), 20_000);
        assert!(Store::open(&path).unwrap().keep_copy().unwrap());
        assert!(Store::usable_copy(&beside(&path, "-copy")).is_ok());
    }

    /// The copies go first and the day after them, so a kill between the two can leave a day still
    /// to be deleted and never a deleted day in a copy. Here a copy that will not go stands for the
    /// kill: the day must then still be there, and the person is told.
    #[test]
    fn nothing_is_deleted_while_a_copy_still_holds_it() {
        for clear_everything in [true, false] {
            let dir = tempfile::tempdir().unwrap();
            let path = dir.path().join("kairo.db");
            kept(&path);
            fs::create_dir(beside(&path, "-damaged")).unwrap();
            fs::write(beside(&path, "-damaged").join("held"), b"x").unwrap();
            let mut store = Store::open(&path).unwrap();
            let said = if clear_everything {
                store.clear_all()
            } else {
                store.delete_day(day(0), 9_000).map(|_| ())
            };
            assert!(said.is_err());
            assert!(
                store.entry(day(0)).unwrap().is_some(),
                "the day went and a copy of it stayed"
            );
        }
    }

    /// SQLite opens a file of no bytes as a new database, and says it is whole. With a copy of a
    /// Kairo beside it, it is what is left of that Kairo; opened as new, the copy was then replaced
    /// by one of nothing.
    #[test]
    fn a_file_cut_to_nothing_is_damage_and_not_a_new_kairo() {
        for left in ["nothing", "a database with no kairo in it"] {
            let dir = tempfile::tempdir().unwrap();
            let path = dir.path().join("kairo.db");
            kept(&path);
            for end in ["-wal", "-shm"] {
                let _ = fs::remove_file(beside(&path, end));
            }
            fs::write(&path, b"").unwrap();
            if left != "nothing" {
                rusqlite::Connection::open(&path)
                    .unwrap()
                    .execute_batch("CREATE TABLE cats (name)")
                    .unwrap();
            }
            let (mut store, opened) = Store::open_or_rescue(&path).unwrap();
            assert!(matches!(opened, Opened::FromCopy(_)), "{left}: opened as new");
            assert!(store.entry(day(199)).unwrap().is_some());
            store.keep_copy().unwrap();
            drop(store);
            damage(&path, 0);
            assert!(
                Store::open_or_rescue(&path)
                    .unwrap()
                    .0
                    .entry(day(0))
                    .unwrap()
                    .is_some()
            );
        }
        // With nothing beside it, a file of no bytes is a first launch cut short: a new Kairo.
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("new.db");
        fs::write(&path, b"").unwrap();
        assert_eq!(Store::open_or_rescue(&path).unwrap().1, Opened::AsKept);
        // A copy that cannot be read, or a log with something in it, says there was a Kairo here.
        for end in ["-copy", "-wal"] {
            let dir = tempfile::tempdir().unwrap();
            let path = dir.path().join("kairo.db");
            fs::write(&path, b"").unwrap();
            fs::write(beside(&path, end), vec![0x5a; 9_000]).unwrap();
            assert!(Store::open_or_rescue(&path).is_err(), "{end}: opened as new");
            assert_eq!(fs::read(beside(&path, end)).unwrap().len(), 9_000);
        }
    }

    /// A copy takes the damaged file's place only once it has been opened as a Kairo and read. Each
    /// of these is a sound database, and was put in place first and refused after.
    #[test]
    fn a_copy_that_is_no_kairo_never_takes_the_files_place() {
        for (what, sql) in [
            (
                "another app's, at our version",
                "CREATE TABLE cats (name); PRAGMA user_version = 7",
            ),
            (
                "another app's, at an old version",
                "CREATE TABLE cats (name); PRAGMA user_version = 3",
            ),
            (
                "a newer Kairo's",
                "CREATE TABLE cats (name); PRAGMA user_version = 99",
            ),
            ("a Kairo without its own notes", "DROP TABLE kairo_meta"),
            (
                "a Kairo with a day that is none",
                "UPDATE mood_entries SET date = '2026-02-31' WHERE date = '2026-01-01'",
            ),
            (
                "a Kairo with a reminder on no day",
                "INSERT INTO reminders (id, date, title, done, created_at_ms, title_at_ms, done_at_ms) VALUES ('r', '2026-02-31', 't', 0, 1, 1, 1)",
            ),
        ] {
            let dir = tempfile::tempdir().unwrap();
            let path = dir.path().join("kairo.db");
            kept(&path);
            let copy = beside(&path, "-copy");
            if sql.starts_with("CREATE") {
                fs::remove_file(&copy).unwrap();
            }
            rusqlite::Connection::open(&copy)
                .unwrap()
                .execute_batch(sql)
                .unwrap();
            damage(&path, 0);
            let (before, copied) = (fs::read(&path).unwrap(), fs::read(&copy).unwrap());
            assert!(Store::open_or_rescue(&path).is_err(), "{what} was opened");
            assert_eq!(fs::read(&path).unwrap(), before, "{what} took the file's place");
            assert_eq!(fs::read(&copy).unwrap(), copied, "{what} was changed");
        }
    }

    /// A copy from before an update is brought up to date on its way in.
    #[test]
    fn a_copy_of_an_older_kairo_is_brought_up_to_date() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("kairo.db");
        kept(&path);
        let copy = rusqlite::Connection::open(beside(&path, "-copy")).unwrap();
        copy.execute_batch("DROP TABLE goal_progress; DROP TABLE goals; PRAGMA user_version = 6")
            .unwrap();
        drop(copy);
        damage(&path, 0);
        let (store, _) = Store::open_or_rescue(&path).unwrap();
        assert!(store.entry(day(199)).unwrap().is_some());
        assert!(!beside(&path, "-coming").exists());
    }

    /// Something else reading the file holds the log open, and what was deleted stays in it. The next
    /// copy finishes the job.
    #[test]
    fn deleted_words_leave_the_log_once_nothing_reads_it() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("kairo.db");
        let mut store = Store::open(&path).unwrap();
        store.set_mood(day(0), Mood::B, 1).unwrap();
        store.set_note(day(0), "secretmarker", 2).unwrap();
        let reader = rusqlite::Connection::open(&path).unwrap();
        reader.execute_batch("BEGIN; SELECT * FROM mood_entries").unwrap();
        store.clear_all().unwrap();
        let held = |end: &str| {
            fs::read(beside(&path, end))
                .unwrap_or_default()
                .windows(12)
                .any(|word| word == b"secretmarker")
        };
        assert!(held("-wal"), "nothing was held back, so this shows nothing");
        reader.execute_batch("COMMIT").unwrap();
        store.keep_copy().unwrap();
        assert!(!held("-wal") && !held("") && !held("-copy"));
    }

    /// What changed since the last copy may be only in the log, so it is set aside with the file, and goes
    /// with it when a day is deleted.
    #[test]
    fn a_damaged_files_log_is_set_aside_with_it() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("kairo.db");
        kept(&path);
        fs::write(&path, vec![0x5a; 9_000]).unwrap();
        fs::write(beside(&path, "-wal"), b"the last hour").unwrap();
        let (mut store, _) = Store::open_or_rescue(&path).unwrap();
        assert_eq!(fs::read(beside(&path, "-damaged-wal")).unwrap(), b"the last hour");
        store.delete_day(day(0), 9_000).unwrap();
        assert!(!beside(&path, "-damaged-wal").exists());
    }

    /// A newer Kairo's file is whole. Going back to a copy would throw its days away.
    #[test]
    fn a_newer_kairos_file_is_not_damage() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("kairo.db");
        kept(&path);
        rusqlite::Connection::open(&path)
            .unwrap()
            .pragma_update(None, "user_version", 999)
            .unwrap();
        assert!(matches!(
            Store::open_or_rescue(&path),
            Err(CoreError::NewerSchema { .. })
        ));
        assert!(!beside(&path, "-damaged").exists());
    }

    /// One damaged stretch at every few pages, in zeros and in noise: whenever a copy is made, it is
    /// of a store with nothing wrong.
    #[test]
    fn a_damaged_store_is_never_copied_over_a_sound_copy() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("kairo.db");
        kept(&path);
        let whole = fs::read(&path).unwrap();
        let before = fs::read(beside(&path, "-copy")).unwrap();
        let mut refused = 0;
        for at in (0..whole.len()).step_by(3_000) {
            for fill in [0, 0x5a] {
                let mut bytes = whole.clone();
                bytes.iter_mut().skip(at).take(600).for_each(|byte| *byte = fill);
                fs::write(&path, bytes).unwrap();
                fs::write(beside(&path, "-copy"), &before).unwrap();
                let Ok(mut store) = Store::open(&path) else {
                    continue;
                };
                let sound = store.sound().is_ok();
                store.copied_at = None;
                if store.keep_copy().is_ok() {
                    assert!(sound, "a store damaged at {at} was copied");
                } else {
                    refused += 1;
                    assert_eq!(fs::read(beside(&path, "-copy")).unwrap(), before);
                }
            }
        }
        assert!(refused > 10, "only {refused} damaged stores were met");
    }

    /// A kill between any two steps of a rescue leaves the days there for the next open.
    #[test]
    fn a_rescue_cut_short_is_finished_by_the_next_open() {
        for steps in 1..=4 {
            let dir = tempfile::tempdir().unwrap();
            let path = dir.path().join("kairo.db");
            kept(&path);
            damage(&path, 0);
            let copy = beside(&path, "-copy");
            fs::copy(&copy, beside(&path, "-coming")).unwrap();
            if steps >= 2 {
                fs::copy(&path, beside(&path, "-damaged")).unwrap();
            }
            if steps >= 3 {
                let _ = fs::remove_file(beside(&path, "-wal"));
                let _ = fs::remove_file(beside(&path, "-shm"));
            }
            if steps >= 4 {
                fs::rename(beside(&path, "-coming"), &path).unwrap();
            }
            let (store, _) = Store::open_or_rescue(&path).unwrap();
            assert!(
                store.entry(day(199)).unwrap().is_some(),
                "cut short after step {steps}"
            );
        }
    }
}

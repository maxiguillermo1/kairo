use std::fs;
use std::path::{Path, PathBuf};
use std::time::SystemTime;

use rusqlite::ErrorCode;

use crate::{CoreError, Store};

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
        let damage = if !path.exists() && Store::usable_copy(&copy).is_ok() {
            None
        } else {
            match Store::open(path).and_then(|store| store.sound().map(|()| store)) {
                Ok(store) => return Ok((store, Opened::AsKept)),
                Err(err) if is_damage(&err) => Some(err),
                Err(err) => return Err(err),
            }
        };
        let made = match Store::usable_copy(&copy) {
            Ok(made) => made,
            Err(err) => return Err(damage.unwrap_or(err)),
        };
        // In this order a kill at any point leaves the damaged file or the whole copy at `path`,
        // never nothing: the next open then rescues again or finds a sound file.
        let coming = beside(path, "-coming");
        fs::copy(&copy, &coming).map_err(files)?;
        fs::File::open(&coming)
            .and_then(|file| file.sync_all())
            .map_err(files)?;
        if path.exists() {
            fs::copy(path, beside(path, "-damaged")).map_err(files)?;
        }
        // The damaged file's log must not be replayed into the copy.
        remove(&beside(path, "-wal"))?;
        remove(&beside(path, "-shm"))?;
        fs::rename(&coming, path).map_err(files)?;
        Ok((Store::open(path)?, Opened::FromCopy(made)))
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
            return Err(CoreError::Storage(rusqlite::Error::SqliteFailure(
                rusqlite::ffi::Error::new(rusqlite::ffi::SQLITE_NOTADB),
                Some("the copy holds no Kairo".to_owned()),
            )));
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
        self.conn.execute("VACUUM INTO ?1", [coming.to_string_lossy()])?;
        fs::File::open(&coming)
            .and_then(|file| file.sync_all())
            .map_err(files)?;
        fs::rename(&coming, copy).map_err(files)?;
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
        for end in ["-copy", "-copy-coming", "-coming", "-damaged"] {
            remove(&beside(path, end))?;
        }
        Ok(())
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
            {
                let mut store = Store::open(&path).unwrap();
                if clear_everything {
                    store.clear_all().unwrap();
                } else {
                    store.delete_day(day(0), 9_000).unwrap();
                }
            }
            for end in ["-copy", "-damaged", "-copy-coming"] {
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

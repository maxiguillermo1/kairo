//! Photos on calendar days, kept on this phone only (`docs/DECISIONS.md` § 24). A day can have
//! several.
//!
//! The files are the store: `<folder>/<YYYY-MM-DD>.<stamp>.jpg`, a day's photos in stamp order. A
//! new photo is copied to a `.part` name, checked, and renamed, so a kill at any point leaves the
//! day's photos as they were or with the new one added. The next open sweeps half-written files.
//! Nothing here is synced, exported or sent anywhere.

use std::collections::BTreeMap;
use std::fs;
use std::io;
use std::path::{Path, PathBuf};

use crate::{CoreError, Day};

/// The folder of day photos, with each day's files known.
pub struct PhotoStore {
    folder: PathBuf,
    /// day → the stamps of its files, oldest first.
    shown: BTreeMap<Day, Vec<u64>>,
    /// day → the latest stamp on a list of photos to remove. A new photo is named after it.
    owed: BTreeMap<Day, u64>,
}

/// `(day, stamp)` for a day photo's file name, or none for any other file.
fn parse_name(name: &str) -> Option<(Day, u64)> {
    let rest = name.strip_suffix(".jpg")?;
    let (day, stamp) = rest.split_once('.')?;
    // Only a name `file_name` writes: digits with no leading zero, within u64. A name read more
    // loosely than it is written is a photo that shows once and is gone after the next open.
    let parsed: u64 = stamp.parse().ok()?;
    if parsed.to_string() != stamp {
        return None;
    }
    Some((Day::parse(day).ok()?, parsed))
}

fn is_part(name: &str) -> bool {
    name.strip_suffix(".part")
        .is_some_and(|rest| parse_name(rest).is_some())
}

fn storage(err: io::Error) -> CoreError {
    CoreError::files(&err)
}

impl PhotoStore {
    /// Opens the folder, making it when it is not there, and sweeps half-written files.
    pub fn open(folder: &Path) -> Result<PhotoStore, CoreError> {
        fs::create_dir_all(folder).map_err(storage)?;
        let mut shown: BTreeMap<Day, Vec<u64>> = BTreeMap::new();
        let mut leftovers = Vec::new();
        for entry in fs::read_dir(folder).map_err(storage)? {
            let name = entry.map_err(storage)?.file_name();
            let Some(name) = name.to_str() else { continue };
            if is_part(name) {
                leftovers.push(name.to_owned());
            } else if let Some((day, stamp)) = parse_name(name) {
                shown.entry(day).or_default().push(stamp);
            }
        }
        for stamps in shown.values_mut() {
            stamps.sort_unstable();
        }
        for name in leftovers {
            // Left for the next open if it cannot go now.
            let _ = fs::remove_file(folder.join(name));
        }
        Ok(PhotoStore {
            folder: folder.to_owned(),
            shown,
            owed: BTreeMap::new(),
        })
    }

    /// These photos are on a list to remove, which may be read again at a later open. No photo added
    /// from here on takes one of their names, whatever the phone's clock says.
    pub fn never_reuse(&mut self, names: &[String]) {
        for (day, stamp) in names.iter().filter_map(|name| parse_name(name)) {
            let latest = self.owed.entry(day).or_default();
            *latest = stamp.max(*latest);
        }
    }

    /// The day's photo files, oldest first.
    pub fn photos(&self, day: Day) -> Vec<PathBuf> {
        self.shown.get(&day).map_or_else(Vec::new, |stamps| {
            stamps
                .iter()
                .map(|stamp| self.folder.join(file_name(day, *stamp)))
                .collect()
        })
    }

    /// The day's newest photo file, or none.
    pub fn photo(&self, day: Day) -> Option<PathBuf> {
        self.photos(day).pop()
    }

    /// Every day that has a photo, oldest first.
    pub fn days(&self) -> Vec<Day> {
        self.shown.keys().copied().collect()
    }

    /// Copies the file at `source` in as one more photo for the day, after the ones it has.
    pub fn add_photo(&mut self, day: Day, source: &Path, wall_ms: i64) -> Result<PathBuf, CoreError> {
        let last = self
            .shown
            .get(&day)
            .and_then(|stamps| stamps.last().copied())
            .max(self.owed.get(&day).copied());
        // Later than the day's newest file even when the clock went back, so the order holds.
        let stamp = u64::try_from(wall_ms)
            .unwrap_or(0)
            .max(last.map_or(0, |held| held + 1));
        let name = file_name(day, stamp);
        let part = self.folder.join(format!("{name}.part"));
        let copied = fs::copy(source, &part).map_err(storage).and_then(|bytes| {
            if bytes == 0 {
                Err(CoreError::Files("the picked photo is empty".to_owned()))
            } else {
                Ok(())
            }
        });
        let placed = copied.and_then(|()| fs::rename(&part, self.folder.join(&name)).map_err(storage));
        if let Err(err) = placed {
            let _ = fs::remove_file(&part);
            return Err(err);
        }
        self.shown.entry(day).or_default().push(stamp);
        Ok(self.folder.join(name))
    }

    /// Copies the file at `source` in as the day's only photo: the new one is in place before
    /// the others go.
    pub fn set_photo(&mut self, day: Day, source: &Path, wall_ms: i64) -> Result<PathBuf, CoreError> {
        let before = self.shown.get(&day).cloned().unwrap_or_default();
        let kept = self.add_photo(day, source, wall_ms)?;
        for stamp in before {
            self.forget(day, stamp)?;
        }
        Ok(kept)
    }

    /// Removes the one photo of the day kept at `path`. False when the day has no such photo.
    pub fn remove_one(&mut self, day: Day, path: &Path) -> Result<bool, CoreError> {
        let named = path
            .file_name()
            .and_then(|name| name.to_str())
            .and_then(parse_name);
        let Some((named_day, stamp)) = named else {
            return Ok(false);
        };
        let held = self.shown.get(&day).is_some_and(|stamps| stamps.contains(&stamp));
        if named_day != day || !held || path.parent() != Some(self.folder.as_path()) {
            return Ok(false);
        }
        self.forget(day, stamp)?;
        Ok(true)
    }

    /// Removes every photo of the day. True when there was one.
    pub fn remove_photo(&mut self, day: Day) -> Result<bool, CoreError> {
        let stamps = self.shown.get(&day).cloned().unwrap_or_default();
        for stamp in &stamps {
            self.forget(day, *stamp)?;
        }
        Ok(!stamps.is_empty())
    }

    fn forget(&mut self, day: Day, stamp: u64) -> Result<(), CoreError> {
        match fs::remove_file(self.folder.join(file_name(day, stamp))) {
            Ok(()) => {}
            Err(err) if err.kind() == io::ErrorKind::NotFound => {}
            Err(err) => return Err(storage(err)),
        }
        if let Some(stamps) = self.shown.get_mut(&day) {
            stamps.retain(|held| *held != stamp);
            if stamps.is_empty() {
                self.shown.remove(&day);
            }
        }
        Ok(())
    }

    /// The names of every day's photo files in the folder now, half-written ones among them.
    pub fn names(&self) -> Result<Vec<String>, CoreError> {
        let mut names = Vec::new();
        for entry in fs::read_dir(&self.folder).map_err(storage)? {
            if let Some(name) = entry.map_err(storage)?.file_name().to_str()
                && (is_part(name) || parse_name(name).is_some())
            {
                names.push(name.to_owned());
            }
        }
        Ok(names)
    }

    /// Removes these photos, going on past one that will not go. Any other file in the folder, and any
    /// name that is not a photo's, stays.
    pub fn remove_named(&mut self, names: &[String]) -> Result<(), CoreError> {
        let mut failed = None;
        for name in names {
            let gone = match parse_name(name) {
                Some((day, stamp)) => self.forget(day, stamp),
                None if is_part(name) => match fs::remove_file(self.folder.join(name)) {
                    Err(err) if err.kind() != io::ErrorKind::NotFound => Err(storage(err)),
                    _ => Ok(()),
                },
                None => Ok(()),
            };
            failed = failed.or(gone.err());
        }
        failed.map_or(Ok(()), Err)
    }

    /// Removes every day's photo. Other files in the folder stay.
    pub fn clear(&mut self) -> Result<(), CoreError> {
        let names = self.names()?;
        self.remove_named(&names)
    }
}

fn file_name(day: Day, stamp: u64) -> String {
    format!("{}.{stamp}.jpg", day.key())
}

#[cfg(test)]
mod tests {
    use super::*;

    struct Fixture {
        dir: tempfile::TempDir,
    }

    impl Fixture {
        fn new() -> Fixture {
            let dir = tempfile::tempdir().unwrap();
            fs::write(dir.path().join("a.jpg"), b"AAAA").unwrap();
            fs::write(dir.path().join("b.jpg"), b"BBBBBB").unwrap();
            fs::write(dir.path().join("empty.jpg"), b"").unwrap();
            Fixture { dir }
        }
        fn picked(&self, name: &str) -> PathBuf {
            self.dir.path().join(name)
        }
        fn folder(&self) -> PathBuf {
            self.dir.path().join("day-photos")
        }
        fn open(&self) -> PhotoStore {
            PhotoStore::open(&self.folder()).unwrap()
        }
        fn names(&self) -> Vec<String> {
            let mut names: Vec<String> = fs::read_dir(self.folder())
                .unwrap()
                .map(|e| e.unwrap().file_name().to_string_lossy().into_owned())
                .collect();
            names.sort();
            names
        }
    }

    fn day(key: &str) -> Day {
        Day::parse(key).unwrap()
    }

    #[test]
    fn a_days_photo_is_the_copy_kept_here_and_is_there_after_reopening() {
        let f = Fixture::new();
        let mut store = f.open();
        let d = day("2026-03-01");
        assert_eq!(store.photo(d), None);
        let saved = store.set_photo(d, &f.picked("a.jpg"), 1_000).unwrap();
        assert_eq!(saved, f.folder().join("2026-03-01.1000.jpg"));
        fs::remove_file(f.picked("a.jpg")).unwrap();
        assert_eq!(fs::read(&saved).unwrap(), b"AAAA");
        let reopened = f.open();
        assert_eq!(reopened.photo(d), Some(saved));
        assert_eq!(reopened.days(), [d]);
    }

    #[test]
    fn a_new_photo_replaces_the_old_at_a_new_name_even_when_the_clock_went_back() {
        let f = Fixture::new();
        let mut store = f.open();
        let d = day("2026-03-01");
        store.set_photo(d, &f.picked("a.jpg"), 5_000).unwrap();
        let second = store.set_photo(d, &f.picked("b.jpg"), 10).unwrap();
        assert_eq!(second, f.folder().join("2026-03-01.5001.jpg"));
        assert_eq!(f.names(), ["2026-03-01.5001.jpg"]);
        assert_eq!(fs::read(second).unwrap(), b"BBBBBB");
    }

    #[test]
    fn an_empty_or_missing_picked_file_keeps_the_photo_the_day_had() {
        let f = Fixture::new();
        let mut store = f.open();
        let d = day("2026-03-01");
        let first = store.set_photo(d, &f.picked("a.jpg"), 1_000).unwrap();
        assert!(store.set_photo(d, &f.picked("empty.jpg"), 2_000).is_err());
        assert!(store.set_photo(d, &f.picked("gone.jpg"), 3_000).is_err());
        assert_eq!(store.photo(d), Some(first));
        assert_eq!(f.names(), ["2026-03-01.1000.jpg"]);
    }

    #[test]
    fn removing_a_photo_leaves_other_days_alone() {
        let f = Fixture::new();
        let mut store = f.open();
        store
            .set_photo(day("2026-03-01"), &f.picked("a.jpg"), 1_000)
            .unwrap();
        store
            .set_photo(day("2026-03-02"), &f.picked("b.jpg"), 1_000)
            .unwrap();
        assert!(store.remove_photo(day("2026-03-01")).unwrap());
        assert!(!store.remove_photo(day("2026-03-01")).unwrap());
        assert_eq!(store.days(), [day("2026-03-02")]);
        assert_eq!(f.names(), ["2026-03-02.1000.jpg"]);
    }

    #[test]
    fn a_kill_during_a_write_leaves_the_old_photo_or_the_new_one_and_the_rest_is_swept() {
        let f = Fixture::new();
        let d = day("2026-03-01");
        f.open().set_photo(d, &f.picked("a.jpg"), 1_000).unwrap();
        // Killed between the copy and the rename.
        fs::write(f.folder().join("2026-03-01.2000.jpg.part"), b"BBB").unwrap();
        assert_eq!(f.open().photo(d), Some(f.folder().join("2026-03-01.1000.jpg")));
        assert_eq!(f.names(), ["2026-03-01.1000.jpg"]);
        // Killed after the rename of a replacing photo, before the old file was removed: both
        // are the person's photos, so both stay.
        fs::write(f.folder().join("2026-03-01.3000.jpg"), b"CCC").unwrap();
        assert_eq!(
            f.open().photos(d),
            [
                f.folder().join("2026-03-01.1000.jpg"),
                f.folder().join("2026-03-01.3000.jpg")
            ]
        );
    }

    #[test]
    fn a_day_keeps_several_photos_in_the_order_they_came_even_when_the_clock_went_back() {
        let f = Fixture::new();
        let mut store = f.open();
        let d = day("2026-03-01");
        let first = store.add_photo(d, &f.picked("a.jpg"), 5_000).unwrap();
        let second = store.add_photo(d, &f.picked("b.jpg"), 10).unwrap();
        let third = store.add_photo(d, &f.picked("a.jpg"), 9_000).unwrap();
        assert_eq!(second, f.folder().join("2026-03-01.5001.jpg"));
        assert_eq!(store.photos(d), [first.clone(), second.clone(), third.clone()]);
        assert_eq!(f.open().photos(d), [first.clone(), second.clone(), third.clone()]);
        assert_eq!(store.photo(d), Some(third.clone()));
        assert!(store.photos(day("2026-03-02")).is_empty());

        assert!(store.remove_one(d, &second).unwrap());
        assert!(!store.remove_one(d, &second).unwrap());
        assert_eq!(store.photos(d), [first.clone(), third.clone()]);
        assert_eq!(f.open().photos(d), [first.clone(), third.clone()]);
    }

    #[test]
    fn only_a_photo_of_that_day_in_this_folder_is_removed_one_at_a_time() {
        let f = Fixture::new();
        let mut store = f.open();
        let d = day("2026-03-01");
        let kept = store.add_photo(d, &f.picked("a.jpg"), 1_000).unwrap();
        let other = store
            .add_photo(day("2026-03-02"), &f.picked("a.jpg"), 1_000)
            .unwrap();
        // Another day's photo, a file elsewhere with a photo's name, and a path that is no photo.
        assert!(!store.remove_one(d, &other).unwrap());
        assert!(
            !store
                .remove_one(d, &f.dir.path().join("2026-03-01.1000.jpg"))
                .unwrap()
        );
        assert!(!store.remove_one(d, &f.picked("a.jpg")).unwrap());
        assert_eq!(store.photos(d), std::slice::from_ref(&kept));
        assert!(other.exists());
        assert!(store.remove_one(d, &kept).unwrap());
        assert!(store.days() == [day("2026-03-02")]);
    }

    #[test]
    fn replacing_leaves_one_photo_and_removing_the_day_takes_them_all() {
        let f = Fixture::new();
        let mut store = f.open();
        let d = day("2026-03-01");
        store.add_photo(d, &f.picked("a.jpg"), 1_000).unwrap();
        store.add_photo(d, &f.picked("a.jpg"), 2_000).unwrap();
        let only = store.set_photo(d, &f.picked("b.jpg"), 3_000).unwrap();
        assert_eq!(store.photos(d), [only]);
        store.add_photo(d, &f.picked("a.jpg"), 4_000).unwrap();
        assert!(store.remove_photo(d).unwrap());
        assert!(store.photos(d).is_empty());
        assert!(f.names().is_empty());
    }

    #[test]
    fn files_that_are_not_day_photos_are_never_shown_and_never_removed() {
        let f = Fixture::new();
        let mut store = f.open();
        for name in [
            "notes.txt",
            "2026-02-30.1.jpg",
            "2026-03-01.jpg",
            "2026-03-01.x.jpg",
            "2026-03-01.1.jpeg",
        ] {
            fs::write(f.folder().join(name), b"x").unwrap();
        }
        store.set_photo(day("2026-03-05"), &f.picked("a.jpg"), 7).unwrap();
        fs::write(f.folder().join("2026-03-06.9.jpg.part"), b"x").unwrap();
        let mut reopened = f.open();
        assert_eq!(reopened.days(), [day("2026-03-05")]);
        reopened.clear().unwrap();
        assert_eq!(
            f.names(),
            [
                "2026-02-30.1.jpg",
                "2026-03-01.1.jpeg",
                "2026-03-01.jpg",
                "2026-03-01.x.jpg",
                "notes.txt"
            ]
        );
        assert!(f.open().days().is_empty());
    }

    /// One that will not go is said and still shown. One that something else already took is gone.
    #[test]
    fn a_photo_that_will_not_go_is_not_called_gone() {
        let dir = tempfile::tempdir().unwrap();
        let picked = dir.path().join("picked.jpg");
        fs::write(&picked, b"JPEG").unwrap();
        let day = Day::parse("2026-03-01").unwrap();
        let folder = dir.path().join("photos");
        let mut photos = PhotoStore::open(&folder).unwrap();
        let stuck = photos.add_photo(day, &picked, 1).unwrap();
        // A folder with something in it cannot be removed as a file.
        fs::remove_file(&stuck).unwrap();
        fs::create_dir_all(stuck.join("held")).unwrap();
        assert!(photos.remove_photo(day).is_err());
        assert_eq!(photos.photos(day), vec![stuck.clone()]);
        fs::remove_dir_all(&stuck).unwrap();
        assert!(photos.remove_photo(day).unwrap());
        assert!(photos.photos(day).is_empty());
    }

    /// Clear All Data's list: what goes, goes, past one that will not, and only photos ever do.
    #[test]
    fn a_list_of_photos_goes_past_one_that_will_not_and_takes_nothing_else() {
        let dir = tempfile::tempdir().unwrap();
        let picked = dir.path().join("picked.jpg");
        fs::write(&picked, b"JPEG").unwrap();
        let folder = dir.path().join("photos");
        let mut photos = PhotoStore::open(&folder).unwrap();
        for (at, day) in ["2026-03-01", "2026-03-02"].into_iter().enumerate() {
            photos
                .add_photo(Day::parse(day).unwrap(), &picked, at as i64 + 1)
                .unwrap();
        }
        let (stuck, half) = ("2026-03-03.9.jpg.part", "2026-03-04.9.jpg.part");
        fs::create_dir_all(folder.join(stuck).join("held")).unwrap();
        fs::write(folder.join(half), b"JP").unwrap();
        fs::write(folder.join("notes.txt"), b"mine").unwrap();
        let mut names = vec![
            "2026-01-01.1.jpg.part".to_owned(),
            stuck.to_owned(),
            "notes.txt".to_owned(),
        ];
        names.extend(photos.names().unwrap().into_iter().filter(|name| name != stuck));
        assert!(
            photos.remove_named(&names).is_err(),
            "one stayed and nobody was told"
        );
        assert!(photos.days().is_empty());
        assert!(!folder.join(half).exists());
        assert!(folder.join("notes.txt").exists());
        fs::remove_dir_all(folder.join(stuck)).unwrap();
        photos.remove_named(&names).unwrap();
    }
}

//! A disk with no room left, as on a full phone. `native/scripts/full-disk.sh` makes a small one and
//! runs these on it; without one there is nothing to fill, so a plain `cargo test` lists them as
//! ignored.
//!
//! Held here:
//! - the change that does not fit is refused as `NoSpace`, and every change before it is there;
//! - Kairo still opens, with the days it had, and nothing it leaves behind takes the last room;
//! - the safety copy from before stays whole when a new one does not fit;
//! - once there is room again the next change is kept.

#![allow(clippy::unwrap_used, clippy::expect_used)]

use std::fs;
use std::io::Write;
use std::path::{Path, PathBuf};

use kairo_core::{CoreError, Day, Mood, Opened, PhotoStore, Store};

/// Set by the script: a folder on a disk of its own, a few megabytes at most.
const DISK: &str = "KAIRO_SMALL_DISK";

/// A new folder on the small disk, which must be empty: what one test leaves would be another's.
fn small_disk() -> PathBuf {
    let disk = PathBuf::from(std::env::var_os(DISK).expect("run by native/scripts/full-disk.sh"));
    for entry in fs::read_dir(&disk).unwrap() {
        let path = entry.unwrap().path();
        if path.is_dir() {
            fs::remove_dir_all(path).unwrap();
        } else {
            fs::remove_file(path).unwrap();
        }
    }
    let folder = disk.join("kairo");
    fs::create_dir(&folder).unwrap();
    folder
}

/// Takes every byte the disk has left, in a file of its own. Removing it makes room again.
fn fill(folder: &Path) -> PathBuf {
    let path = folder.parent().unwrap().join("everything-else");
    let mut file = fs::File::create(&path).unwrap();
    let mut took = 0;
    for size in [4096, 512, 1] {
        let block = vec![7_u8; size];
        while let Ok(n) = file.write(&block) {
            took += n;
            assert!(took < 64 << 20, "this disk is not a small one");
        }
    }
    path
}

fn day(n: u32) -> Day {
    let mut day = Day::from_ymd(2020, 1, 1).unwrap();
    for _ in 0..n {
        day = day.next().unwrap();
    }
    day
}

fn note(n: u32) -> String {
    format!("{n} {}", "a long day by the river ".repeat(7))
        .trim_end()
        .to_owned()
}

/// Saves days until the disk refuses one, and says how many it kept.
fn save_until_full(store: &mut Store) -> u32 {
    let mut kept = 0;
    let mut at = day(0);
    loop {
        let saved = store
            .set_mood(at, Mood::B, 1_000 + i64::from(kept) * 2)
            .and_then(|_| store.set_note(at, &note(kept), 1_001 + i64::from(kept) * 2));
        match saved {
            Ok(_) => kept += 1,
            Err(err) => {
                assert!(
                    matches!(err, CoreError::NoSpace),
                    "a full disk was called {err:?}"
                );
                return kept;
            }
        }
        assert!(kept < 50_000, "this disk never filled");
        at = at.next().unwrap();
    }
}

fn holds(store: &Store, kept: u32) {
    let mut at = day(0);
    for n in 0..kept {
        let entry = store.entry(at).unwrap();
        assert_eq!(
            entry.map(|entry| entry.note),
            Some(note(n)),
            "day {n}, kept before the disk was full"
        );
        at = at.next().unwrap();
    }
}

fn names(folder: &Path) -> Vec<String> {
    let mut names: Vec<String> = fs::read_dir(folder)
        .unwrap()
        .map(|entry| entry.unwrap().file_name().into_string().unwrap())
        .collect();
    names.sort();
    names
}

#[test]
#[ignore = "needs a small disk of its own: native/scripts/full-disk.sh"]
fn a_full_disk_refuses_the_change_and_keeps_every_one_before_it() {
    let folder = small_disk();
    let path = folder.join("kairo.db");
    let mut store = Store::open(&path).unwrap();
    let other = folder.join("something-else");
    fs::write(&other, vec![1_u8; 256 << 10]).unwrap();
    let kept = save_until_full(&mut store);
    assert!(kept > 100, "only {kept} days were kept before the disk was full");
    holds(&store, kept);
    // Room again, in the same run of the app: the next change is kept.
    fs::remove_file(&other).unwrap();
    let next = day(kept);
    store.set_mood(next, Mood::A, 9_000_000).unwrap();
    store.set_note(next, &note(kept), 9_000_001).unwrap();
    drop(store);
    let (store, opened) = Store::open_or_rescue(&path).unwrap();
    assert_eq!(opened, Opened::AsKept);
    holds(&store, kept + 1);
    store.sound().unwrap();
}

#[test]
#[ignore = "needs a small disk of its own: native/scripts/full-disk.sh"]
fn kairo_opens_on_a_full_disk_with_the_days_it_had() {
    let folder = small_disk();
    let path = folder.join("kairo.db");
    let mut store = Store::open(&path).unwrap();
    for n in 0..50 {
        store.set_mood(day(n), Mood::B, 1_000 + i64::from(n) * 2).unwrap();
        store
            .set_note(day(n), &note(n), 1_001 + i64::from(n) * 2)
            .unwrap();
    }
    // As a killed app leaves them: the file and a log that holds its newest days, and no index. A
    // folder of their own, since SQLite shares what it knows of one file inside one process.
    let killed = folder.join("killed");
    fs::create_dir(&killed).unwrap();
    for name in ["kairo.db", "kairo.db-wal"] {
        fs::copy(folder.join(name), killed.join(name)).unwrap();
    }
    assert!(fs::metadata(killed.join("kairo.db-wal")).unwrap().len() > 0);
    drop(store);
    let (folder, path) = (killed.clone(), killed.join("kairo.db"));
    let everything = fill(folder.parent().unwrap());
    let (mut store, opened) = Store::open_or_rescue(&path).unwrap();
    assert_eq!(opened, Opened::AsKept);
    holds(&store, 50);
    let refused = store.set_mood(day(60), Mood::A, 5_000).unwrap_err();
    assert!(
        matches!(refused, CoreError::NoSpace),
        "a full disk was called {refused:?}"
    );
    fs::remove_file(everything).unwrap();
    store.set_mood(day(60), Mood::A, 5_000).unwrap();
    assert!(store.keep_copy().unwrap(), "no safety copy once there was room");
    // A day removed now is gone from the log too, as on any other day.
    store.set_note(day(60), "words to forget", 6_000).unwrap();
    store.delete_day(day(60), 7_000).unwrap();
    for name in names(&folder) {
        let bytes = fs::read(folder.join(&name)).unwrap();
        let found = bytes.windows(15).any(|at| at == b"words to forget");
        assert!(!found, "{name} still holds a removed note");
    }
    drop(store);
    let (store, opened) = Store::open_or_rescue(&path).unwrap();
    assert_eq!(opened, Opened::AsKept);
    holds(&store, 50);
    assert_eq!(store.count().unwrap(), 50);
}

#[test]
#[ignore = "needs a small disk of its own: native/scripts/full-disk.sh"]
fn a_rescue_that_does_not_fit_leaves_both_files_and_takes_no_room() {
    let folder = small_disk();
    let path = folder.join("kairo.db");
    let mut store = Store::open(&path).unwrap();
    for n in 0..300 {
        store.set_mood(day(n), Mood::B, 1_000 + i64::from(n) * 2).unwrap();
        store
            .set_note(day(n), &note(n), 1_001 + i64::from(n) * 2)
            .unwrap();
    }
    store.keep_copy().unwrap();
    drop(store);
    let mut damaged = fs::read(&path).unwrap();
    damaged[..4096].fill(0xAB);
    fs::write(&path, &damaged).unwrap();
    let copy = fs::read(folder.join("kairo.db-copy")).unwrap();
    // Set aside by an earlier rescue: a new one that does not fit must not put half a file over it.
    let earlier = folder.join("kairo.db-damaged");
    fs::write(&earlier, b"an earlier one").unwrap();
    // From no room at all to nearly enough, so that every step of the rescue is the one that stops.
    let before = names(&folder);
    let mut stopped = 0;
    for room in (0..).step_by(8 << 10) {
        let everything = fill(&folder);
        let taken = fs::metadata(&everything).unwrap().len();
        fs::OpenOptions::new()
            .write(true)
            .open(&everything)
            .unwrap()
            .set_len(taken.saturating_sub(room))
            .unwrap();
        let refused = Store::open_or_rescue(&path).err();
        fs::remove_file(everything).unwrap();
        let Some(refused) = refused else { break };
        stopped += 1;
        assert!(
            matches!(refused, CoreError::NoSpace),
            "{room} bytes free was called {refused:?}"
        );
        assert_eq!(
            names(&folder),
            before,
            "{room} bytes free: half a rescue was left"
        );
        assert_eq!(fs::read(&path).unwrap(), damaged);
        assert_eq!(fs::read(folder.join("kairo.db-copy")).unwrap(), copy);
        assert_eq!(fs::read(&earlier).unwrap(), b"an earlier one");
    }
    assert!(stopped > 10, "only {stopped} sizes of room were too small");
    assert_eq!(fs::read(&earlier).unwrap(), damaged);
    let (store, _) = Store::open_or_rescue(&path).unwrap();
    holds(&store, 300);
}

#[test]
#[ignore = "needs a small disk of its own: native/scripts/full-disk.sh"]
fn a_safety_copy_that_does_not_fit_leaves_the_old_one_and_takes_no_room() {
    let folder = small_disk();
    let path = folder.join("kairo.db");
    let mut store = Store::open(&path).unwrap();
    for n in 0..300 {
        store.set_mood(day(n), Mood::B, 1_000 + i64::from(n) * 2).unwrap();
        store
            .set_note(day(n), &note(n), 1_001 + i64::from(n) * 2)
            .unwrap();
    }
    assert!(store.keep_copy().unwrap());
    let copy = fs::read(folder.join("kairo.db-copy")).unwrap();
    store.set_mood(day(0), Mood::A, 90_000).unwrap();
    // Room for part of a copy, not for one.
    let everything = fill(&folder);
    let taken = fs::metadata(&everything).unwrap().len();
    fs::OpenOptions::new()
        .write(true)
        .open(&everything)
        .unwrap()
        .set_len(taken - copy.len() as u64 / 2)
        .unwrap();
    let before = names(&folder);
    let refused = store.keep_copy().unwrap_err();
    assert!(
        matches!(refused, CoreError::NoSpace),
        "a full disk was called {refused:?}"
    );
    assert_eq!(
        fs::read(folder.join("kairo.db-copy")).unwrap(),
        copy,
        "the copy from before was touched"
    );
    assert_eq!(
        names(&folder),
        before,
        "half a copy was left, in the last room the phone had"
    );
    // What room there is goes to the person's next change, not to half a copy.
    store.set_mood(day(400), Mood::C, 91_000).unwrap();
}

#[test]
#[ignore = "needs a small disk of its own: native/scripts/full-disk.sh"]
fn a_day_can_be_removed_from_a_full_disk_or_is_still_there() {
    let folder = small_disk();
    let path = folder.join("kairo.db");
    let mut store = Store::open(&path).unwrap();
    for n in 0..50 {
        store.set_mood(day(n), Mood::B, 1_000 + i64::from(n) * 2).unwrap();
        store
            .set_note(day(n), &note(n), 1_001 + i64::from(n) * 2)
            .unwrap();
    }
    store.keep_copy().unwrap();
    fill(&folder);
    let gone = store.delete_day(day(3), 9_000);
    let there = store.entry(day(3)).unwrap().is_some();
    match gone {
        Ok(removed) => assert!(removed && !there),
        Err(err) => {
            assert!(
                matches!(err, CoreError::NoSpace),
                "a full disk was called {err:?}"
            );
            assert!(there, "the day went although Kairo said it did not");
        }
    }
    drop(store);
    let (store, opened) = Store::open_or_rescue(&path).unwrap();
    assert_eq!(opened, Opened::AsKept);
    assert_eq!(store.entry(day(3)).unwrap().is_some(), there);
    assert_eq!(store.count().unwrap(), 49 + u64::from(there));
}

#[test]
#[ignore = "needs a small disk of its own: native/scripts/full-disk.sh"]
fn a_photo_that_does_not_fit_is_refused_and_leaves_nothing() {
    let folder = small_disk();
    let source = tempfile::NamedTempFile::new().unwrap();
    fs::write(source.path(), vec![9_u8; 200_000]).unwrap();
    let mut photos = PhotoStore::open(&folder.join("photos")).unwrap();
    let first = photos.add_photo(day(0), source.path(), 1).unwrap();
    let everything = fill(&folder);
    let taken = fs::metadata(&everything).unwrap().len();
    fs::OpenOptions::new()
        .write(true)
        .open(&everything)
        .unwrap()
        .set_len(taken - 100_000)
        .unwrap();
    let refused = photos.add_photo(day(0), source.path(), 2).unwrap_err();
    assert!(
        matches!(refused, CoreError::NoSpace),
        "a full disk was called {refused:?}"
    );
    assert_eq!(photos.photos(day(0)), vec![first.clone()]);
    assert_eq!(names(&folder.join("photos")).len(), 1, "half a photo was left");
    assert_eq!(fs::metadata(first).unwrap().len(), 200_000);
}

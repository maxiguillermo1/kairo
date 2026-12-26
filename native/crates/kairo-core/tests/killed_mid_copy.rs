//! A kill while the safety copy is being made. A second process changes a note and makes a copy,
//! over and over, and is killed with no warning partway through one, as iOS kills an app that has
//! just been left.
//!
//! Held here:
//! - the store itself is whole and holds the last change;
//! - the copy beside it is the last one that was finished, whole: a copy cut short never takes its
//!   place, so when the store is then ruined the days come back from it;
//! - what a copy cut short left behind does not stop the next one.

#![allow(clippy::unwrap_used, clippy::expect_used)]

use std::fs;
use std::io::{BufRead, BufReader};
use std::path::Path;
use std::process::{Command, Stdio};
use std::sync::mpsc;
use std::time::{Duration, Instant};

use kairo_core::{Day, Mood, Opened, ReactNativeExport, Store};

/// Set for the writer only: where its store is.
const STORE: &str = "KAIRO_KILLED_COPIER_STORE";
/// Days in the store, so a copy takes long enough to be cut short.
const DAYS: u32 = 2_000;
/// Kills that must land while a copy is being made.
const CUT_SHORT: u32 = 8;
/// Tries allowed to get them.
const MOST_ROUNDS: usize = 40;

fn noted() -> Day {
    Day::from_ymd(2019, 1, 1).unwrap()
}

/// The process that gets killed. Before each copy it says which one it is starting, and after it
/// which one it finished. The note says which copy a store is from.
#[test]
#[ignore = "the writer the test below starts and kills; it does not end by itself"]
fn the_copier_that_gets_killed() {
    let path = std::env::var_os(STORE).expect("started by a_copy_cut_short_never_replaces_a_whole_one");
    let mut source = Store::open_in_memory().unwrap();
    let mut day = Day::from_ymd(2020, 1, 1).unwrap();
    for n in 0..DAYS {
        source.set_mood(day, Mood::A, 5_000 + i64::from(n)).unwrap();
        day = day.next().unwrap();
    }
    let file = ReactNativeExport::parse(&source.export(9_000_000).unwrap()).unwrap();
    let mut store = Store::open(Path::new(&path)).unwrap();
    store.import(&file).unwrap();
    store.set_mood(noted(), Mood::B, 1_000).unwrap();
    // The test runner leaves its own words on this line ("test … ... ").
    println!();
    for n in 1..u32::MAX {
        store.set_note(noted(), &format!("copy {n}"), 0).unwrap();
        println!("copying {n}");
        assert!(store.keep_copy().unwrap(), "a changed store was not copied");
        println!("copied {n}");
    }
}

/// Which copy a store is from, by its note.
fn copy_of(store: &Store) -> u32 {
    let note = store.entry(noted()).unwrap().expect("the noted day is gone").note;
    note.strip_prefix("copy ")
        .and_then(|n| n.parse().ok())
        .expect("the note is not one the writer wrote")
}

struct Killed {
    /// The kill came after a copy was started and before the writer said it was finished.
    mid_copy: bool,
    /// A copy that was being written was left behind.
    left_a_part: bool,
    /// How long one copy took, when one was timed.
    took: Option<Duration>,
}

/// Starts the writer, lets it finish `whole` copies, kills it `after` it starts the next, and reads
/// what is left.
fn kill_the_copier(whole: u32, after: Duration) -> Killed {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("kairo.db");
    let mut writer = Command::new(std::env::current_exe().unwrap())
        .args([
            "the_copier_that_gets_killed",
            "--exact",
            "--ignored",
            "--nocapture",
            "--test-threads=1",
        ])
        .env(STORE, &path)
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .unwrap();
    let said = BufReader::new(writer.stdout.take().unwrap());
    let (send, lines) = mpsc::channel::<(Instant, String)>();
    let reader = std::thread::spawn(move || {
        for line in said.lines().map_while(Result::ok) {
            if send.send((Instant::now(), line)).is_err() {
                break;
            }
        }
    });

    let mut started = 0;
    let mut finished = 0;
    let mut began = Instant::now();
    let mut took = None;
    let mut hear = |at: Instant, line: &str| {
        if let Some(n) = line.strip_prefix("copying ") {
            started = n.parse().unwrap();
            began = at;
        } else if let Some(n) = line.strip_prefix("copied ") {
            finished = n.parse().unwrap();
            took = Some(at.duration_since(began));
        }
        started
    };
    loop {
        let (at, line) = lines
            .recv_timeout(Duration::from_secs(120))
            .expect("the writer stopped saying what it was doing");
        if hear(at, &line) > whole {
            break;
        }
    }
    std::thread::sleep(after);
    writer.kill().unwrap();
    writer.wait().unwrap();
    reader.join().unwrap();
    // What it said before the kill and had not been heard yet.
    while let Ok((at, line)) = lines.try_recv() {
        hear(at, &line);
    }
    assert!(
        finished >= whole,
        "the writer was killed before it finished {whole} copies"
    );

    let coming = path.with_file_name("kairo.db-copy-coming");
    let left_a_part = coming.exists();

    // The store itself: whole, with the last change the writer said it had made.
    {
        let (store, opened) = Store::open_or_rescue(&path).unwrap();
        assert_eq!(
            opened,
            Opened::AsKept,
            "a writer killed mid-copy left a store that needed its copy"
        );
        store.sound().unwrap();
        assert_eq!(store.count().unwrap(), u64::from(DAYS) + 1);
        assert!(
            copy_of(&store) >= started,
            "the change before copy {started} is gone"
        );
    }

    // The store is ruined. The days come back from the last copy that was finished.
    let size = fs::metadata(&path).unwrap().len();
    fs::write(&path, vec![0x5a; usize::try_from(size).unwrap()]).unwrap();
    for end in ["kairo.db-wal", "kairo.db-shm"] {
        let _ = fs::remove_file(path.with_file_name(end));
    }
    let (mut store, opened) = Store::open_or_rescue(&path).expect("no whole copy was left to open from");
    assert!(matches!(opened, Opened::FromCopy(_)), "{opened:?}");
    store.sound().unwrap();
    assert_eq!(store.count().unwrap(), u64::from(DAYS) + 1);
    let from = copy_of(&store);
    assert!(
        (finished..=started).contains(&from),
        "the days came back from copy {from}; the last finished was {finished} and the last started {started}"
    );

    // And the next copy is made, whatever the cut-short one left.
    store.set_note(noted(), "after", 0).unwrap();
    assert!(store.keep_copy().unwrap());
    assert!(!coming.exists(), "a copy that was finished left its working file");

    Killed {
        mid_copy: started > finished,
        left_a_part,
        took,
    }
}

#[test]
fn a_copy_cut_short_never_replaces_a_whole_one() {
    // How long a copy takes on this machine, so the kills fall inside one.
    let first = kill_the_copier(3, Duration::ZERO);
    let mut took = first.took.expect("no copy was timed");

    // Kills at different moments of a copy, until enough came while one was being made. The count
    // decides when to stop, not the clock: a busy machine copies sooner or later than the first time.
    let mut mid_copy = 0;
    let mut parts = 0;
    let mut rounds = 0;
    while (mid_copy < CUT_SHORT || parts == 0) && rounds < MOST_ROUNDS {
        let part = [0.1, 0.25, 0.4, 0.55, 0.7, 0.85][rounds % 6];
        let killed = kill_the_copier(2, took.mul_f64(part));
        if let Some(now) = killed.took {
            took = now;
        }
        if killed.mid_copy {
            mid_copy += 1;
        }
        if killed.left_a_part {
            parts += 1;
        }
        rounds += 1;
    }
    // Without these the kills all came between copies, and the test held nothing.
    assert!(
        mid_copy >= CUT_SHORT,
        "only {mid_copy} of {rounds} kills came while a copy was being made"
    );
    assert!(
        parts >= 1,
        "no kill left a copy half written, so none came while one was being written"
    );
}

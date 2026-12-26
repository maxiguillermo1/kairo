//! A real kill. A second process writes to a store and is killed with no warning (SIGKILL on a
//! phone or a Mac), as iOS kills an app: the store is never closed. What the first process finds
//! afterwards is what a person finds on the next launch.
//!
//! Held here:
//! - every change the writer had finished is there;
//! - a file being read in (`Store::import`) is there whole or not at all, never in part;
//! - the store opens as it was kept, with no rescue, and SQLite finds every page whole;
//! - the next change made orders after everything a finished import brought.

#![allow(clippy::unwrap_used, clippy::expect_used)]

use std::io::{BufRead, BufReader};
use std::path::Path;
use std::process::{Command, Stdio};
use std::sync::mpsc;
use std::time::{Duration, Instant};

use kairo_core::{Day, Mood, Opened, ReactNativeExport, Store};

/// Set for the writer only: where its store is.
const STORE: &str = "KAIRO_KILLED_WRITER_STORE";
/// Days the writer saves one at a time before the file.
const SINGLES: u32 = 40;
/// Days in the file the writer reads in, in one transaction.
const IMPORTED: u32 = 2_000;
/// The file's own time, later than every day in it.
const FILE_MADE_MS: i64 = 9_000_000;
/// Kills that must land while the file is being read in.
const CUT_SHORT: u32 = 8;
/// Tries allowed to get them.
const MOST_ROUNDS: usize = 40;

fn single(n: u32) -> Day {
    Day::from_ymd(2019, 1 + n / 28, 1 + n % 28).unwrap()
}

fn imported(n: u32) -> Day {
    let mut day = Day::from_ymd(2020, 1, 1).unwrap();
    for _ in 0..n {
        day = day.next().unwrap();
    }
    day
}

/// The process that gets killed. It says each thing it has finished on its own line, and after the
/// file it waits to be killed: it never closes the store.
#[test]
#[ignore = "the writer the test below starts and kills; it does not end by itself"]
fn the_writer_that_gets_killed() {
    let path = std::env::var_os(STORE).expect("started by a_killed_writer_leaves_what_it_finished");
    let mut store = Store::open(Path::new(&path)).unwrap();
    // The test runner leaves its own words on this line ("test … ... ").
    println!();
    for n in 0..SINGLES {
        store.set_mood(single(n), Mood::B, 1_000 + i64::from(n)).unwrap();
        println!("kept {n}");
    }
    let mut source = Store::open_in_memory().unwrap();
    let mut day = imported(0);
    for n in 0..IMPORTED {
        source.set_mood(day, Mood::A, 5_000_000 + i64::from(n)).unwrap();
        day = day.next().unwrap();
    }
    let file = ReactNativeExport::parse(&source.export(FILE_MADE_MS).unwrap()).unwrap();
    println!("began");
    store.import(&file).unwrap();
    println!("done");
    loop {
        std::thread::sleep(Duration::from_secs(3_600));
    }
}

struct Killed {
    /// The writer said the file was in before it was killed.
    said_done: bool,
    /// From the writer starting on the file to its saying so, when it did.
    took: Option<Duration>,
    /// Days from the file found afterwards.
    from_file: u64,
}

/// Starts the writer, kills it `after` it starts on the file (or once it says the file is in, when
/// that comes first), and reads what is left.
fn kill_the_writer(after: Duration) -> Killed {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("kairo.db");
    let mut writer = Command::new(std::env::current_exe().unwrap())
        .args([
            "the_writer_that_gets_killed",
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
    let (send, lines) = mpsc::channel::<String>();
    let reader = std::thread::spawn(move || {
        for line in said.lines().map_while(Result::ok) {
            if send.send(line).is_err() {
                break;
            }
        }
    });

    let mut kept = 0;
    loop {
        let line = lines
            .recv_timeout(Duration::from_secs(120))
            .expect("the writer never started on the file");
        if line.starts_with("kept ") {
            kept += 1;
        } else if line == "began" {
            break;
        }
    }
    let began = Instant::now();
    let mut said_done = false;
    let mut took = None;
    while let Ok(line) = lines.recv_timeout(after.saturating_sub(began.elapsed())) {
        if line == "done" {
            said_done = true;
            took = Some(began.elapsed());
            break;
        }
    }
    writer.kill().unwrap();
    writer.wait().unwrap();
    reader.join().unwrap();

    assert_eq!(kept, SINGLES, "the writer did not say it kept every single day");
    let (mut store, opened) = Store::open_or_rescue(&path).unwrap();
    assert_eq!(
        opened,
        Opened::AsKept,
        "a killed writer left a store that needed its copy"
    );
    store.sound().unwrap();
    for n in 0..SINGLES {
        let entry = store.entry(single(n)).unwrap();
        assert_eq!(
            entry.map(|entry| entry.mood),
            Some(Mood::B),
            "day {n}, saved before the kill, is gone"
        );
    }
    let from_file = store.count().unwrap() - u64::from(SINGLES);
    assert!(
        from_file == 0 || from_file == u64::from(IMPORTED),
        "a file cut short left {from_file} of its {IMPORTED} days"
    );
    if said_done {
        assert_eq!(
            from_file,
            u64::from(IMPORTED),
            "the writer said the file was in, and it is not"
        );
    }
    if from_file > 0 {
        // The phone's clock reads long before the file: the change still orders after it.
        let next = store
            .set_mood(Day::from_ymd(2018, 6, 1).unwrap(), Mood::C, 0)
            .unwrap();
        assert!(
            next.mood_at_ms > FILE_MADE_MS,
            "a change made after the file was read in is stamped {}, before the file's {FILE_MADE_MS}",
            next.mood_at_ms
        );
    }
    Killed {
        said_done,
        took,
        from_file,
    }
}

#[test]
fn a_killed_writer_leaves_what_it_finished() {
    // How long the file takes on this machine, so the kills fall while it is being read in.
    let whole = kill_the_writer(Duration::from_secs(120));
    let mut took = whole.took.expect("the writer never finished the file");
    assert_eq!(whole.from_file, u64::from(IMPORTED));

    // Kills at different moments of the file, until enough of them came while it was being read
    // in. A busy machine finishes the file sooner or later than the first time, so the count
    // decides when to stop, not the clock.
    let mut cut_short = 0;
    let mut nothing = 0;
    let mut rounds = 0;
    while (cut_short < CUT_SHORT || nothing == 0) && rounds < MOST_ROUNDS {
        let part = [0.05, 0.2, 0.35, 0.5, 0.65, 0.8][rounds % 6];
        let killed = kill_the_writer(took.mul_f64(part));
        if let Some(sooner) = killed.took {
            took = took.min(sooner);
        }
        if !killed.said_done {
            cut_short += 1;
        }
        if killed.from_file == 0 {
            nothing += 1;
        }
        rounds += 1;
    }
    // Without these the kills all came after the file was in, and the test held nothing.
    assert!(
        cut_short >= CUT_SHORT,
        "only {cut_short} of {rounds} kills came while the file was being read in"
    );
    assert!(
        nothing >= 1,
        "no kill left the file out, so none came before its last write"
    );
}

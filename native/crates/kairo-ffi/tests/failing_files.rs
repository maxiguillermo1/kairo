//! Every file operation of Clear All Data, made to fail in turn. strace runs the app's own calls in
//! a second process and answers one system call with an error, once or from then on, or kills the
//! process there. This process then opens what is left, as the next launch does, and holds it to what
//! the person was told:
//! - a day kept after Clear All, whatever Clear All said, is still there;
//! - when it said it was done, nothing from before is there;
//! - when it said it could not clear, everything from before is there. After a flush the drive
//!   refused, SQLite cannot know whether its last change was kept: then all of it is there or none.
//!
//! Needs strace, so a plain `cargo test` lists it as ignored; `native/scripts/verify.sh` runs it.

#![allow(clippy::unwrap_used, clippy::expect_used)]

use std::path::Path;
use std::process::Command;
use std::sync::Arc;

use kairo_ffi::{Kairo, MoodGrade};

/// Set for the second process: the folder it works in.
const FOLDER: &str = "KAIRO_FAILING_FILES";
const BEFORE: &str = "2026-03-01";
const AFTER: &str = "2026-03-02";

fn open(folder: &Path) -> Result<Arc<Kairo>, kairo_ffi::KairoError> {
    let at = |name: &str| folder.join(name).to_string_lossy().into_owned();
    Kairo::open(at("kairo.db"), at("photos"))
}

/// The second process: opens Kairo, clears it, writes a day, and says how each went. It ends without
/// closing anything, as an app does.
#[test]
#[ignore = "started by the test below"]
fn the_app_whose_files_fail() {
    let folder = std::env::var_os(FOLDER).expect("started by the test below");
    println!();
    let Ok(kairo) = open(Path::new(&folder)) else {
        println!("did not open");
        std::process::exit(0);
    };
    match kairo.clear_all() {
        Ok(true) => println!("cleared"),
        Ok(false) => println!("a photo stayed"),
        Err(err) => println!("refused {err}"),
    }
    let kept = kairo
        .set_mood(AFTER.into(), MoodGrade::A)
        .and_then(|_| kairo.set_note(AFTER.into(), "after".into()));
    if kept.is_ok() {
        println!("kept");
    }
    std::process::exit(0);
}

/// One run with these faults, each a system call and what happens to it: which of them were reached,
/// and what was wrong afterwards.
fn run(faults: &[(&str, String)]) -> (Vec<bool>, Result<(), String>) {
    let dir = tempfile::tempdir().unwrap();
    let folder = dir.path();
    {
        let kairo = open(folder).unwrap();
        std::fs::write(folder.join("picked.jpg"), b"JPEG").unwrap();
        kairo.set_mood(BEFORE.into(), MoodGrade::B).unwrap();
        kairo.set_note(BEFORE.into(), "before".into()).unwrap();
        kairo
            .add_day_photo(
                BEFORE.into(),
                folder.join("picked.jpg").to_string_lossy().into_owned(),
            )
            .unwrap();
        kairo.keep_copy().unwrap();
    }
    let photo = std::fs::read_dir(folder.join("photos"))
        .unwrap()
        .next()
        .unwrap()
        .unwrap()
        .path();
    let log = folder.join("strace.log");
    let mut strace = Command::new("strace");
    strace.args(["-f", "-qq", "-o"]).arg(&log);
    let calls: Vec<&str> = faults.iter().map(|(call, _)| *call).collect();
    strace.args(["-e", &format!("trace={}", calls.join(","))]);
    for (call, fault) in faults {
        strace.args(["-e", &format!("inject={call}:{fault}")]);
    }
    for name in [
        "",
        "-wal",
        "-shm",
        "-clearing",
        "-clearing-coming",
        "-copy",
        "-copy-coming",
        "-damaged",
    ] {
        strace.arg("-P").arg(folder.join(format!("kairo.db{name}")));
    }
    strace.arg("-P").arg(folder.join("photos")).arg("-P").arg(photo);
    let said = strace
        .arg(std::env::current_exe().unwrap())
        .args([
            "the_app_whose_files_fail",
            "--exact",
            "--ignored",
            "--nocapture",
            "--test-threads=1",
        ])
        .env(FOLDER, folder)
        .output()
        .expect("strace is needed: apt-get install strace");
    let said = String::from_utf8_lossy(&said.stdout).into_owned();
    let log = std::fs::read_to_string(log).unwrap();
    let reached = calls
        .iter()
        .map(|call| {
            log.contains("SIGKILL")
                || log
                    .lines()
                    .any(|line| line.contains("INJECTED") && line.contains(&format!("{call}(")))
        })
        .collect();

    let is = |word: &str| said.lines().any(|line| line.starts_with(word));
    let left = std::fs::read_dir(folder.join("photos"))
        .unwrap()
        .filter(|name| {
            name.as_ref()
                .unwrap()
                .path()
                .extension()
                .is_some_and(|end| end == "jpg")
        })
        .count();
    let wrong = |what: &str| Err(format!("{faults:?}: {what}\n  it said: {:?}", said.trim()));
    let flush_failed = calls
        .iter()
        .any(|call| call.starts_with('f') && call.ends_with("sync"));
    if is("a photo stayed") && left == 0 {
        return (reached, wrong("it said a photo stayed, and none did"));
    }
    (reached, held(folder, flush_failed, is, wrong))
}

/// Opens what is left, twice, since what the first open finishes must not go on at the second.
fn held(
    folder: &Path,
    flush_failed: bool,
    is: impl Fn(&str) -> bool,
    wrong: impl Fn(&str) -> Result<(), String>,
) -> Result<(), String> {
    for _ in 0..2 {
        let Ok(kairo) = open(folder) else {
            return wrong("Kairo does not open again");
        };
        let days = kairo.journal(None, 10).unwrap();
        let has = |note: &str| days.iter().any(|day| day.note == note);
        let photos = kairo.day_photos(BEFORE.into()).unwrap().len();
        if is("kept") && !has("after") {
            return wrong("a day kept after Clear All is gone");
        }
        if is("cleared") && (has("before") || photos > 0) {
            return wrong("it said cleared, and something from before is there");
        }
        if is("a photo stayed") && has("before") {
            return wrong("it said the days were cleared, and one is there");
        }
        if is("refused") && !is("refused Kairo could not clear") {
            return wrong("it was refused in words that do not say what happened");
        }
        if is("refused Kairo could not clear") {
            if has("before") != (photos > 0) {
                return wrong("it could not clear, and half of it is gone");
            }
            if !has("before") && !flush_failed {
                return wrong("it said it could not clear, and everything is gone");
            }
        }
    }
    Ok(())
}

#[test]
#[ignore = "needs strace: native/scripts/verify.sh runs it"]
fn whatever_file_operation_fails_clear_all_does_what_it_said() {
    let calls = [
        "openat",
        "write",
        "pwrite64",
        "fsync",
        "fdatasync",
        "rename",
        "unlink",
        "ftruncate",
        "getdents64",
    ];
    let (mut single, mut pairs, mut wrong) = (0, 0, Vec::new());
    for call in calls {
        for fault in ["error=EIO:when=N", "error=EIO:when=N+", "signal=SIGKILL:when=N"] {
            for n in 1..200 {
                let (reached, result) = run(&[(call, fault.replace('N', &n.to_string()))]);
                if !reached[0] {
                    break;
                }
                single += 1;
                wrong.extend(result.err());
            }
        }
    }
    // Two that fail together from some moment on, such as a file that can be neither replaced nor
    // removed: one such pair once cleared a day written after Clear All.
    for (at, first) in calls.iter().enumerate() {
        for second in &calls[at + 1..] {
            for n in 1..200 {
                let mut first_reached = false;
                for m in 1..200 {
                    let (reached, result) = run(&[
                        (first, format!("error=EIO:when={n}+")),
                        (second, format!("error=EIO:when={m}+")),
                    ]);
                    first_reached |= reached[0];
                    if !reached[1] {
                        break;
                    }
                    pairs += 1;
                    wrong.extend(result.err());
                }
                if !first_reached {
                    break;
                }
            }
        }
    }
    println!("{single} faults and {pairs} pairs of them tried");
    assert!(
        wrong.is_empty(),
        "{} of {}:\n{}",
        wrong.len(),
        single + pairs,
        wrong.join("\n")
    );
    // Without these the faults were not where the files are, and the test held nothing.
    assert!(single > 60 && pairs > 60, "too few faults were reached");
}

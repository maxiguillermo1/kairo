//! The app's own first call on a phone with no room left. `native/scripts/full-disk.sh` makes the disk.

#![allow(clippy::unwrap_used, clippy::expect_used)]

use std::fs;
use std::io::Write;
use std::path::PathBuf;

use kairo_ffi::{Kairo, MoodGrade};

#[test]
#[ignore = "needs a small disk of its own: native/scripts/full-disk.sh"]
fn the_app_opens_on_a_full_phone_and_shows_the_days() {
    let disk =
        PathBuf::from(std::env::var_os("KAIRO_SMALL_DISK").expect("run by native/scripts/full-disk.sh"));
    let folder = disk.join("app");
    fs::create_dir(&folder).unwrap();
    let open = || {
        Kairo::open(
            folder.join("kairo.db").to_string_lossy().into_owned(),
            folder.join("day-photos").to_string_lossy().into_owned(),
        )
    };
    let kairo = open().unwrap();
    kairo.set_mood("2026-04-01".into(), MoodGrade::A).unwrap();
    kairo
        .set_note("2026-04-01".into(), "by the river".into())
        .unwrap();
    drop(kairo);

    let everything = disk.join("everything-else");
    let mut file = fs::File::create(&everything).unwrap();
    for size in [4096, 512, 1] {
        while file.write(&vec![7_u8; size]).is_ok() {}
    }

    let kairo = open().unwrap();
    assert_eq!(kairo.rescued_from(), None);
    let day = kairo.day_view("2026-04-01".into()).unwrap();
    assert_eq!(day.entry.unwrap().note, "by the river");
    assert_eq!(kairo.year_map(2026, "2026-04-02".into()).unwrap().days.len(), 1);
    // The refusal is one a person can act on, and the day stays as it was.
    let refused = kairo
        .set_note("2026-04-01".into(), "and home again".into())
        .unwrap_err()
        .to_string();
    assert!(refused.contains("room") || refused.contains("space"), "{refused}");
    assert_eq!(
        kairo.day_view("2026-04-01".into()).unwrap().entry.unwrap().note,
        "by the river"
    );
    drop(file);
    fs::remove_file(everything).unwrap();
    kairo
        .set_note("2026-04-01".into(), "and home again".into())
        .unwrap();
    drop(kairo);
    fs::remove_dir_all(folder).unwrap();
}

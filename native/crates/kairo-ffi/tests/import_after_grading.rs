//! Adversarial review of the Swift boundary. The first test is expected to FAIL on the current
//! code; the rest are claims that held and are expected to PASS.

#![allow(clippy::unwrap_used, clippy::expect_used)]

use std::sync::Arc;

use kairo_ffi::{Kairo, KairoError, MoodGrade};

fn open() -> (tempfile::TempDir, Arc<Kairo>) {
    let dir = tempfile::tempdir().unwrap();
    let kairo = Kairo::open(
        dir.path().join("kairo.db").to_string_lossy().into_owned(),
        dir.path().join("day-photos").to_string_lossy().into_owned(),
    )
    .unwrap();
    (dir, kairo)
}

/// The file the React Native app's own code wrote (`nativeImportFixture.test.js`).
const REAL_EXPORT: &str = "../kairo-core/tests/fixtures/react-native-export.json";

// EXPECTED TO FAIL. The real export, through the calls Swift makes, with the phone's real clock:
// the person grades 1 May in the new app, then reads in the old app's file. The note the old app
// holds for 1 May ("Walked by the river") is not there afterwards, and the report says nothing changed.
#[test]
fn the_old_apps_note_comes_in_for_a_day_that_was_only_graded_in_the_new_app() {
    let (_dir, kairo) = open();
    kairo.set_mood("2026-05-01".into(), MoodGrade::B).unwrap();
    let path = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join(REAL_EXPORT);
    let report = kairo.import_export(path.to_string_lossy().into_owned()).unwrap();
    let entry = kairo.entry("2026-05-01".into()).unwrap().unwrap();
    assert_eq!(
        entry.note, "Walked by the river",
        "the note in the export was dropped; the report was {report:?}"
    );
}

#[test]
fn bad_text_from_swift_is_an_error_and_the_next_call_still_works() {
    let (dir, kairo) = open();
    let long = "x".repeat(4 * 1024 * 1024);
    for day in [
        "",
        " ",
        "2026-03-01 ",
        "2026-03-01\n",
        "2026-03-01\0",
        "２０２６-03-01",
        long.as_str(),
    ] {
        let day = day.to_owned();
        assert!(matches!(
            kairo.entry(day.clone()),
            Err(KairoError::BadRequest { .. })
        ));
        assert!(matches!(
            kairo.set_mood(day.clone(), MoodGrade::A),
            Err(KairoError::BadRequest { .. })
        ));
        assert!(matches!(
            kairo.set_note(day.clone(), "n".into()),
            Err(KairoError::BadRequest { .. })
        ));
        assert!(matches!(
            kairo.delete_day(day.clone()),
            Err(KairoError::BadRequest { .. })
        ));
        assert!(matches!(
            kairo.day_habits(day.clone()),
            Err(KairoError::BadRequest { .. })
        ));
        assert!(matches!(
            kairo.day_reminders(day.clone()),
            Err(KairoError::BadRequest { .. })
        ));
        assert!(matches!(
            kairo.add_reminder(day.clone(), "t".into()),
            Err(KairoError::BadRequest { .. })
        ));
        assert!(matches!(
            kairo.day_photos(day.clone()),
            Err(KairoError::BadRequest { .. })
        ));
        assert!(matches!(
            kairo.add_day_photo(day.clone(), "/x".into()),
            Err(KairoError::BadRequest { .. })
        ));
        assert!(matches!(
            kairo.remove_day_photo(day.clone(), "/x".into()),
            Err(KairoError::BadRequest { .. })
        ));
        assert!(matches!(
            kairo.journal(Some(day.clone()), 1),
            Err(KairoError::BadRequest { .. })
        ));
        assert!(matches!(
            kairo.fill_demo_year(2026, day),
            Err(KairoError::BadRequest { .. })
        ));
    }
    // Long and odd words are cut or refused, not a crash.
    let day = "2026-03-01".to_owned();
    kairo.set_mood(day.clone(), MoodGrade::B).unwrap();
    assert_eq!(
        kairo
            .set_note(day.clone(), long.clone())
            .unwrap()
            .note
            .chars()
            .count(),
        200
    );
    assert_eq!(kairo.set_note(day.clone(), "a\0b".into()).unwrap().note, "a\0b");
    assert_eq!(kairo.set_note(day.clone(), String::new()).unwrap().note, "");
    assert!(matches!(
        kairo.add_reminder(day.clone(), String::new()),
        Err(KairoError::BadRequest { .. })
    ));
    let added = kairo.add_reminder(day.clone(), long.clone()).unwrap();
    assert_eq!(added[0].title.chars().count(), 200);
    for id in ["", "\0", long.as_str(), "' OR 1=1 --"] {
        assert!(matches!(
            kairo.set_reminder_done(id.into(), true),
            Err(KairoError::BadRequest { .. })
        ));
        assert!(matches!(
            kairo.set_reminder_time(id.into(), Some(5)),
            Err(KairoError::BadRequest { .. })
        ));
        assert!(!kairo.delete_reminder(id.into()).unwrap());
    }
    assert!(matches!(
        kairo.set_reminder_time(added[0].id.clone(), Some(u16::MAX)),
        Err(KairoError::BadRequest { .. })
    ));
    // Files that are not exports.
    for path in ["", "/", "/no/such/file", dir.path().to_str().unwrap()] {
        assert!(kairo.import_export(path.into()).is_err());
    }
    // The lock is not poisoned: everything still answers.
    assert_eq!(kairo.journal(None, u32::MAX).unwrap().len(), 1);
    assert_eq!(kairo.day_reminders(day).unwrap().len(), 1);
}

#[test]
fn the_demo_year_takes_odd_arguments_without_a_crash() {
    let (_dir, kairo) = open();
    // A through-day in another year, years outside the calendar, the first and last years.
    assert_eq!(kairo.fill_demo_year(2026, "2025-12-31".into()).unwrap(), 0);
    assert_eq!(kairo.fill_demo_year(0, "2026-12-31".into()).unwrap(), 0);
    assert_eq!(kairo.fill_demo_year(-2026, "2026-12-31".into()).unwrap(), 0);
    assert_eq!(kairo.fill_demo_year(i32::MAX, "9999-12-31".into()).unwrap(), 0);
    assert_eq!(kairo.fill_demo_year(i32::MIN, "0001-01-01".into()).unwrap(), 0);
    assert_eq!(kairo.fill_demo_year(9999, "9999-01-02".into()).unwrap(), 2);
    assert_eq!(kairo.fill_demo_year(1, "0001-01-01".into()).unwrap(), 1);
    assert_eq!(kairo.fill_demo_year(2024, "2024-02-29".into()).unwrap(), 60);
    // Again: nothing left to fill.
    assert_eq!(kairo.fill_demo_year(2024, "2024-02-29".into()).unwrap(), 0);
    assert_eq!(
        kairo
            .year_map(i32::MIN, "2026-12-31".into())
            .unwrap()
            .months
            .len(),
        0
    );
    assert_eq!(kairo.year_map(2024, "2026-12-31".into()).unwrap().days.len(), 60);
    assert_eq!(kairo.journal(None, 0).unwrap().len(), 0);
    assert_eq!(kairo.journal(None, u32::MAX).unwrap().len(), 63);
}

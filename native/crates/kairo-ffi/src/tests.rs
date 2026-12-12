use super::*;

fn open() -> (tempfile::TempDir, Arc<Kairo>) {
    let dir = tempfile::tempdir().unwrap();
    let kairo = Kairo::open(dir.path().join("kairo.db").to_string_lossy().into_owned()).unwrap();
    (dir, kairo)
}

#[test]
fn a_day_goes_in_and_comes_back_as_the_app_sees_it() {
    let (_dir, kairo) = open();
    assert_eq!(kairo.entry("2026-03-01".into()).unwrap(), None);
    let made = kairo.set_mood("2026-03-01".into(), MoodGrade::B).unwrap();
    assert_eq!(
        (made.day.as_str(), made.mood, made.note.as_str()),
        ("2026-03-01", MoodGrade::B, "")
    );
    let noted = kairo.set_note("2026-03-01".into(), "  a   walk ".into()).unwrap();
    assert_eq!(noted.note, "a walk");
    assert!(noted.updated_at_ms > made.updated_at_ms);
    assert_eq!(kairo.entry("2026-03-01".into()).unwrap(), Some(noted));
    assert_eq!(kairo.count().unwrap(), 1);
    assert!(kairo.delete_day("2026-03-01".into()).unwrap());
    assert_eq!(kairo.count().unwrap(), 0);
}

#[test]
fn what_the_app_got_wrong_is_told_apart_from_what_the_file_got_wrong() {
    let (dir, kairo) = open();
    assert!(matches!(
        kairo.set_mood("2026-02-30".into(), MoodGrade::B),
        Err(KairoError::BadRequest { .. })
    ));
    assert!(matches!(
        kairo.set_note("2026-03-01".into(), "x".into()),
        Err(KairoError::BadRequest { .. })
    ));
    assert!(matches!(
        kairo.journal(Some("soon".into()), 5),
        Err(KairoError::BadRequest { .. })
    ));
    let missing_folder = dir.path().join("no-such-folder").join("kairo.db");
    assert!(matches!(
        Kairo::open(missing_folder.to_string_lossy().into_owned()),
        Err(KairoError::Storage { .. })
    ));
}

#[test]
fn the_year_map_carries_the_calendar_and_the_colors() {
    let (_dir, kairo) = open();
    kairo.set_mood("2026-02-28".into(), MoodGrade::APlus).unwrap();
    kairo.set_mood("2026-01-01".into(), MoodGrade::C).unwrap();
    kairo.set_mood("2025-12-31".into(), MoodGrade::F).unwrap();
    let map = kairo.year_map(2026).unwrap();
    assert_eq!(map.months.len(), 12);
    assert_eq!(
        map.months[0],
        MonthShape {
            month: 1,
            days: 31,
            first_weekday: 4
        }
    );
    assert_eq!(
        map.days,
        [
            DayMood {
                day: "2026-01-01".into(),
                month: 1,
                day_of_month: 1,
                mood: MoodGrade::C
            },
            DayMood {
                day: "2026-02-28".into(),
                month: 2,
                day_of_month: 28,
                mood: MoodGrade::APlus
            },
        ]
    );
    assert!(kairo.year_map(0).unwrap().months.is_empty());
}

#[test]
fn every_grade_crosses_the_boundary_unchanged() {
    for mood in Mood::ALL {
        assert_eq!(Mood::from(MoodGrade::from(mood)), mood);
    }
    assert_eq!(note_max_chars(), 200);
}

#[test]
fn the_demo_year_fills_only_empty_days_up_to_the_day_given_and_is_the_same_each_time() {
    let (_dir, kairo) = open();
    kairo.set_mood("2026-01-02".into(), MoodGrade::F).unwrap();
    kairo.set_note("2026-01-02".into(), "mine".into()).unwrap();
    assert_eq!(
        kairo.fill_demo_year(2026, "2026-03-01".into()).unwrap(),
        31 + 28 + 1 - 1
    );
    assert_eq!(
        kairo
            .entry("2026-01-02".into())
            .unwrap()
            .map(|e| (e.mood, e.note)),
        Some((MoodGrade::F, "mine".into()))
    );
    assert_eq!(kairo.entry("2026-03-02".into()).unwrap(), None);
    assert_eq!(kairo.fill_demo_year(2026, "2026-03-01".into()).unwrap(), 0);
    let first: Vec<MoodGrade> = kairo
        .year_map(2026)
        .unwrap()
        .days
        .into_iter()
        .map(|d| d.mood)
        .collect();
    let (_dir2, other) = open();
    other.set_mood("2026-01-02".into(), MoodGrade::F).unwrap();
    other.fill_demo_year(2026, "2026-03-01".into()).unwrap();
    let second: Vec<MoodGrade> = other
        .year_map(2026)
        .unwrap()
        .days
        .into_iter()
        .map(|d| d.mood)
        .collect();
    assert_eq!(first, second);
    assert!(
        first.iter().collect::<std::collections::HashSet<_>>().len() >= 4,
        "a demo year should show several colors"
    );
}

#[test]
fn calls_from_many_threads_take_turns() {
    let (_dir, kairo) = open();
    let threads: Vec<_> = (1..=8u32)
        .map(|d| {
            let kairo = Arc::clone(&kairo);
            std::thread::spawn(move || {
                for _ in 0..20 {
                    kairo.set_mood(format!("2026-03-{d:02}"), MoodGrade::B).unwrap();
                    kairo
                        .set_note(format!("2026-03-{d:02}"), format!("day {d}"))
                        .unwrap();
                    kairo.year_map(2026).unwrap();
                }
            })
        })
        .collect();
    for thread in threads {
        thread.join().unwrap();
    }
    assert_eq!(kairo.count().unwrap(), 8);
    let notes: Vec<String> = kairo
        .journal(None, 10)
        .unwrap()
        .into_iter()
        .map(|e| e.note)
        .collect();
    assert_eq!(notes.len(), 8);
    assert!(notes.iter().all(|n| n.starts_with("day ")));
}

use super::*;

fn open() -> (tempfile::TempDir, Arc<Kairo>) {
    let dir = tempfile::tempdir().unwrap();
    let kairo = Kairo::open(
        dir.path().join("kairo.db").to_string_lossy().into_owned(),
        dir.path().join("day-photos").to_string_lossy().into_owned(),
    )
    .unwrap();
    (dir, kairo)
}

#[test]
fn a_damaged_store_opens_from_its_copy_and_says_when_that_was_made() {
    let (dir, kairo) = open();
    let db = dir.path().join("kairo.db");
    assert_eq!(kairo.rescued_from(), None);
    kairo.set_mood("2026-12-24".into(), MoodGrade::A).unwrap();
    assert!(kairo.keep_copy().unwrap());
    let made = wall_ms();
    drop(kairo);
    std::fs::write(&db, b"not a store any more").unwrap();
    let photos = dir.path().join("day-photos").to_string_lossy().into_owned();
    let kairo = Kairo::open(db.to_string_lossy().into_owned(), photos).unwrap();
    let from = kairo
        .rescued_from()
        .expect("it opened as if nothing had happened");
    assert!((made - from).abs() < 60_000);
    assert!(kairo.entry("2026-12-24".into()).unwrap().is_some());
}

/// The year map says how full each day is, a goal and a photo included, so the app can say it.
#[test]
fn the_year_map_says_how_full_each_day_is() {
    let (dir, kairo) = open();
    let day = "2026-12-24".to_owned();
    kairo.set_mood(day.clone(), MoodGrade::A).unwrap();
    let held = |kairo: &Kairo| {
        let map = kairo.year_map(2026, "2026-12-31".into()).unwrap();
        assert_eq!(map.days[0].pages, kairo_core::pages(map.days[0].moments));
        map.days[0].moments
    };
    assert_eq!(held(&kairo), 0);
    kairo.set_note(day.clone(), "a note".into()).unwrap();
    assert_eq!(held(&kairo), 1);
    let goal = kairo
        .add_goal(day.clone(), "stretch".into(), 0)
        .unwrap()
        .remove(0);
    kairo.set_goal_done(goal.id.clone(), day.clone(), true).unwrap();
    assert_eq!(held(&kairo), 2);
    let picture = dir.path().join("picked.jpg");
    std::fs::write(&picture, [0xFF, 0xD8, 0xFF, 0xD9]).unwrap();
    kairo
        .add_day_photo(day.clone(), picture.to_string_lossy().into_owned())
        .unwrap();
    assert_eq!(held(&kairo), 3);
    kairo.set_goal_done(goal.id, day, false).unwrap();
    assert_eq!(held(&kairo), 2);
}

/// How many days have a mood.
fn days(kairo: &Kairo) -> usize {
    kairo.journal(None, u32::MAX).unwrap().len()
}

#[test]
fn a_day_view_holds_what_the_four_reads_hold() {
    let (dir, kairo) = open();
    let day = "2026-03-01".to_owned();
    let picked = dir.path().join("picked.jpg");
    std::fs::write(&picked, b"JPEG").unwrap();
    assert_eq!(
        kairo.day_view(day.clone()).unwrap(),
        DayView {
            entry: None,
            habits: kairo.day_habits(day.clone()).unwrap(),
            reminders: vec![],
            photos: vec![],
            goals: vec![],
            years_ago: Vec::new()
        }
    );
    kairo.set_mood(day.clone(), MoodGrade::B).unwrap();
    kairo.set_note(day.clone(), "Rain".into()).unwrap();
    kairo.add_reminder(day.clone(), "Call the bank".into()).unwrap();
    kairo
        .set_habit_checked(day.clone(), HabitKind::Workout, true)
        .unwrap();
    kairo
        .add_day_photo(day.clone(), picked.to_string_lossy().into_owned())
        .unwrap();
    let view = kairo.day_view(day.clone()).unwrap();
    assert_eq!(view.entry, kairo.entry(day.clone()).unwrap());
    assert_eq!(view.entry.as_ref().map(|entry| entry.note.as_str()), Some("Rain"));
    assert_eq!(view.habits, kairo.day_habits(day.clone()).unwrap());
    assert!(view.habits.iter().any(|habit| habit.checked));
    assert_eq!(view.reminders, kairo.day_reminders(day.clone()).unwrap());
    assert_eq!(view.reminders.len(), 1);
    assert_eq!(view.photos, kairo.day_photos(day).unwrap());
    assert_eq!(view.photos.len(), 1);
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
    assert_eq!(days(&kairo), 1);
    assert!(kairo.delete_day("2026-03-01".into()).unwrap());
    assert_eq!(days(&kairo), 0);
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
    let photos = dir.path().join("day-photos").to_string_lossy().into_owned();
    assert!(matches!(
        Kairo::open(missing_folder.to_string_lossy().into_owned(), photos),
        Err(KairoError::Storage { .. })
    ));
}

#[test]
fn the_year_map_carries_the_calendar_and_the_colors() {
    let (_dir, kairo) = open();
    kairo.set_mood("2026-02-28".into(), MoodGrade::APlus).unwrap();
    kairo.set_mood("2026-01-01".into(), MoodGrade::C).unwrap();
    kairo.set_mood("2025-12-31".into(), MoodGrade::F).unwrap();
    let map = kairo.year_map(2026, "2026-12-31".into()).unwrap();
    assert_eq!(map.months.len(), 12);
    assert_eq!(
        map.months[0],
        MonthShape {
            month: 1,
            days: 31,
            first_weekday: 4,
            average: Some(Average {
                percent: 70,
                grade: MoodGrade::C
            }),
        }
    );
    assert_eq!(
        map.days,
        [
            DayMood {
                day: "2026-01-01".into(),
                month: 1,
                day_of_month: 1,
                mood: MoodGrade::C,
                moments: 0,
                pages: 0,
            },
            DayMood {
                day: "2026-02-28".into(),
                month: 2,
                day_of_month: 28,
                mood: MoodGrade::APlus,
                moments: 0,
                pages: 0,
            },
        ]
    );
    assert!(kairo.year_map(0, "2026-12-31".into()).unwrap().months.is_empty());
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
        .year_map(2026, "2026-12-31".into())
        .unwrap()
        .days
        .into_iter()
        .map(|d| d.mood)
        .collect();
    let (_dir2, other) = open();
    other.set_mood("2026-01-02".into(), MoodGrade::F).unwrap();
    other.fill_demo_year(2026, "2026-03-01".into()).unwrap();
    let second: Vec<MoodGrade> = other
        .year_map(2026, "2026-12-31".into())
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
                    kairo.year_map(2026, "2026-12-31".into()).unwrap();
                }
            })
        })
        .collect();
    for thread in threads {
        thread.join().unwrap();
    }
    assert_eq!(days(&kairo), 8);
    let notes: Vec<String> = kairo
        .journal(None, 10)
        .unwrap()
        .into_iter()
        .map(|e| e.note)
        .collect();
    assert_eq!(notes.len(), 8);
    assert!(notes.iter().all(|n| n.starts_with("day ")));
}

#[test]
fn habits_cross_the_boundary_with_their_names_and_states() {
    let (_dir, kairo) = open();
    let day = "2026-03-01".to_owned();
    let all = kairo.day_habits(day.clone()).unwrap();
    assert_eq!(all.len(), Habit::ALL.len());
    assert_eq!(
        (
            all[0].habit,
            all[0].label.as_str(),
            all[0].tracked,
            all[0].checked
        ),
        (HabitKind::Workout, "Workout", true, false)
    );
    let after = kairo
        .set_habit_checked(day.clone(), HabitKind::Meditate, true)
        .unwrap();
    assert_eq!(
        after
            .iter()
            .filter(|h| h.checked)
            .map(|h| h.habit)
            .collect::<Vec<_>>(),
        [HabitKind::Meditate]
    );
    kairo.set_habit_tracked(HabitKind::Meditate, false).unwrap();
    let hidden = kairo.day_habits(day).unwrap();
    assert_eq!(
        hidden
            .iter()
            .find(|h| h.habit == HabitKind::Meditate)
            .map(|h| (h.tracked, h.checked)),
        Some((false, true))
    );
    for habit in Habit::ALL {
        assert_eq!(Habit::from(HabitKind::from(habit)), habit);
    }
    assert!(matches!(
        kairo.day_habits("someday".into()),
        Err(KairoError::BadRequest { .. })
    ));
}

#[test]
fn a_day_keeps_several_photos_and_each_can_be_removed() {
    let (dir, kairo) = open();
    let picked = dir.path().join("picked.jpg");
    std::fs::write(&picked, b"JPEG").unwrap();
    let day = "2026-03-01".to_owned();
    let from = || picked.to_string_lossy().into_owned();
    assert!(kairo.day_photos(day.clone()).unwrap().is_empty());
    let one = kairo.add_day_photo(day.clone(), from()).unwrap();
    assert_eq!(one.len(), 1);
    assert!(one[0].contains("day-photos/2026-03-01."), "{}", one[0]);
    assert_eq!(std::fs::read(&one[0]).unwrap(), b"JPEG");
    let two = kairo.add_day_photo(day.clone(), from()).unwrap();
    assert_eq!(two.len(), 2);
    assert_eq!(two[0], one[0], "a new photo goes after the ones the day has");
    assert_eq!(kairo.day_photos(day.clone()).unwrap(), two);
    let left = kairo.remove_day_photo(day.clone(), two[0].clone()).unwrap();
    assert_eq!(left, [two[1].clone()]);
    assert!(!std::path::Path::new(&two[0]).exists());
    // Another day's photo, or a path that is no photo, removes nothing.
    assert_eq!(
        kairo
            .remove_day_photo("2026-03-02".into(), two[1].clone())
            .unwrap(),
        Vec::<String>::new()
    );
    assert_eq!(kairo.remove_day_photo(day.clone(), from()).unwrap(), left);
    assert!(matches!(
        kairo.add_day_photo(day, "/no/such/file.jpg".into()),
        Err(KairoError::Storage { .. })
    ));
    // A photo needs no mood.
    assert_eq!(days(&kairo), 0);
}

#[test]
fn reminders_are_added_marked_and_deleted_through_the_boundary() {
    let (dir, kairo) = open();
    let day = "2026-03-01".to_owned();
    assert!(kairo.day_reminders(day.clone()).unwrap().is_empty());
    kairo.add_reminder(day.clone(), "Call the bank".into()).unwrap();
    let both = kairo
        .add_reminder(day.clone(), " Water the plants ".into())
        .unwrap();
    assert_eq!(
        both.iter().map(|r| r.title.as_str()).collect::<Vec<_>>(),
        ["Call the bank", "Water the plants"]
    );
    assert_ne!(both[0].id, both[1].id);
    kairo.set_reminder_done(both[0].id.clone(), true).unwrap();
    assert!(kairo.delete_reminder(both[1].id.clone()).unwrap());
    let left = kairo.day_reminders(day.clone()).unwrap();
    assert_eq!(
        left.iter()
            .map(|r| (r.title.as_str(), r.done))
            .collect::<Vec<_>>(),
        [("Call the bank", true)]
    );
    assert!(matches!(
        kairo.add_reminder(day.clone(), "  ".into()),
        Err(KairoError::BadRequest { .. })
    ));
    assert!(matches!(
        kairo.set_reminder_done(both[1].id.clone(), true),
        Err(KairoError::BadRequest { .. })
    ));
    // The phone's id is in every reminder's id, and stays the same when the file is opened again.
    let prefix = both[0].id.rsplit_once('-').unwrap().0.to_owned();
    assert_eq!(prefix.len(), 12);
    drop(kairo);
    let again = Kairo::open(
        dir.path().join("kairo.db").to_string_lossy().into_owned(),
        dir.path().join("day-photos").to_string_lossy().into_owned(),
    )
    .unwrap();
    let more = again.add_reminder(day, "Third".into()).unwrap();
    assert!(more.last().unwrap().id.starts_with(&prefix));
}

#[test]
fn clear_all_removes_days_reminders_habits_and_photos() {
    let (dir, kairo) = open();
    let picked = dir.path().join("picked.jpg");
    std::fs::write(&picked, b"JPEG").unwrap();
    let day = "2026-03-01".to_owned();
    kairo.set_mood(day.clone(), MoodGrade::B).unwrap();
    kairo.add_reminder(day.clone(), "Call the bank".into()).unwrap();
    kairo
        .set_habit_checked(day.clone(), HabitKind::Workout, true)
        .unwrap();
    let kept = kairo
        .add_day_photo(day.clone(), picked.to_string_lossy().into_owned())
        .unwrap()
        .remove(0);
    kairo.clear_all().unwrap();
    assert_eq!(days(&kairo), 0);
    assert!(kairo.day_reminders(day.clone()).unwrap().is_empty());
    assert!(kairo.day_habits(day.clone()).unwrap().iter().all(|h| !h.checked));
    assert!(kairo.day_photos(day).unwrap().is_empty());
    assert!(!std::path::Path::new(&kept).exists());
}

const REACT_NATIVE_EXPORT: &str = concat!(
    env!("CARGO_MANIFEST_DIR"),
    "/../kairo-core/tests/fixtures/react-native-export.json"
);

#[test]
fn the_old_apps_export_file_is_read_in_from_where_the_person_picked_it() {
    let (_dir, kairo) = open();
    let report = kairo.import_export(REACT_NATIVE_EXPORT.to_owned()).unwrap();
    assert_eq!(
        report,
        ImportReport {
            days_added: 3,
            days_changed: 0,
            check_offs_added: 2,
            habit_choices_changed: 1,
            reminders_added: 3,
            reminders_changed: 0,
            goals_added: 1,
            goals_changed: 0,
            unreadable: 0,
        }
    );
    assert_eq!(days(&kairo), 3);
    let first = kairo.entry("2026-05-01".into()).unwrap().unwrap();
    assert_eq!(
        (first.mood, first.note.as_str()),
        (MoodGrade::B, "Walked by the river")
    );
    let titles: Vec<String> = kairo
        .day_reminders("2026-05-01".into())
        .unwrap()
        .into_iter()
        .map(|r| r.title)
        .collect();
    assert_eq!(titles, vec!["Call the bank", "Water the plants"]);
    // The time of day the old app held came in, and can be changed and taken away here.
    let plants = kairo.day_reminders("2026-05-01".into()).unwrap().remove(1);
    assert_eq!(plants.remind_minutes, Some(570));
    kairo.set_reminder_time(plants.id.clone(), Some(8 * 60)).unwrap();
    assert_eq!(
        kairo.day_reminders("2026-05-01".into()).unwrap()[1].remind_minutes,
        Some(480)
    );
    kairo.set_reminder_time(plants.id.clone(), None).unwrap();
    assert_eq!(
        kairo.day_reminders("2026-05-01".into()).unwrap()[1].remind_minutes,
        None
    );
    assert!(matches!(
        kairo.set_reminder_time(plants.id, Some(1_440)),
        Err(KairoError::BadRequest { .. })
    ));
    // A reminder made here after reading the file in orders after the file's.
    let after = kairo
        .add_reminder("2026-05-01".into(), "Made here".into())
        .unwrap();
    assert_eq!(after.last().map(|r| r.title.as_str()), Some("Made here"));
}

#[test]
fn a_file_that_is_not_an_export_changes_nothing() {
    let (dir, kairo) = open();
    kairo.set_mood("2026-03-01".into(), MoodGrade::B).unwrap();
    let write = |name: &str, bytes: &[u8]| {
        let path = dir.path().join(name);
        std::fs::write(&path, bytes).unwrap();
        path.to_string_lossy().into_owned()
    };
    for path in [
        write("photo.json", &[0xff, 0xd8, 0xff, 0xe0]),
        write("notes.json", b"{\"kind\":\"someone.elses.export\"}"),
        write("empty.json", b""),
    ] {
        assert!(
            matches!(
                kairo.import_export(path.clone()),
                Err(KairoError::BadRequest { .. })
            ),
            "took {path}"
        );
    }
    // Larger than the old app will write: refused before it is read, even though it would read.
    let mut huge = std::fs::read(REACT_NATIVE_EXPORT).unwrap();
    huge.resize(usize::try_from(EXPORT_MAX_BYTES).unwrap() + 1, b' ');
    assert!(matches!(
        kairo.import_export(write("huge.json", &huge)),
        Err(KairoError::BadRequest { .. })
    ));
    let missing = dir.path().join("gone.json").to_string_lossy().into_owned();
    assert!(matches!(
        kairo.import_export(missing),
        Err(KairoError::Storage { .. })
    ));
    assert_eq!(days(&kairo), 1);
}

#[test]
fn a_week_view_is_the_days_week_with_their_entries() {
    let (_dir, kairo) = open();
    kairo.set_mood("2026-12-08".into(), MoodGrade::A).unwrap();
    kairo.set_note("2026-12-08".into(), "Win streak".into()).unwrap();
    kairo.set_mood("2026-12-13".into(), MoodGrade::F).unwrap();
    let week = kairo.week_view("2026-12-12".into()).unwrap();
    let days: Vec<&str> = week.iter().map(|each| each.day.as_str()).collect();
    assert_eq!(
        days,
        [
            "2026-12-06",
            "2026-12-07",
            "2026-12-08",
            "2026-12-09",
            "2026-12-10",
            "2026-12-11",
            "2026-12-12"
        ]
    );
    assert_eq!(
        week[2]
            .entry
            .as_ref()
            .map(|entry| (entry.mood, entry.note.as_str())),
        Some((MoodGrade::A, "Win streak"))
    );
    assert_eq!(
        week.iter().filter(|each| each.entry.is_some()).count(),
        1,
        "the 13th is the next week"
    );
}

#[test]
fn evening_days_leaves_out_a_day_with_a_mood_and_refuses_what_is_no_day() {
    let asked = |logged| evening_days("2026-12-24".into(), 600, 1230, logged).unwrap();
    assert_eq!(asked(false)[0], "2026-12-24");
    assert_eq!(asked(true)[0], "2026-12-25");
    assert!(evening_days("tonight".into(), 600, 1230, false).is_err());
    assert!(evening_days("2026-12-24".into(), 600, 1440, false).is_err());
}

#[test]
fn step_day_moves_by_its_span_and_refuses_past_the_calendar() {
    assert_eq!(
        step_day("2026-01-31".into(), Span::Month, 1).unwrap(),
        "2026-02-28"
    );
    assert_eq!(
        step_day("2026-12-12".into(), Span::Year, -1).unwrap(),
        "2025-12-12"
    );
    assert_eq!(
        step_day("2026-12-12".into(), Span::Week, 1).unwrap(),
        "2026-12-19"
    );
    assert!(step_day("9999-12-31".into(), Span::Week, 1).is_err());
    assert!(step_day("not a day".into(), Span::Week, 1).is_err());
}

#[test]
fn a_year_map_carries_each_month_s_average_and_the_year_s() {
    let (_dir, kairo) = open();
    kairo.set_mood("2026-12-01".into(), MoodGrade::APlus).unwrap();
    kairo.set_mood("2026-12-02".into(), MoodGrade::B).unwrap();
    kairo.set_mood("2026-12-03".into(), MoodGrade::B).unwrap();
    kairo.set_mood("2026-11-30".into(), MoodGrade::F).unwrap();
    let map = kairo.year_map(2026, "2026-12-31".into()).unwrap();
    let december = map.months.iter().find(|month| month.month == 12).unwrap();
    assert_eq!(
        december.average,
        Some(Average {
            percent: 87,
            grade: MoodGrade::A
        })
    );
    let november = map.months.iter().find(|month| month.month == 11).unwrap();
    assert_eq!(
        november.average,
        Some(Average {
            percent: 50,
            grade: MoodGrade::F
        })
    );
    assert_eq!(
        map.months.iter().filter(|month| month.average.is_none()).count(),
        10
    );
    // 100, 80, 80, 50: 77.5, which is 78, nearest B.
    assert_eq!(
        map.average,
        Some(Average {
            percent: 78,
            grade: MoodGrade::B
        })
    );
    assert_eq!(kairo.year_map(2025, "2026-12-31".into()).unwrap().average, None);
}

#[test]
fn steps_show_and_keep_their_goal_through_the_boundary() {
    let (_dir, kairo) = open();
    assert_eq!(
        kairo.steps().unwrap(),
        Steps {
            shown: false,
            goal: 10_000
        }
    );
    let kept = kairo.set_steps(true, 8_250).unwrap();
    assert_eq!(
        kept,
        Steps {
            shown: true,
            goal: 8_500
        }
    );
    assert_eq!(kairo.steps().unwrap(), kept);
    assert!(!steps_reached(kept, 8_499));
    assert!(steps_reached(kept, 8_500));
}

#[test]
fn a_day_view_shows_the_same_day_in_each_year_before() {
    let (_dir, kairo) = open();
    kairo.set_mood("2025-12-13".into(), MoodGrade::B).unwrap();
    kairo.set_note("2025-12-13".into(), "Snow".into()).unwrap();
    kairo.set_mood("2023-12-13".into(), MoodGrade::D).unwrap();
    kairo.set_mood("2016-12-13".into(), MoodGrade::A).unwrap();
    kairo.set_mood("2015-12-13".into(), MoodGrade::C).unwrap();
    kairo.set_mood("2027-02-28".into(), MoodGrade::A).unwrap();
    let ago = kairo.day_view("2026-12-13".into()).unwrap().years_ago;
    // The nearest first, a year with no mood skipped, and none more than ten years back.
    assert_eq!(
        ago.iter()
            .map(|e| (e.day.as_str(), e.mood, e.note.as_str()))
            .collect::<Vec<_>>(),
        vec![
            ("2025-12-13", MoodGrade::B, "Snow"),
            ("2023-12-13", MoodGrade::D, ""),
            ("2016-12-13", MoodGrade::A, "")
        ]
    );
    assert!(kairo.day_view("2026-12-14".into()).unwrap().years_ago.is_empty());
    assert_eq!(
        kairo
            .day_view("2028-02-29".into())
            .unwrap()
            .years_ago
            .into_iter()
            .map(|e| e.day)
            .collect::<Vec<_>>(),
        vec!["2027-02-28".to_owned()]
    );
    assert!(kairo.day_view("0001-06-01".into()).unwrap().years_ago.is_empty());
}

#[test]
fn a_week_average_is_of_that_week_only() {
    let (_dir, kairo) = open();
    kairo.set_mood("2026-12-06".into(), MoodGrade::APlus).unwrap();
    kairo.set_mood("2026-12-12".into(), MoodGrade::C).unwrap();
    kairo.set_mood("2026-12-13".into(), MoodGrade::F).unwrap();
    assert_eq!(
        kairo
            .week_average("2026-12-09".into(), "2026-12-31".into())
            .unwrap(),
        Some(Average {
            percent: 85,
            grade: MoodGrade::A
        })
    );
    assert_eq!(
        kairo
            .week_average("2026-12-13".into(), "2026-12-31".into())
            .unwrap(),
        Some(Average {
            percent: 50,
            grade: MoodGrade::F
        })
    );
    assert_eq!(
        kairo
            .week_average("2026-11-29".into(), "2026-12-31".into())
            .unwrap(),
        None
    );
}

#[test]
fn a_goal_is_made_shown_up_for_and_removed_through_the_boundary() {
    let (_dir, kairo) = open();
    let goals = kairo.add_goal("2026-12-12".into(), "Run".into(), 3).unwrap();
    assert_eq!(goals.len(), 1);
    let id = goals[0].id.clone();
    assert_eq!(
        (goals[0].title.as_str(), goals[0].done, goals[0].length_days),
        ("Run", false, 3)
    );
    kairo
        .set_goal_done(id.clone(), "2026-12-11".into(), true)
        .unwrap();
    let after = kairo
        .set_goal_done(id.clone(), "2026-12-12".into(), true)
        .unwrap();
    assert_eq!(
        (after[0].done, after[0].streak, after[0].logged_days),
        (true, 2, 2)
    );
    assert!((after[0].percent - 200.0 / 3.0).abs() < 1e-9);
    let undone = kairo
        .set_goal_done(id.clone(), "2026-12-12".into(), false)
        .unwrap();
    assert_eq!(
        (undone[0].done, undone[0].streak, undone[0].logged_days),
        (false, 0, 1)
    );
    assert!(kairo.day_view("2026-12-11".into()).unwrap().goals[0].done);
    // The third day completes it, and it still shows, done.
    kairo
        .set_goal_done(id.clone(), "2026-12-12".into(), true)
        .unwrap();
    let done = kairo
        .set_goal_done(id.clone(), "2026-12-13".into(), true)
        .unwrap();
    assert!(done[0].completed);
    assert!(kairo.remove_goal(id, "2026-12-13".into()).unwrap().is_empty());
    assert!(matches!(
        kairo.add_goal("2026-12-13".into(), "  ".into(), 0),
        Err(KairoError::BadRequest { .. })
    ));
    assert_eq!(
        kairo.add_goal("2026-12-13".into(), "Read".into(), 0).unwrap()[0].length_days,
        30
    );
}

#[test]
fn the_prototype_is_years_of_one_made_up_life_and_is_filled_once() {
    let (_dir, kairo) = open();
    let began = std::time::Instant::now();
    let added = kairo.fill_prototype("2026-12-26".to_owned()).unwrap();
    let took = began.elapsed();
    assert!(added > 4_500, "only {added} days in seventeen years");
    println!("prototype: {added} days written in {took:?}");

    // Every year from 2010 is there to look back through, with something to say about it.
    for year in 2010..=2026 {
        let map = kairo.year_map(year, "2026-12-31".into()).unwrap();
        assert!(map.days.len() > 200, "{year} holds {} days", map.days.len());
        assert!(map.average.is_some());
    }
    // The journal has notes to read, newest first.
    let journal = kairo.journal(None, 60).unwrap();
    assert_eq!(journal.len(), 60);
    assert!(journal.iter().any(|entry| !entry.note.is_empty()));
    assert!(journal.windows(2).all(|pair| pair[0].day > pair[1].day));

    // The next launch that day finds it there, or adds nothing if the last days had no mood.
    assert_eq!(kairo.fill_prototype("2026-12-26".to_owned()).unwrap(), 0);
    // A later day adds only the days since, and the same life every time.
    let later = kairo.fill_prototype("2027-01-31".to_owned()).unwrap();
    assert!((20..=36).contains(&later), "{later} days added for 36 more days");
}

/// Every file under a folder, by its name inside the folder, with its bytes.
fn files_under(dir: &std::path::Path) -> std::collections::BTreeMap<String, Vec<u8>> {
    fn walk(
        root: &std::path::Path,
        dir: &std::path::Path,
        into: &mut std::collections::BTreeMap<String, Vec<u8>>,
    ) {
        for entry in std::fs::read_dir(dir).unwrap() {
            let path = entry.unwrap().path();
            if path.is_dir() {
                walk(root, &path, into);
            } else {
                let name = path.strip_prefix(root).unwrap().to_string_lossy().into_owned();
                into.insert(name, std::fs::read(&path).unwrap());
            }
        }
    }
    let mut found = std::collections::BTreeMap::new();
    walk(dir, dir, &mut found);
    found
}

/// Prototype Mode opens a store of its own beside the person's, in the same folder, as the app does
/// (`prototype.db` and `prototype-photos` beside `kairo.db` and `day-photos`). Whatever is done in
/// one, every file of the other is byte for byte what it was: the store, its safety copy and its
/// photos. Counted in files and bytes, not rows.
#[test]
fn the_made_up_store_and_my_own_never_change_each_others_files() {
    let dir = tempfile::tempdir().unwrap();
    let at = |name: &str| dir.path().join(name).to_string_lossy().into_owned();
    let picture = dir.path().join("picked.jpg");
    std::fs::write(&picture, [0xFF, 0xD8, 0xFF, 0xD9]).unwrap();
    let picked = || picture.to_string_lossy().into_owned();
    let day = "2026-12-24".to_owned();

    // My own days, with words no made-up day has.
    let mine = Kairo::open(at("kairo.db"), at("day-photos")).unwrap();
    mine.set_mood(day.clone(), MoodGrade::F).unwrap();
    mine.set_note(day.clone(), "MINE: only I wrote this".into())
        .unwrap();
    mine.add_reminder(day.clone(), "MINE: call the bank".into())
        .unwrap();
    mine.set_habit_checked(day.clone(), HabitKind::Workout, true)
        .unwrap();
    mine.add_goal(day.clone(), "MINE: stretch".into(), 0).unwrap();
    mine.add_day_photo(day.clone(), picked()).unwrap();
    assert!(mine.keep_copy().unwrap());
    drop(mine);
    std::fs::remove_file(&picture).unwrap();
    let my_files = files_under(dir.path());
    assert!(
        my_files.len() >= 3,
        "a store, its copy and a photo: {:?}",
        my_files.keys()
    );
    assert!(my_files.keys().all(|name| !name.contains("prototype")));

    // Prototype Mode: filled, changed, copied, emptied.
    std::fs::write(&picture, [0xFF, 0xD8, 0x00, 0xFF, 0xD9]).unwrap();
    let made_up = Kairo::open(at("prototype.db"), at("prototype-photos")).unwrap();
    assert!(made_up.fill_prototype("2026-12-26".into()).unwrap() > 4_500);
    assert!(
        made_up
            .entry(day.clone())
            .unwrap()
            .is_none_or(|entry| !entry.note.contains("MINE"))
    );
    made_up.set_mood(day.clone(), MoodGrade::APlus).unwrap();
    made_up.set_note(day.clone(), "MADE UP: not mine".into()).unwrap();
    made_up.add_day_photo(day.clone(), picked()).unwrap();
    made_up.delete_day("2026-12-20".into()).unwrap();
    assert!(made_up.keep_copy().unwrap());
    made_up.export_data().unwrap();
    made_up.clear_all().unwrap();
    assert!(made_up.fill_prototype("2026-12-26".into()).unwrap() > 4_500);
    assert!(made_up.keep_copy().unwrap());
    drop(made_up);
    std::fs::remove_file(&picture).unwrap();

    let after = files_under(dir.path());
    for (name, bytes) in &my_files {
        assert!(
            after.get(name) == Some(bytes),
            "{name}, a file of mine, was changed or removed by Prototype Mode"
        );
    }
    let its_files: std::collections::BTreeMap<_, _> = after
        .iter()
        .filter(|(name, _)| !my_files.contains_key(*name))
        .map(|(name, bytes)| (name.clone(), bytes.clone()))
        .collect();
    // Its photo went with its Clear All; its store and safety copy are what is left.
    assert!(
        its_files.contains_key("prototype.db") && its_files.contains_key("prototype.db-copy"),
        "{:?}",
        its_files.keys()
    );
    for name in its_files.keys() {
        assert!(
            name.starts_with("prototype"),
            "{name} was made by Prototype Mode outside its own names"
        );
    }

    // The other way: my days are as I left them, and changing them leaves the made-up store's files alone.
    let mine = Kairo::open(at("kairo.db"), at("day-photos")).unwrap();
    assert_eq!(mine.rescued_from(), None);
    let entry = mine.entry(day.clone()).unwrap().expect("my day is gone");
    assert_eq!(
        (entry.mood, entry.note.as_str()),
        (MoodGrade::F, "MINE: only I wrote this")
    );
    assert_eq!(mine.day_photos(day.clone()).unwrap().len(), 1);
    assert_eq!(mine.day_reminders(day.clone()).unwrap().len(), 1);
    assert_eq!(
        mine.journal(None, 50).unwrap().len(),
        1,
        "a made-up day is in my journal"
    );
    mine.set_note(day.clone(), "MINE: changed".into()).unwrap();
    assert!(mine.keep_copy().unwrap());
    mine.clear_all().unwrap();
    drop(mine);
    let last = files_under(dir.path());
    for (name, bytes) in &its_files {
        assert!(
            last.get(name) == Some(bytes),
            "{name}, a file of Prototype Mode, was changed or removed by my own store"
        );
    }
}

#[test]
fn the_days_of_a_year_that_have_come_are_counted_through_today() {
    let so_far = |year, today: &str| days_so_far(year, today.into()).unwrap();
    assert_eq!(so_far(2026, "2026-12-24"), 358);
    assert_eq!(so_far(2024, "2024-03-01"), 61);
    assert_eq!(
        (so_far(2024, "2026-01-01"), so_far(2025, "2026-01-01")),
        (366, 365)
    );
    assert_eq!((so_far(2026, "2026-01-01"), so_far(2027, "2026-12-31")), (1, 0));
}

/// A kill after the days went and before their photos did: the next open removes the photos, once.
#[test]
fn clear_all_cut_short_is_finished_by_the_next_open() {
    let dir = tempfile::tempdir().unwrap();
    let at = |name: &str| dir.path().join(name).to_string_lossy().into_owned();
    std::fs::write(at("picked.jpg"), b"JPEG").unwrap();
    let day = "2026-03-01".to_owned();
    let open = || Kairo::open(at("kairo.db"), at("day-photos")).unwrap();
    {
        let kairo = open();
        kairo.set_mood(day.clone(), MoodGrade::A).unwrap();
        kairo.add_day_photo(day.clone(), at("picked.jpg")).unwrap();
        kairo.keep_copy().unwrap();
        let photos = kairo.photos().unwrap().names().unwrap();
        kairo.store().unwrap().clear_all_owing(&photos).unwrap();
        assert_eq!(kairo.day_photos(day.clone()).unwrap().len(), 1);
    }
    let kairo = open();
    assert!(
        kairo.entry(day.clone()).unwrap().is_none(),
        "the day is still there"
    );
    assert!(kairo.day_photos(day.clone()).unwrap().is_empty());
    assert!(!dir.path().join("kairo.db-copy").exists());
    assert!(kairo.store().unwrap().photos_owed().unwrap().is_empty());
    // Once: what is kept next is not cleared by a later open.
    kairo.set_mood(day.clone(), MoodGrade::B).unwrap();
    kairo.add_day_photo(day.clone(), at("picked.jpg")).unwrap();
    drop(kairo);
    let kairo = open();
    assert!(kairo.entry(day.clone()).unwrap().is_some());
    assert_eq!(kairo.day_photos(day).unwrap().len(), 1);
}

/// One that failed and said so is over: what the person writes next is theirs to keep.
#[test]
fn clear_all_that_failed_does_not_clear_what_is_written_after_it() {
    let dir = tempfile::tempdir().unwrap();
    let at = |name: &str| dir.path().join(name).to_string_lossy().into_owned();
    let kairo = Kairo::open(at("kairo.db"), at("day-photos")).unwrap();
    // A copy that will not go stops the clearing.
    std::fs::create_dir_all(dir.path().join("kairo.db-damaged").join("held")).unwrap();
    assert!(kairo.clear_all().is_err());
    let day = "2026-03-01".to_owned();
    kairo.set_mood(day.clone(), MoodGrade::A).unwrap();
    drop(kairo);
    let kairo = Kairo::open(at("kairo.db"), at("day-photos")).unwrap();
    assert!(
        kairo.entry(day).unwrap().is_some(),
        "a day written after a failed clear was cleared"
    );
}

#[test]
fn a_goal_on_no_day_changes_nothing() {
    let dir = tempfile::tempdir().unwrap();
    let at = |name: &str| dir.path().join(name).to_string_lossy().into_owned();
    let kairo = Kairo::open(at("kairo.db"), at("photos")).unwrap();
    let (real, none) = ("2026-02-28".to_owned(), "2026-02-29".to_owned());
    assert!(kairo.add_goal(none.clone(), "Run".into(), 0).is_err());
    assert!(
        kairo.day_goals(real.clone()).unwrap().is_empty(),
        "the goal was made all the same"
    );
    let id = kairo.add_goal(real.clone(), "Run".into(), 0).unwrap()[0]
        .id
        .clone();
    assert!(kairo.remove_goal(id, none).is_err());
    assert_eq!(
        kairo.day_goals(real).unwrap().len(),
        1,
        "the goal went all the same"
    );
}

/// The days go first and the photos after, and either all of it happened or the person is told what
/// did. Days that would not go once left the person with their days and none of their photos.
#[test]
fn clear_all_never_takes_the_photos_of_days_that_stay() {
    let day = "2026-06-17".to_owned();
    for stopped in ["the days", "a copy", "a photo"] {
        let dir = tempfile::tempdir().unwrap();
        let at = |name: &str| dir.path().join(name).to_string_lossy().into_owned();
        std::fs::write(at("picked.jpg"), b"JPEG").unwrap();
        let kairo = Kairo::open(at("kairo.db"), at("photos")).unwrap();
        kairo.set_mood(day.clone(), MoodGrade::B).unwrap();
        kairo.add_day_photo(day.clone(), at("picked.jpg")).unwrap();
        let stuck = dir.path().join("photos").join("2026-06-17.99.jpg");
        match stopped {
            "the days" => {
                let other = rusqlite::Connection::open(at("kairo.db")).unwrap();
                other
                    .execute_batch(
                        "CREATE TRIGGER no BEFORE DELETE ON mood_entries BEGIN SELECT RAISE(ABORT, 'no'); END",
                    )
                    .unwrap();
            }
            "a copy" => std::fs::create_dir_all(dir.path().join("kairo.db-damaged/held")).unwrap(),
            _ => std::fs::create_dir_all(stuck.join("held")).unwrap(),
        }
        let said = kairo.clear_all();
        if stopped == "a photo" {
            assert!(!said.unwrap(), "a photo stayed and nobody was told");
        } else {
            let said = said.unwrap_err().to_string();
            assert!(said.starts_with("Kairo could not clear your data."), "{said}");
        }
        let (entry, photos) = (
            kairo.entry(day.clone()).unwrap(),
            kairo.day_photos(day.clone()).unwrap(),
        );
        if stopped == "a photo" {
            // The days are gone, which is done, and what is left of the photos goes at the next open,
            // without touching what was written in between.
            assert!(entry.is_none());
            kairo.set_mood(day.clone(), MoodGrade::A).unwrap();
            drop(kairo);
            std::fs::remove_dir_all(&stuck).unwrap();
            std::fs::write(&stuck, b"JPEG").unwrap();
            let kairo = Kairo::open(at("kairo.db"), at("photos")).unwrap();
            assert!(
                kairo.entry(day.clone()).unwrap().is_some(),
                "a day written since was cleared"
            );
            assert!(
                kairo.day_photos(day.clone()).unwrap().is_empty(),
                "the photo is still there"
            );
        } else {
            assert!(entry.is_some());
            assert_eq!(photos.len(), 1, "{stopped} stayed and their photos went");
        }
    }
}

#[test]
fn made_up_days_are_not_read_in_among_real_ones() {
    let dir = tempfile::tempdir().unwrap();
    let at = |name: &str| dir.path().join(name).to_string_lossy().into_owned();
    let made_up = Kairo::open(at("made-up.db"), at("a")).unwrap();
    made_up.fill_prototype("2011-02-01".into()).unwrap();
    std::fs::write(at("made-up.json"), made_up.export_data().unwrap()).unwrap();
    let mine = Kairo::open(at("kairo.db"), at("b")).unwrap();
    mine.set_mood("2026-06-17".into(), MoodGrade::F).unwrap();
    assert!(mine.import_export(at("made-up.json")).is_err());
    assert_eq!(mine.journal(None, 10).unwrap().len(), 1);
    // A person's own file still reads in.
    std::fs::write(at("mine.json"), mine.export_data().unwrap()).unwrap();
    let other = Kairo::open(at("other.db"), at("c")).unwrap();
    assert_eq!(other.import_export(at("mine.json")).unwrap().days_added, 1);
}

/// A day still to come can be in the store, from a file or a clock set back. It stays, and says
/// nothing about how the year has been.
#[test]
fn days_still_to_come_are_kept_and_not_counted() {
    let dir = tempfile::tempdir().unwrap();
    let at = |name: &str| dir.path().join(name).to_string_lossy().into_owned();
    let kairo = Kairo::open(at("kairo.db"), at("photos")).unwrap();
    for (month, mood) in [(1, MoodGrade::C), (2, MoodGrade::D), (12, MoodGrade::APlus)] {
        for day in 1..=10 {
            kairo.set_mood(format!("2026-{month:02}-{day:02}"), mood).unwrap();
        }
    }
    let today = "2026-02-10".to_owned();
    let map = kairo.year_map(2026, today.clone()).unwrap();
    assert_eq!(map.days.len(), 30);
    assert_eq!(map.average.unwrap().percent, 65);
    assert!(map.months[11].average.is_none());
    assert!(kairo.year_insights(2026, today.clone()).unwrap().is_empty());
    let change = |today: &str| {
        kairo
            .average_change("2026-12-05".into(), Span::Year, today.into())
            .unwrap()
    };
    assert_eq!(change("2026-02-10"), None);
}

/// A photo that would not go stays on the list to remove, with the ones that went. With the day's
/// stamps ahead of the clock, a new photo once took the name of one that went, and the next open
/// removed it (found by an independent review, 2026-12-28).
#[test]
fn a_photo_added_after_a_clear_never_takes_a_name_still_to_be_removed() {
    let dir = tempfile::tempdir().unwrap();
    let at = |name: &str| dir.path().join(name).to_string_lossy().into_owned();
    let (day, ahead) = ("2026-03-01".to_owned(), 4_000_000_000_000_u64);
    std::fs::write(at("old.jpg"), b"OLD").unwrap();
    std::fs::write(at("new.jpg"), b"NEW").unwrap();
    let stuck = dir.path().join("photos").join(format!("{day}.{ahead}.jpg"));
    std::fs::create_dir_all(stuck.join("held")).unwrap();
    let open = || Kairo::open(at("kairo.db"), at("photos")).unwrap();
    let kairo = open();
    kairo.add_day_photo(day.clone(), at("old.jpg")).unwrap();
    assert!(!kairo.clear_all().unwrap());
    drop(kairo);
    // In the next run too, where only the list says which names were used.
    let new = open()
        .add_day_photo(day.clone(), at("new.jpg"))
        .unwrap()
        .pop()
        .unwrap();
    std::fs::remove_dir_all(&stuck).unwrap();
    std::fs::write(&stuck, b"OLD").unwrap();
    assert_eq!(open().day_photos(day).unwrap(), vec![new.clone()]);
    assert_eq!(std::fs::read(new).unwrap(), b"NEW");
}

/// Kairo once marked a clear under way in a file beside the store. One that outlived its clear took
/// what was written since, so whatever it says it clears nothing.
#[test]
fn a_mark_left_by_an_older_kairo_clears_nothing() {
    for said in ["", "\n", "\n2026-06-17.99.jpg"] {
        let dir = tempfile::tempdir().unwrap();
        let at = |name: &str| dir.path().join(name).to_string_lossy().into_owned();
        let day = "2026-06-17".to_owned();
        let open = || Kairo::open(at("kairo.db"), at("photos")).unwrap();
        open().set_mood(day.clone(), MoodGrade::B).unwrap();
        std::fs::write(at("kairo.db-clearing"), said).unwrap();
        assert!(open().entry(day).unwrap().is_some(), "{said:?} cleared a day");
        assert!(!dir.path().join("kairo.db-clearing").exists());
    }
}

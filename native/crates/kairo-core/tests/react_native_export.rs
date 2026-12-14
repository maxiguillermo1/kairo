//! The import against a file the React Native app's own code wrote.
//!
//! `fixtures/react-native-export.json` is made by `src/data/repositories/nativeImportFixture.test.js`
//! with that app's real storage functions, and that test fails when the app would write it differently.

// A test file: a failed unwrap is a failed test.
#![allow(clippy::unwrap_used)]

use kairo_core::{
    Day, GoalFrequency, GoalKind, GoalLength, GoalStatus, Habit, ImportSummary, LeftOut, Mood,
    ReactNativeExport, Store,
};

const FIXTURE: &str = include_str!("fixtures/react-native-export.json");
const START: i64 = 1_780_000_000_000;
const MINUTE: i64 = 60_000;

fn day(key: &str) -> Day {
    Day::parse(key).unwrap()
}

#[test]
fn everything_the_old_app_exported_is_on_the_phone_after_reading_it_in() {
    let export = ReactNativeExport::parse(FIXTURE).unwrap();
    let mut store = Store::open_in_memory().unwrap();
    let summary = store.import(&export).unwrap();
    assert_eq!(
        summary,
        ImportSummary {
            days_added: 3,
            days_changed: 0,
            check_offs_added: 2,
            habit_choices_changed: 1,
            reminders_added: 3,
            reminders_changed: 0,
            goals_added: 1,
            goals_changed: 0,
            left_out: LeftOut { unreadable: 0 },
        }
    );
    // The goal, as the old app made it: 30 days, a daily habit, every part made at once.
    let goals = store.goals().unwrap();
    assert_eq!(goals.len(), 1);
    let goal = &goals[0];
    assert_eq!(
        (goal.id.as_str(), goal.details.title.as_str()),
        ("goal-mppyfnds-onrcyk5r", "Run")
    );
    assert_eq!(
        goal.length,
        Some(GoalLength::Days(std::num::NonZeroU32::new(30).unwrap()))
    );
    assert_eq!(
        (
            goal.details.kind,
            goal.details.frequency,
            goal.details.target_value
        ),
        (GoalKind::Habit, GoalFrequency::Daily, 10.0)
    );
    assert_eq!(goal.status, GoalStatus::Active);
    assert_eq!(
        (goal.created_at_ms, goal.fields_at_ms, goal.details_at_ms),
        (START + 11 * MINUTE, START + 11 * MINUTE, START + 11 * MINUTE)
    );

    // Graded, then the note written a minute later: each part kept its own time.
    let first = store.entry(day("2026-05-01")).unwrap().unwrap();
    assert_eq!(
        (first.mood, first.note.as_str()),
        (Mood::B, "Walked by the river")
    );
    assert_eq!(
        (
            first.created_at_ms,
            first.mood_at_ms,
            first.note_at_ms,
            first.updated_at_ms
        ),
        (START, START, START + MINUTE, START + MINUTE)
    );
    // A grade and no note: the note was never written.
    let second = store.entry(day("2026-05-02")).unwrap().unwrap();
    assert_eq!(
        (second.mood, second.note.as_str(), second.note_at_ms),
        (Mood::APlus, "", 0)
    );
    // The grade changed after the note was written.
    let third = store.entry(day("2026-05-03")).unwrap().unwrap();
    assert_eq!((third.mood, third.note.as_str()), (Mood::C, "Slow day"));
    assert_eq!(
        (third.mood_at_ms, third.note_at_ms),
        (START + 4 * MINUTE, START + 3 * MINUTE)
    );
    assert_eq!(store.count().unwrap(), 3);
    let year: Vec<(String, Mood)> = store
        .year(2026)
        .unwrap()
        .into_iter()
        .map(|(d, m)| (d.key(), m))
        .collect();
    assert_eq!(
        year,
        vec![
            ("2026-05-01".to_owned(), Mood::B),
            ("2026-05-02".to_owned(), Mood::APlus),
            ("2026-05-03".to_owned(), Mood::C)
        ]
    );

    // Two habits checked on the first day. The one checked and cleared on the second is not checked.
    let checked = |key: &str| -> Vec<Habit> {
        store
            .habits_for(day(key))
            .unwrap()
            .into_iter()
            .filter(|h| h.checked)
            .map(|h| h.habit)
            .collect()
    };
    assert_eq!(checked("2026-05-01"), vec![Habit::Workout, Habit::ReadBook]);
    assert!(checked("2026-05-02").is_empty());
    let hidden: Vec<Habit> = store
        .habits_for(day("2026-05-01"))
        .unwrap()
        .into_iter()
        .filter(|h| !h.tracked)
        .map(|h| h.habit)
        .collect();
    assert_eq!(hidden, vec![Habit::NoJunkFood]);

    // Reminders in the order they were made, the done one done. The deleted one is not in the file.
    let reminders = |key: &str| -> Vec<(String, bool)> {
        store
            .reminders_for(day(key))
            .unwrap()
            .into_iter()
            .map(|r| (r.title, r.done))
            .collect()
    };
    assert_eq!(
        reminders("2026-05-01"),
        vec![
            ("Call the bank".to_owned(), true),
            ("Water the plants".to_owned(), false)
        ]
    );
    assert_eq!(
        reminders("2026-05-02"),
        vec![("Book the dentist".to_owned(), false)]
    );
    // The time of day set on the second reminder came in, with when it was set.
    let plants = &store.reminders_for(day("2026-05-01")).unwrap()[1];
    assert_eq!(
        (plants.remind_minutes, plants.remind_at_ms),
        (Some(9 * 60 + 30), START + 9 * MINUTE + 2)
    );
    let bank = &store.reminders_for(day("2026-05-01")).unwrap()[0];
    assert_eq!(bank.remind_minutes, None);
    assert!(bank.id.starts_with("task-"));
    assert_eq!(
        (bank.created_at_ms, bank.done_at_ms),
        (START + 7 * MINUTE, START + 9 * MINUTE)
    );

    // A change made here next orders after everything in the file, whatever the phone's clock reads.
    let changed = store.set_mood(day("2026-05-01"), Mood::A, 1).unwrap();
    assert!(changed.mood_at_ms > export.as_of_ms);

    // Reading the same file again changes nothing, and keeps the change made here.
    let again = store.import(&export).unwrap();
    assert_eq!(
        again,
        ImportSummary {
            left_out: export.left_out,
            ..ImportSummary::default()
        }
    );
    assert_eq!(store.entry(day("2026-05-01")).unwrap().unwrap().mood, Mood::A);
}

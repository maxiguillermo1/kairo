use proptest::prelude::*;
use serde_json::{Value, json};

use super::*;
use crate::{Entry, GoalCategory, GoalKind, GoalLength, GoalStatus, HabitDay};
use std::num::NonZeroU32;

const EXPORTED: i64 = 1_800_000_000_000;

fn day(key: &str) -> Day {
    Day::parse(key).unwrap()
}

/// An export file as the React Native app writes one: each part is JSON text inside `kv`.
fn file(as_of_ms: i64, parts: &[(&str, Value)]) -> String {
    let kv: Map<String, Value> = parts
        .iter()
        .map(|(key, value)| ((*key).to_owned(), Value::String(value.to_string())))
        .collect();
    json!({ "kind": KIND, "formatRevision": 1, "exportedAtMs": as_of_ms, "schemaMetaRaw": null, "kv": kv })
        .to_string()
}

fn parsed(parts: &[(&str, Value)]) -> ReactNativeExport {
    ReactNativeExport::parse(&file(EXPORTED, parts)).unwrap()
}

fn refused(json: &str) -> bool {
    matches!(ReactNativeExport::parse(json), Err(CoreError::BadImport(_)))
}

/// Every row of every table the import writes, and the change clock.
fn dump(store: &Store) -> Vec<String> {
    let mut out = Vec::new();
    for (table, order) in [
        ("mood_entries", "date"),
        ("removed_days", "date"),
        ("habit_checks", "date, habit_id"),
        ("habit_tracking", "habit_id"),
        ("reminders", "id"),
        ("goals", "id"),
        ("goal_progress", "goal_id, date"),
        ("kairo_meta", "key"),
    ] {
        let mut statement = store
            .conn
            .prepare(&format!("SELECT * FROM {table} ORDER BY {order}"))
            .unwrap();
        let columns = statement.column_count();
        let mut rows = statement.query([]).unwrap();
        while let Some(row) = rows.next().unwrap() {
            let cells: Vec<String> = (0..columns)
                .map(|index| format!("{:?}", row.get_ref(index).unwrap()))
                .collect();
            out.push(format!("{table}: {}", cells.join(", ")));
        }
    }
    out
}

fn habit(store: &Store, on: Day, habit: Habit) -> HabitDay {
    store
        .habits_for(on)
        .unwrap()
        .into_iter()
        .find(|state| state.habit == habit)
        .unwrap()
}

#[test]
fn a_file_that_is_not_a_kairo_export_is_refused() {
    let good = json!({ "kind": KIND, "formatRevision": 1, "exportedAtMs": EXPORTED, "kv": {} });
    assert!(ReactNativeExport::parse(&good.to_string()).is_ok());

    assert!(refused("not json"));
    assert!(refused("[]"));
    for (field, value) in [
        ("kind", json!("someone.elses.export")),
        ("formatRevision", json!(2)),
        ("exportedAtMs", json!("yesterday")),
        ("exportedAtMs", json!(0)),
        ("exportedAtMs", json!(7_258_118_400_000_i64)),
        ("kv", json!([])),
        ("kv", Value::Null),
    ] {
        let mut broken = good.clone();
        broken[field] = value.clone();
        assert!(
            refused(&broken.to_string()),
            "took a file whose {field} is {value}"
        );
    }
}

#[test]
fn a_whole_part_that_cannot_be_read_stops_the_import() {
    for key in [ENTRIES_KEY, HABITS_KEY, TRACKED_KEY] {
        let mut broken = json!({ "kind": KIND, "formatRevision": 1, "exportedAtMs": EXPORTED, "kv": {} });
        broken["kv"][key] = json!("{ cut off");
        assert!(refused(&broken.to_string()), "took a file whose {key} is cut off");
        broken["kv"][key] = json!(12);
        assert!(
            refused(&broken.to_string()),
            "took a file whose {key} is a number"
        );
        broken["kv"][key] = json!("\"words\"");
        assert!(
            refused(&broken.to_string()),
            "took a file whose {key} is the wrong shape"
        );
    }
}

#[test]
fn a_day_is_read_with_the_time_of_each_part() {
    let export = parsed(&[(
        ENTRIES_KEY,
        json!({
            "2026-03-01": { "date": "2026-03-01", "mood": "A+", "note": "  walked \n by the river ", "createdAt": 100, "updatedAt": 900, "moodAt": 400, "noteAt": 900 },
            // Written before parts had their own time: both changed when the day did.
            "2026-03-02": { "date": "2026-03-02", "mood": "C", "note": "old build", "createdAt": 100, "updatedAt": 700 },
            // An empty note with no time was never written.
            "2026-03-03": { "date": "2026-03-03", "mood": "F", "note": "", "createdAt": 100, "updatedAt": 700 },
            // A part time later than the day's own time is not a time.
            "2026-03-04": { "date": "2026-03-04", "mood": "B", "note": "x", "createdAt": 100, "updatedAt": 700, "moodAt": 701, "noteAt": 9_000 },
            // A note cleared at a known time keeps that time.
            "2026-03-05": { "date": "2026-03-05", "mood": "D", "note": "", "createdAt": 100, "updatedAt": 700, "moodAt": 300, "noteAt": 700 },
            "2026-03-06": { "date": "2026-03-06", "mood": "A", "note": "", "createdAt": 100, "updatedAt": 700, "moodAt": 700, "noteAt": 0 },
        }),
    )]);
    let read = |key: &str| export.days.iter().find(|d| d.day == day(key)).unwrap().clone();
    assert_eq!(
        read("2026-03-01"),
        ImportedDay {
            day: day("2026-03-01"),
            mood: Mood::APlus,
            note: "walked by the river".into(),
            created_at_ms: 100,
            mood_at_ms: 400,
            note_at_ms: 900
        }
    );
    assert_eq!(
        (read("2026-03-02").mood_at_ms, read("2026-03-02").note_at_ms),
        (700, 700)
    );
    assert_eq!(
        (read("2026-03-03").mood_at_ms, read("2026-03-03").note_at_ms),
        (700, 0)
    );
    assert_eq!(
        (read("2026-03-04").mood_at_ms, read("2026-03-04").note_at_ms),
        (700, 700)
    );
    assert_eq!(
        (read("2026-03-05").mood_at_ms, read("2026-03-05").note_at_ms),
        (300, 700)
    );
    assert_eq!(read("2026-03-06").note_at_ms, 0);
    assert_eq!(export.days.len(), 6);
    assert_eq!(export.left_out, LeftOut::default());
}

#[test]
fn a_day_that_breaks_the_rules_is_left_out_and_counted() {
    let good = json!({ "date": "2026-03-01", "mood": "B", "note": "", "createdAt": 100, "updatedAt": 200 });
    let broken = |field: &str, value: Value| {
        let mut entry = good.clone();
        entry[field] = value;
        entry
    };
    let export = parsed(&[(
        ENTRIES_KEY,
        json!({
            "2026-03-01": good,
            "2026-03-02": broken("date", json!("2026-03-02")).as_object().map(|_| json!({ "date": "2026-03-09", "mood": "B", "note": "", "createdAt": 1, "updatedAt": 2 })).unwrap(),
            "2026-02-30": { "date": "2026-02-30", "mood": "B", "note": "", "createdAt": 1, "updatedAt": 2 },
            "2026-03-03": { "date": "2026-03-03", "mood": "E", "note": "", "createdAt": 1, "updatedAt": 2 },
            "2026-03-04": { "date": "2026-03-04", "mood": "B", "note": 7, "createdAt": 1, "updatedAt": 2 },
            "2026-03-05": { "date": "2026-03-05", "mood": "B", "note": "", "createdAt": 3, "updatedAt": 2 },
            "2026-03-06": { "date": "2026-03-06", "mood": "B", "note": "", "createdAt": 1, "updatedAt": 7_258_118_400_000_i64 },
            "2026-03-07": { "date": "2026-03-07", "mood": "B", "note": "", "createdAt": 1.5, "updatedAt": 2 },
            "2026-03-08": { "date": "2026-03-08", "mood": "B", "note": "", "createdAt": "1", "updatedAt": 2 },
            "2026-03-10": "a day",
        }),
    )]);
    assert_eq!(export.days.len(), 1);
    assert_eq!(export.days[0].day, day("2026-03-01"));
    assert_eq!(export.left_out.unreadable, 9);
}

#[test]
fn check_offs_are_read_once_each_and_only_for_habits_and_days_that_exist() {
    let export = parsed(&[(
        HABITS_KEY,
        json!({ "v": 3, "toggleTotals": {}, "selections": {
            "2026-03-01": ["workout", "meditate", "workout"],
            "2026-03-02": ["juggling", 4, "read_book"],
            "2026-13-01": ["workout"],
            "2026-03-03": "workout",
        } }),
    )]);
    assert_eq!(
        export.check_offs,
        vec![
            ImportedCheckOff {
                day: day("2026-03-01"),
                habit: Habit::Workout,
                checked: true,
                at_ms: export.as_of_ms,
            },
            ImportedCheckOff {
                day: day("2026-03-01"),
                habit: Habit::Meditate,
                checked: true,
                at_ms: export.as_of_ms,
            },
            ImportedCheckOff {
                day: day("2026-03-02"),
                habit: Habit::ReadBook,
                checked: true,
                at_ms: export.as_of_ms,
            },
        ]
    );
    assert_eq!(export.left_out.unreadable, 4);
}

#[test]
fn a_habit_choice_is_read_only_where_the_file_says_something() {
    let all_but = |hidden: &[&str]| -> Value {
        Habit::ALL
            .iter()
            .map(|h| h.id())
            .filter(|id| !hidden.contains(id))
            .collect::<Vec<_>>()
            .into()
    };
    // Shown and never switched says nothing. Hidden with no time was hidden by the export.
    let export = parsed(&[(TRACKED_KEY, all_but(&["meditate"]))]);
    assert_eq!(
        export.tracking,
        vec![ImportedTracking {
            habit: Habit::Meditate,
            tracked: false,
            switched_at_ms: EXPORTED
        }]
    );
    // A switch with its own time keeps it, on or off.
    let export = parsed(&[
        (TRACKED_KEY, all_but(&["meditate"])),
        (
            TRACKED_TIMES_KEY,
            json!({ "meditate": 500, "workout": 800, "read_book": "soon" }),
        ),
    ]);
    assert_eq!(
        export.tracking,
        vec![
            ImportedTracking {
                habit: Habit::Workout,
                tracked: true,
                switched_at_ms: 800
            },
            ImportedTracking {
                habit: Habit::Meditate,
                tracked: false,
                switched_at_ms: 500
            },
        ]
    );
    // Switch times that cannot be read count as none, as the React Native app reads them.
    let mut cut =
        serde_json::from_str::<Value>(&file(EXPORTED, &[(TRACKED_KEY, all_but(&["meditate"]))])).unwrap();
    cut["kv"][TRACKED_TIMES_KEY] = json!("{ cut off");
    let export = ReactNativeExport::parse(&cut.to_string()).unwrap();
    assert_eq!(export.tracking.len(), 1);
    // No choice in the file at all: nothing to say.
    assert!(parsed(&[]).tracking.is_empty());
}

#[test]
fn reminders_are_read_from_each_days_list() {
    let long = "x".repeat(250);
    let export = parsed(&[
        (
            "kairo.tasks.day.2026-03-01",
            json!([
                { "id": "task-a", "title": "  Call the bank ", "done": true, "createdAt": 100, "doneAt": 400, "sortIndex": 0, "reminderMinutes": 570 },
                { "id": "task-b", "title": "Water the plants", "done": false, "createdAt": 200, "sortIndex": 1, "reminderMinutes": null, "remindAt": 900 },
                { "id": "task-c", "title": long, "done": "yes", "reminderMinutes": 1440 },
                { "id": "task-a", "title": "A second with the same id", "createdAt": 300 },
                { "id": "", "title": "No id", "createdAt": 300 },
                { "id": "task-d", "title": "   ", "createdAt": 300 },
                { "title": "No id at all" },
                "not a reminder",
            ]),
        ),
        (
            "kairo.tasks.day.2026-02-30",
            json!([{ "id": "task-e", "title": "On a day that is not one" }]),
        ),
        ("kairo.tasks.dayIndex", json!(["2026-03-01"])),
        ("kairo.tasks", json!({ "version": 1 })),
    ]);
    assert_eq!(
        export.reminders,
        vec![
            ImportedReminder {
                id: "task-a".into(),
                day: day("2026-03-01"),
                title: "Call the bank".into(),
                done: true,
                // A time of day with no time of its own was set when the reminder was made.
                remind_minutes: Some(570),
                created_at_ms: 100,
                done_at_ms: 400,
                remind_at_ms: 100,
                order_at_ms: 100,
                sort_index: 0
            },
            ImportedReminder {
                id: "task-b".into(),
                day: day("2026-03-01"),
                title: "Water the plants".into(),
                done: false,
                // A time of day taken away at a known time keeps that time.
                remind_minutes: None,
                created_at_ms: 200,
                done_at_ms: 200,
                remind_at_ms: 900,
                order_at_ms: 200,
                sort_index: 1
            },
            // No made time: there by the time of the export. The React Native app's 200 characters come in whole.
            ImportedReminder {
                id: "task-c".into(),
                day: day("2026-03-01"),
                title: "x".repeat(200),
                done: false,
                // The minute after the last minute of the day is not a time of day.
                remind_minutes: None,
                created_at_ms: EXPORTED,
                done_at_ms: EXPORTED,
                remind_at_ms: EXPORTED,
                order_at_ms: EXPORTED,
                sort_index: 2
            },
        ]
    );
    assert_eq!(export.left_out, LeftOut { unreadable: 6 });
    // The React Native app rounds a time of day to the minute and drops one outside the day.
    let minutes = |value: Value| {
        let item =
            json!({ "id": "task-a", "title": "Call the bank", "createdAt": 100, "reminderMinutes": value });
        parsed(&[("kairo.tasks.day.2026-03-01", json!([item]))]).reminders[0].remind_minutes
    };
    assert_eq!(minutes(json!(0)), Some(0));
    assert_eq!(minutes(json!(1439)), Some(1439));
    assert_eq!(minutes(json!(569.5)), Some(570));
    assert_eq!(minutes(json!(-1)), None);
    assert_eq!(minutes(json!(1439.5)), None);
    assert_eq!(minutes(json!("570")), None);

    let mut cut = serde_json::from_str::<Value>(&file(EXPORTED, &[])).unwrap();
    cut["kv"]["kairo.tasks.day.2026-03-01"] = json!("[ cut off");
    assert_eq!(
        ReactNativeExport::parse(&cut.to_string())
            .unwrap()
            .left_out
            .unreadable,
        1
    );
}

fn goal_file(goal: Value) -> ReactNativeExport {
    let id = goal["id"].as_str().unwrap_or("g").to_owned();
    parsed(&[(GOALS_KEY, json!({ "version": 2, "goalsById": { id: goal } }))])
}

#[test]
fn a_goal_is_read_as_the_react_native_app_loads_it() {
    let read = goal_file(json!({
        "id": "g1", "type": "average", "title": "  Sleep\nwell  ", "category": "wellness",
        "progress": { "targetValue": 8, "unit": "hours", "frequency": "daily", "currentValue": 999 },
        "notes": "n", "durationDays": 14.9, "status": "archived", "archivedAt": 900, "completedAt": 800,
        "createdAt": 100, "updatedAt": 1_000, "fieldsAt": 950, "statusAt": 900, "lengthAt": 5_000,
        "history": [
            { "date": "2026-03-01", "value": 7, "createdAt": 200 },
            { "date": "2026-03-01", "value": 6, "createdAt": 300, "note": "later" },
            { "date": "2026-03-02", "value": -2, "createdAt": 400 },
            { "date": "not a day", "value": 1 },
            { "date": "2026-03-03", "value": "7" },
        ],
    }));
    assert_eq!(read.left_out.unreadable, 2);
    let goal = &read.goals[0].goal;
    assert_eq!(goal.details.kind, GoalKind::Average);
    assert_eq!(goal.details.title, "Sleep well");
    assert_eq!(goal.details.category, GoalCategory::Wellness);
    assert_eq!(
        (goal.details.target_value, goal.details.unit.as_str()),
        (8.0, "hours")
    );
    assert_eq!(goal.length, Some(GoalLength::Days(NonZeroU32::new(14).unwrap())));
    assert_eq!(
        goal.status,
        GoalStatus::Paused {
            at_ms: 900,
            completed_at_ms: Some(800)
        }
    );
    // A part time after the fields' time is the fields' time; a missing one is too.
    assert_eq!(
        (
            goal.fields_at_ms,
            goal.status_at_ms,
            goal.length_at_ms,
            goal.details_at_ms
        ),
        (950, 900, 950, 950)
    );
    let logs: Vec<(String, f64, &str)> = read.goals[0]
        .logs
        .iter()
        .map(|l| (l.day.key(), l.value, l.note.as_str()))
        .collect();
    assert_eq!(
        logs,
        vec![
            ("2026-03-01".into(), 6.0, "later"),
            ("2026-03-02".into(), 0.0, "")
        ]
    );

    // `durationDays` null never ends, missing has no length; a goal with no title or id is not read.
    assert_eq!(
        goal_file(json!({ "id": "g", "title": "t", "durationDays": null })).goals[0]
            .goal
            .length,
        Some(GoalLength::NeverEnding)
    );
    assert_eq!(
        goal_file(json!({ "id": "g", "title": "t" })).goals[0].goal.length,
        None
    );
    assert_eq!(
        goal_file(json!({ "id": "g", "title": "   " }))
            .left_out
            .unreadable,
        1
    );
    assert_eq!(goal_file(json!({ "title": "t" })).left_out.unreadable, 1);
    assert_eq!(
        parsed(&[(GOALS_KEY, json!({ "version": 2 }))])
            .left_out
            .unreadable,
        1
    );
    assert!(
        ReactNativeExport::parse(&file(EXPORTED, &[]))
            .unwrap()
            .goals
            .is_empty()
    );
}

#[test]
fn a_goal_merges_part_by_part_and_day_by_day() {
    let mut store = Store::open_in_memory().unwrap();
    let base = json!({
        "id": "g1", "type": "habit", "title": "Run", "createdAt": 100, "updatedAt": 100, "durationDays": 30,
        "history": [{ "date": "2026-03-01", "value": 1, "createdAt": 100 }],
    });
    let summary = store.import(&goal_file(base.clone())).unwrap();
    assert_eq!((summary.goals_added, summary.goals_changed), (1, 0));

    // This phone pauses it later; the file renames it later still and logs a new day.
    store.pause_goal("g1", 2_000).unwrap();
    let mut newer = base.clone();
    newer["title"] = json!("Run far");
    newer["updatedAt"] = json!(3_000);
    newer["fieldsAt"] = json!(3_000);
    newer["detailsAt"] = json!(3_000);
    newer["statusAt"] = json!(100);
    newer["history"] = json!([
        { "date": "2026-03-01", "value": 1, "createdAt": 100 },
        { "date": "2026-03-02", "value": 1, "createdAt": 2_500 },
    ]);
    let summary = store.import(&goal_file(newer.clone())).unwrap();
    assert_eq!((summary.goals_added, summary.goals_changed), (0, 1));
    let goal = store.goal("g1").unwrap().unwrap();
    assert_eq!(goal.details.title, "Run far");
    assert!(
        matches!(goal.status, GoalStatus::Paused { .. }),
        "the later pause made here stands"
    );
    assert_eq!(store.goal_logs("g1").unwrap().len(), 2);

    // Read again, nothing changes.
    let summary = store.import(&goal_file(newer)).unwrap();
    assert_eq!((summary.goals_added, summary.goals_changed), (0, 0));

    // A goal deleted here stays deleted, whatever the file says.
    store.delete_goal("g1", 4_000).unwrap();
    let mut latest = base;
    latest["updatedAt"] = json!(9_000);
    latest["fieldsAt"] = json!(9_000);
    let summary = store.import(&goal_file(latest)).unwrap();
    assert_eq!((summary.goals_added, summary.goals_changed), (0, 0));
    assert_eq!(store.goal("g1").unwrap(), None);
}

fn everything() -> String {
    file(
        EXPORTED,
        &[
            (
                ENTRIES_KEY,
                json!({
                    "2026-03-01": { "date": "2026-03-01", "mood": "A", "note": "from the old app", "createdAt": 1_000, "updatedAt": 3_000, "moodAt": 2_000, "noteAt": 3_000 },
                    "2026-03-02": { "date": "2026-03-02", "mood": "D", "note": "", "createdAt": 4_000, "updatedAt": 4_000 },
                }),
            ),
            (
                HABITS_KEY,
                json!({ "v": 3, "toggleTotals": {}, "selections": { "2026-03-01": ["workout", "read_book"] } }),
            ),
            (
                TRACKED_KEY,
                json!([
                    "workout",
                    "read_book",
                    "drink_water",
                    "journaling",
                    "early_wake",
                    "no_junk_food"
                ]),
            ),
            (TRACKED_TIMES_KEY, json!({ "meditate": 5_000 })),
            (
                "kairo.tasks.day.2026-03-01",
                json!([
                    { "id": "task-a", "title": "Call the bank", "done": true, "createdAt": 6_000, "doneAt": 7_000 },
                    { "id": "task-b", "title": "Water the plants", "done": false, "createdAt": 6_500, "reminderMinutes": 480 },
                ]),
            ),
            (
                GOALS_KEY,
                json!({ "version": 2, "goalsById": { "g1": {
                    "id": "g1", "type": "habit", "title": "Run", "createdAt": 8_000, "updatedAt": 8_000,
                    "durationDays": 30, "history": [{ "date": "2026-03-01", "value": 1, "createdAt": 8_000 }],
                } } }),
            ),
        ],
    )
}

#[test]
fn a_file_read_into_an_empty_phone_brings_every_day_habit_and_reminder() {
    let mut store = Store::open_in_memory().unwrap();
    let export = ReactNativeExport::parse(&everything()).unwrap();
    let summary = store.import(&export).unwrap();
    assert_eq!(
        summary,
        ImportSummary {
            days_added: 2,
            days_changed: 0,
            check_offs_added: 2,
            habit_choices_changed: 1,
            reminders_added: 2,
            reminders_changed: 0,
            goals_added: 1,
            goals_changed: 0,
            left_out: LeftOut { unreadable: 0 },
        }
    );

    let first = store.entry(day("2026-03-01")).unwrap().unwrap();
    assert_eq!((first.mood, first.note.as_str()), (Mood::A, "from the old app"));
    assert_eq!(
        (
            first.created_at_ms,
            first.mood_at_ms,
            first.note_at_ms,
            first.updated_at_ms
        ),
        (1_000, 2_000, 3_000, 3_000)
    );
    let second = store.entry(day("2026-03-02")).unwrap().unwrap();
    assert_eq!(
        (
            second.mood,
            second.note.as_str(),
            second.note_at_ms,
            second.updated_at_ms
        ),
        (Mood::D, "", 0, 4_000)
    );
    assert_eq!(store.count().unwrap(), 2);

    let habits = store.habits_for(day("2026-03-01")).unwrap();
    let checked: Vec<Habit> = habits.iter().filter(|h| h.checked).map(|h| h.habit).collect();
    let hidden: Vec<Habit> = habits.iter().filter(|h| !h.tracked).map(|h| h.habit).collect();
    assert_eq!(checked, vec![Habit::Workout, Habit::ReadBook]);
    assert_eq!(hidden, vec![Habit::Meditate]);
    assert!(
        store
            .habits_for(day("2026-03-02"))
            .unwrap()
            .iter()
            .all(|h| !h.checked)
    );

    let reminders = store.reminders_for(day("2026-03-01")).unwrap();
    assert_eq!(
        reminders
            .iter()
            .map(|r| (r.remind_minutes, r.remind_at_ms))
            .collect::<Vec<_>>(),
        vec![(None, 6_000), (Some(480), 6_500)]
    );
    let shown: Vec<(&str, &str, bool, i64, i64)> = reminders
        .iter()
        .map(|r| {
            (
                r.id.as_str(),
                r.title.as_str(),
                r.done,
                r.created_at_ms,
                r.done_at_ms,
            )
        })
        .collect();
    assert_eq!(
        shown,
        vec![
            ("task-a", "Call the bank", true, 6_000, 7_000),
            ("task-b", "Water the plants", false, 6_500, 6_500)
        ]
    );
}

#[test]
fn the_same_file_read_twice_changes_nothing_the_second_time() {
    let mut store = Store::open_in_memory().unwrap();
    let export = ReactNativeExport::parse(&everything()).unwrap();
    store.import(&export).unwrap();
    let after_one = dump(&store);
    let again = store.import(&export).unwrap();
    assert_eq!(
        again,
        ImportSummary {
            left_out: export.left_out,
            ..ImportSummary::default()
        }
    );
    assert_eq!(dump(&store), after_one);
}

#[test]
fn each_part_of_a_day_goes_to_whichever_copy_is_newer() {
    let mut store = Store::open_in_memory().unwrap();
    let d = day("2026-03-01");
    // Here: the grade is older than the file's and the note is newer.
    store.set_mood(d, Mood::F, 1_500).unwrap();
    store.set_note(d, "written here later", 9_000).unwrap();
    let summary = store
        .import(&ReactNativeExport::parse(&everything()).unwrap())
        .unwrap();
    let entry = store.entry(d).unwrap().unwrap();
    assert_eq!((entry.mood, entry.note.as_str()), (Mood::A, "written here later"));
    assert_eq!(
        (
            entry.created_at_ms,
            entry.mood_at_ms,
            entry.note_at_ms,
            entry.updated_at_ms
        ),
        (1_000, 2_000, 9_000, 9_000)
    );
    assert_eq!((summary.days_added, summary.days_changed), (1, 1));

    // The other way round: the grade here is newer and the note is older.
    let mut store = Store::open_in_memory().unwrap();
    store.set_mood(d, Mood::F, 500).unwrap();
    store.set_note(d, "written here first", 600).unwrap();
    store.set_mood(d, Mood::C, 8_000).unwrap();
    store
        .import(&ReactNativeExport::parse(&everything()).unwrap())
        .unwrap();
    let entry = store.entry(d).unwrap().unwrap();
    assert_eq!((entry.mood, entry.note.as_str()), (Mood::C, "from the old app"));
    assert_eq!(
        (
            entry.created_at_ms,
            entry.mood_at_ms,
            entry.note_at_ms,
            entry.updated_at_ms
        ),
        (500, 8_000, 3_000, 8_000)
    );
}

#[test]
fn a_day_here_that_is_newer_in_both_parts_is_left_as_it_is_and_not_counted() {
    let mut store = Store::open_in_memory().unwrap();
    let d = day("2026-03-01");
    store.set_mood(d, Mood::F, 8_000).unwrap();
    store.set_note(d, "here", 9_000).unwrap();
    let before = store.entry(d).unwrap().unwrap();
    let summary = store
        .import(&ReactNativeExport::parse(&everything()).unwrap())
        .unwrap();
    let after = store.entry(d).unwrap().unwrap();
    assert_eq!(
        after,
        Entry {
            created_at_ms: 1_000,
            ..before
        }
    );
    assert_eq!(summary.days_changed, 0);
}

#[test]
fn a_day_removed_here_stays_removed_when_an_older_file_is_read_again() {
    let d = day("2026-03-01");
    let export = ReactNativeExport::parse(&everything()).unwrap();
    let mut store = Store::open_in_memory().unwrap();
    store.import(&export).unwrap();
    assert!(store.delete_day(d, 10).unwrap());
    let removed_at_ms = store.change_clock().unwrap().last_ms();

    let summary = store.import(&export).unwrap();
    assert_eq!(
        store.entry(d).unwrap(),
        None,
        "a day removed here came back from an older file"
    );
    assert_eq!((summary.days_added, summary.days_changed), (0, 0));
    assert_eq!(store.count().unwrap(), 1);

    // A file whose copy of the day changed before the removal: still removed. At the removal's own
    // moment or after it: the day is live again, as a change on another phone would make it.
    let with_note_at = |note_at_ms: i64| {
        let entry = json!({ "date": "2026-03-01", "mood": "A", "note": "written on the old phone", "createdAt": 1_000, "updatedAt": note_at_ms, "moodAt": 2_000, "noteAt": note_at_ms });
        ReactNativeExport::parse(&file(
            removed_at_ms + 50,
            &[(ENTRIES_KEY, json!({ "2026-03-01": entry }))],
        ))
        .unwrap()
    };
    store.import(&with_note_at(removed_at_ms - 1)).unwrap();
    assert_eq!(store.entry(d).unwrap(), None);
    let summary = store.import(&with_note_at(removed_at_ms)).unwrap();
    let back = store.entry(d).unwrap().unwrap();
    assert_eq!(
        (back.mood, back.note.as_str()),
        (Mood::A, "written on the old phone")
    );
    assert_eq!(summary.days_added, 1);
    // Live again, and the time of the removal is still kept: the copy from before it is as old as
    // it was, so reading that file now changes nothing, where it used to be merged into the live day.
    assert!(dump(&store).iter().any(|row| row.starts_with("removed_days")));
    let before = dump(&store);
    let older = store.import(&with_note_at(removed_at_ms - 1)).unwrap();
    assert_eq!((older.days_added, older.days_changed), (0, 0));
    assert_eq!(dump(&store), before);
    assert!(store.delete_day(d, 10).unwrap());
    assert_eq!(store.entry(d).unwrap(), None);
}

#[test]
fn a_note_from_before_a_removal_does_not_ride_back_in_on_a_later_grade() {
    // Removed here. On the old phone the day kept its old note and was graded again afterwards.
    let d = day("2026-03-01");
    let mut store = Store::open_in_memory().unwrap();
    store.set_mood(d, Mood::C, 500).unwrap();
    store.set_note(d, "removed with the day", 600).unwrap();
    assert!(store.delete_day(d, 1_000).unwrap());
    let entry = json!({ "date": "2026-03-01", "mood": "B", "note": "removed with the day", "createdAt": 400, "updatedAt": 1_200, "moodAt": 1_200, "noteAt": 600 });
    let regraded =
        ReactNativeExport::parse(&file(2_000, &[(ENTRIES_KEY, json!({ "2026-03-01": entry }))])).unwrap();
    store.import(&regraded).unwrap();
    let back = store.entry(d).unwrap().unwrap();
    // The grade is newer than the removal and brings the day back. The note is not, and stays gone.
    assert_eq!((back.mood, back.note.as_str(), back.note_at_ms), (Mood::B, "", 0));
    // The same holds when the day was graded again here first.
    let mut store = Store::open_in_memory().unwrap();
    store.set_mood(d, Mood::C, 500).unwrap();
    store.set_note(d, "removed with the day", 600).unwrap();
    assert!(store.delete_day(d, 1_000).unwrap());
    store.set_mood(d, Mood::A, 1_100).unwrap();
    store.import(&regraded).unwrap();
    let back = store.entry(d).unwrap().unwrap();
    assert_eq!((back.mood, back.note.as_str()), (Mood::B, ""));
}

#[test]
fn a_check_off_cleared_here_after_the_export_stays_cleared() {
    let d = day("2026-03-01");
    let export = ReactNativeExport::parse(&everything()).unwrap();

    let mut store = Store::open_in_memory().unwrap();
    store
        .set_habit_checked(d, Habit::Workout, true, EXPORTED + 10)
        .unwrap();
    store
        .set_habit_checked(d, Habit::Workout, false, EXPORTED + 20)
        .unwrap();
    let summary = store.import(&export).unwrap();
    assert!(!habit(&store, d, Habit::Workout).checked);
    assert!(habit(&store, d, Habit::ReadBook).checked);
    assert_eq!(summary.check_offs_added, 1);

    // Cleared before the export was made: the file saw it checked after that.
    let mut store = Store::open_in_memory().unwrap();
    store.set_habit_checked(d, Habit::Workout, true, 10).unwrap();
    store.set_habit_checked(d, Habit::Workout, false, 20).unwrap();
    let summary = store.import(&export).unwrap();
    assert!(habit(&store, d, Habit::Workout).checked);
    assert_eq!(summary.check_offs_added, 2);

    // Checked here already: still checked, and not counted as new.
    let mut store = Store::open_in_memory().unwrap();
    store.set_habit_checked(d, Habit::Workout, true, 10).unwrap();
    let summary = store.import(&export).unwrap();
    assert!(habit(&store, d, Habit::Workout).checked);
    assert_eq!(summary.check_offs_added, 1);
}

#[test]
fn a_habit_shows_or_hides_by_whichever_switch_is_newer() {
    let d = day("2026-03-01");
    let export = ReactNativeExport::parse(&everything()).unwrap();

    // Hidden here, shown again here after the file hid it: the later switch here stands.
    let mut store = Store::open_in_memory().unwrap();
    store.set_habit_tracked(Habit::Meditate, false, 5_500).unwrap();
    store.set_habit_tracked(Habit::Meditate, true, 6_000).unwrap();
    let summary = store.import(&export).unwrap();
    assert!(habit(&store, d, Habit::Meditate).tracked);
    assert_eq!(summary.habit_choices_changed, 0);

    // Switched here before the file hid it: the file's later switch wins.
    let mut store = Store::open_in_memory().unwrap();
    store.set_habit_tracked(Habit::Meditate, false, 100).unwrap();
    store.set_habit_tracked(Habit::Meditate, true, 200).unwrap();
    let summary = store.import(&export).unwrap();
    assert!(!habit(&store, d, Habit::Meditate).tracked);
    assert_eq!(summary.habit_choices_changed, 1);
}

#[test]
fn a_reminder_is_done_or_open_by_whichever_copy_is_newer_and_a_delete_here_stands() {
    let d = day("2026-03-01");
    let export = ReactNativeExport::parse(&everything()).unwrap();
    let done = |store: &Store, id: &str| {
        store
            .reminders_for(d)
            .unwrap()
            .into_iter()
            .find(|r| r.id == id)
            .map(|r| r.done)
    };

    let mut store = Store::open_in_memory().unwrap();
    store.import(&export).unwrap();
    // Marked open here after the file marked it done, and the other deleted here.
    store.set_reminder_done("task-a", false, 10).unwrap();
    store.delete_reminder("task-b", 10).unwrap();
    let summary = store.import(&export).unwrap();
    assert_eq!(done(&store, "task-a"), Some(false));
    assert_eq!(
        done(&store, "task-b"),
        None,
        "a reminder deleted here came back from an older file"
    );
    assert_eq!((summary.reminders_added, summary.reminders_changed), (0, 0));

    // A newer file, made after those changes, marks the first done again and the second done too.
    let newer = ReactNativeExport::parse(&file(
        EXPORTED * 2,
        &[(
            "kairo.tasks.day.2026-03-01",
            json!([
                { "id": "task-a", "title": "Call the bank", "done": true, "createdAt": 6_000, "doneAt": EXPORTED + 500 },
                { "id": "task-b", "title": "Water the plants", "done": true, "createdAt": 6_500, "doneAt": EXPORTED + 600 },
            ]),
        )],
    ))
    .unwrap();
    let summary = store.import(&newer).unwrap();
    assert_eq!(done(&store, "task-a"), Some(true));
    assert_eq!(
        done(&store, "task-b"),
        Some(true),
        "a reminder marked done after the delete stayed deleted"
    );
    assert_eq!(summary.reminders_changed, 2);
}

#[test]
fn a_reminders_time_of_day_goes_to_whichever_copy_is_newer() {
    let d = day("2026-03-01");
    let with_time = |as_of_ms: i64, minutes: Value, remind_at_ms: i64| {
        let item = json!({ "id": "task-b", "title": "Water the plants", "done": false, "createdAt": 6_500, "reminderMinutes": minutes, "remindAt": remind_at_ms });
        ReactNativeExport::parse(&file(as_of_ms, &[("kairo.tasks.day.2026-03-01", json!([item]))])).unwrap()
    };
    let time_of = |store: &Store| {
        store
            .reminders_for(d)
            .unwrap()
            .into_iter()
            .find(|r| r.id == "task-b")
            .map(|r| r.remind_minutes)
    };
    let mut store = Store::open_in_memory().unwrap();
    store
        .import(&ReactNativeExport::parse(&everything()).unwrap())
        .unwrap();
    assert_eq!(time_of(&store), Some(Some(480)));

    // Changed here after the file: the change here stands when the file is read again.
    store.set_reminder_time("task-b", Some(600), 10).unwrap();
    let changed_at_ms = store.change_clock().unwrap().last_ms();
    store
        .import(&ReactNativeExport::parse(&everything()).unwrap())
        .unwrap();
    assert_eq!(time_of(&store), Some(Some(600)));
    // A file that took the time away later wins, and one that set it earlier does not.
    store
        .import(&with_time(changed_at_ms + 50, json!(720), changed_at_ms - 1))
        .unwrap();
    assert_eq!(time_of(&store), Some(Some(600)));
    let summary = store
        .import(&with_time(changed_at_ms + 50, Value::Null, changed_at_ms + 1))
        .unwrap();
    assert_eq!(time_of(&store), Some(None));
    assert_eq!(summary.reminders_changed, 1);

    // Deleted here, then given a time of day on the old phone after that: it is kept, with the time.
    store.delete_reminder("task-b", 10).unwrap();
    let deleted_at_ms = store.change_clock().unwrap().last_ms();
    store
        .import(&with_time(deleted_at_ms + 50, json!(480), deleted_at_ms - 1))
        .unwrap();
    assert_eq!(
        time_of(&store),
        None,
        "a time of day set before the delete brought the reminder back"
    );
    store
        .import(&with_time(deleted_at_ms + 50, json!(480), deleted_at_ms))
        .unwrap();
    assert_eq!(time_of(&store), Some(Some(480)));
}

#[test]
fn a_reminder_deleted_and_marked_done_at_the_same_moment_is_kept() {
    let d = day("2026-03-01");
    let mut store = Store::open_in_memory().unwrap();
    store
        .import(&ReactNativeExport::parse(&everything()).unwrap())
        .unwrap();
    store.delete_reminder("task-b", 10).unwrap();
    let deleted_at_ms = store.change_clock().unwrap().last_ms();
    let reminder = |done_at_ms: i64| {
        let item = json!({ "id": "task-b", "title": "Water the plants", "done": true, "createdAt": 6_500, "doneAt": done_at_ms });
        ReactNativeExport::parse(&file(
            deleted_at_ms + 5,
            &[("kairo.tasks.day.2026-03-01", json!([item]))],
        ))
        .unwrap()
    };
    store.import(&reminder(deleted_at_ms - 1)).unwrap();
    assert_eq!(
        store.reminders_for(d).unwrap().len(),
        1,
        "a change from before the delete brought it back"
    );
    store.import(&reminder(deleted_at_ms)).unwrap();
    let back = store.reminders_for(d).unwrap();
    assert_eq!(
        back.len(),
        2,
        "the delete won a tie with a change that keeps the reminder"
    );
    assert!(back.iter().any(|r| r.id == "task-b" && r.done));
}

#[test]
fn a_file_from_a_phone_whose_clock_was_set_back_speaks_for_its_newest_change() {
    // The phone stamped changes up to 90,000 and then its clock went back, so the file says it was
    // made at 10,000. Its check-offs and its hidden habit were so as of 90,000.
    let d = day("2026-03-01");
    let export = ReactNativeExport::parse(&file(
        10_000,
        &[
            (CHANGE_CLOCK_KEY, json!(90_000)),
            (ENTRIES_KEY, json!({ "2026-03-01": { "date": "2026-03-01", "mood": "B", "note": "", "createdAt": 50_000, "updatedAt": 50_000 } })),
            (HABITS_KEY, json!({ "v": 3, "selections": { "2026-03-01": ["workout"] } })),
            (TRACKED_KEY, json!(["workout"])),
        ],
    ))
    .unwrap();
    assert_eq!(export.as_of_ms, 90_000);
    assert!(
        export
            .tracking
            .iter()
            .all(|t| !t.tracked && t.switched_at_ms == 90_000)
    );

    // A clear made here at 60,000 is older than what the file saw.
    let mut store = Store::open_in_memory().unwrap();
    store.set_habit_checked(d, Habit::Workout, true, 59_000).unwrap();
    store.set_habit_checked(d, Habit::Workout, false, 60_000).unwrap();
    store.import(&export).unwrap();
    assert!(habit(&store, d, Habit::Workout).checked);
    assert_eq!(store.set_mood(d, Mood::A, 1).unwrap().mood_at_ms, 90_001);

    // A change clock the file holds in a form that is not a time is passed over.
    let mut odd = serde_json::from_str::<Value>(&file(10_000, &[])).unwrap();
    odd["kv"][CHANGE_CLOCK_KEY] = json!("soon");
    assert_eq!(
        ReactNativeExport::parse(&odd.to_string()).unwrap().as_of_ms,
        10_000
    );
}

#[test]
fn a_change_in_the_file_later_than_the_file_itself_still_moves_the_clock() {
    // No change clock in the file, and a day stamped after the file says it was made.
    let d = day("2026-03-01");
    let export = ReactNativeExport::parse(&file(
        10_000,
        &[
            (ENTRIES_KEY, json!({ "2026-03-01": { "date": "2026-03-01", "mood": "B", "note": "x", "createdAt": 40_000, "updatedAt": 50_000, "moodAt": 45_000, "noteAt": 50_000 } })),
            (TRACKED_KEY, json!(["workout", "read_book", "meditate", "drink_water", "journaling", "early_wake"])),
            (TRACKED_TIMES_KEY, json!({ "no_junk_food": 70_000 })),
            ("kairo.tasks.day.2026-03-01", json!([{ "id": "task-a", "title": "Call the bank", "done": true, "createdAt": 20_000, "doneAt": 80_000, "reminderMinutes": 60, "remindAt": 85_000 }])),
        ],
    ))
    .unwrap();
    for (leave_out, newest) in [
        ("nothing", 85_000),
        ("reminders", 70_000),
        ("reminders and habits", 50_000),
    ] {
        let mut export = export.clone();
        if leave_out.contains("reminders") {
            export.reminders.clear();
        }
        if leave_out.contains("habits") {
            export.tracking.clear();
        }
        let mut store = Store::open_in_memory().unwrap();
        store.import(&export).unwrap();
        assert_eq!(
            store.set_mood(d, Mood::A, 1).unwrap().mood_at_ms,
            newest + 1,
            "without {leave_out}"
        );
    }
}

#[test]
fn a_change_made_here_after_reading_a_file_orders_after_everything_in_it() {
    let mut store = Store::open_in_memory().unwrap();
    store
        .import(&ReactNativeExport::parse(&everything()).unwrap())
        .unwrap();
    // The phone's clock reads far earlier than the file's times.
    let entry = store.set_mood(day("2026-03-01"), Mood::F, 5).unwrap();
    assert_eq!(entry.mood_at_ms, EXPORTED + 1);
    let export = ReactNativeExport::parse(&everything()).unwrap();
    store.import(&export).unwrap();
    assert_eq!(store.entry(day("2026-03-01")).unwrap().unwrap().mood, Mood::F);
}

// Two files, as two old phones would write them, read in either order leave the same data, and
// each part ends as its newest copy. Times come from a small range so equal times happen.

const DAYS: [&str; 3] = ["2026-03-01", "2026-03-02", "2026-03-03"];
const GRADES: [&str; 6] = ["A+", "A", "B", "C", "D", "F"];
const REMINDERS: [(&str, &str, i64); 3] = [
    ("task-a", "2026-03-01", 3),
    ("task-b", "2026-03-01", 5),
    ("task-c", "2026-03-02", 2),
];

/// A reminder, whether it is done and when that changed, and its time of day and when that changed.
type ReminderCopy = (usize, bool, Option<i64>, Option<u16>, Option<i64>);

#[derive(Debug, Clone)]
struct Phone {
    as_of_ms: i64,
    days: Vec<(usize, usize, u8, i64, i64, i64)>,
    check_offs: Vec<(usize, usize)>,
    /// A habit, whether it shows, and when it was switched if the file says.
    switches: Vec<(usize, bool, Option<i64>)>,
    reminders: Vec<ReminderCopy>,
    goals: Vec<GoalCopy>,
}

/// Two goal ids, few titles, statuses, lengths and times, so two files often hold the same goal
/// with parts changed at the same moment.
#[derive(Debug, Clone)]
struct GoalCopy {
    which: usize,
    title: usize,
    status: usize,
    length: usize,
    created: i64,
    /// Status, length and details times, each 0 for "not in the file".
    parts: (i64, i64, i64),
    fields: i64,
    logs: Vec<(usize, u8, i64)>,
}

fn goal_copy() -> impl Strategy<Value = GoalCopy> {
    (
        (0..2_usize, 0..3_usize, 0..3_usize, 0..3_usize, 1_i64..3),
        (0_i64..5, 0_i64..5, 0_i64..5),
        1_i64..6,
        proptest::collection::vec((0..3_usize, 0..3_u8, 1_i64..6), 0..4),
    )
        .prop_map(
            |((which, title, status, length, created), parts, fields, logs)| GoalCopy {
                which,
                title,
                status,
                length,
                created,
                parts,
                fields,
                logs,
            },
        )
}

fn phone() -> impl Strategy<Value = Phone> {
    (
        20_i64..24,
        proptest::collection::vec(
            (0..3_usize, 0..6_usize, 0..3_u8, 1_i64..6, 1_i64..12, 0_i64..12),
            0..4,
        ),
        proptest::collection::vec((0..3_usize, 0..7_usize), 0..5),
        // Few habits and few times, so two files often switch the same habit at the same time.
        proptest::collection::vec((0..3_usize, any::<bool>(), proptest::option::of(1_i64..4)), 0..3),
        proptest::collection::vec(
            (
                0..3_usize,
                any::<bool>(),
                proptest::option::of(1_i64..12),
                proptest::option::of(0_u16..3),
                proptest::option::of(1_i64..6),
            ),
            0..4,
        ),
        proptest::collection::vec(goal_copy(), 0..3),
    )
        .prop_map(|(as_of_ms, days, check_offs, switches, reminders, goals)| Phone {
            as_of_ms,
            days,
            check_offs,
            switches,
            reminders,
            goals,
        })
}

fn written(phone: &Phone) -> ReactNativeExport {
    let mut entries = Map::new();
    for (which, grade, note, created, mood_at, note_at) in &phone.days {
        let updated = (*mood_at).max(*note_at).max(*created);
        let note = ["", "one note", "another note"][usize::from(*note)];
        entries.insert(
            DAYS[*which].to_owned(),
            json!({ "date": DAYS[*which], "mood": GRADES[*grade], "note": note, "createdAt": created, "updatedAt": updated, "moodAt": mood_at, "noteAt": note_at }),
        );
    }
    let mut selections: Map<String, Value> = Map::new();
    for (which, habit) in &phone.check_offs {
        let ids = selections.entry(DAYS[*which]).or_insert_with(|| json!([]));
        ids.as_array_mut().unwrap().push(json!(Habit::ALL[*habit].id()));
    }
    let mut switched: Vec<(usize, bool, Option<i64>)> = Vec::new();
    for switch in &phone.switches {
        if switched.iter().all(|(habit, _, _)| *habit != switch.0) {
            switched.push(*switch);
        }
    }
    let hidden: Vec<&str> = switched
        .iter()
        .filter(|(_, tracked, _)| !tracked)
        .map(|(habit, _, _)| Habit::ALL[*habit].id())
        .collect();
    let tracked: Vec<&str> = Habit::ALL
        .iter()
        .map(|h| h.id())
        .filter(|id| !hidden.contains(id))
        .collect();
    let mut times = Map::new();
    for (habit, _, at) in &switched {
        if let Some(at) = at {
            times.insert(Habit::ALL[*habit].id().to_owned(), json!(at));
        }
    }
    let mut by_day: std::collections::BTreeMap<&str, Vec<Value>> = std::collections::BTreeMap::new();
    let mut seen = Vec::new();
    for (which, done, done_at, minutes, remind_at) in &phone.reminders {
        if seen.contains(which) {
            continue;
        }
        seen.push(*which);
        let (id, on, created) = REMINDERS[*which];
        let mut item =
            json!({ "id": id, "title": format!("Reminder {id}"), "done": done, "createdAt": created });
        if let Some(done_at) = done_at {
            item["doneAt"] = json!(done_at);
        }
        item["reminderMinutes"] = json!(minutes);
        if let Some(remind_at) = remind_at {
            item["remindAt"] = json!(remind_at);
        }
        by_day.entry(on).or_default().push(item);
    }
    let keys: Vec<(String, Value)> = by_day
        .into_iter()
        .map(|(on, items)| (format!("{DAY_REMINDERS_PREFIX}{on}"), Value::Array(items)))
        .collect();
    let mut parts: Vec<(&str, Value)> = vec![
        (ENTRIES_KEY, Value::Object(entries)),
        (
            HABITS_KEY,
            json!({ "v": 3, "selections": selections, "toggleTotals": {} }),
        ),
        (TRACKED_KEY, json!(tracked)),
        (TRACKED_TIMES_KEY, Value::Object(times)),
    ];
    parts.extend(keys.iter().map(|(key, value)| (key.as_str(), value.clone())));
    let mut goals = Map::new();
    for copy in &phone.goals {
        let id = ["goal-a", "goal-b"][copy.which];
        if goals.contains_key(id) {
            continue;
        }
        let fields = copy.created + copy.fields;
        let (title, status) = (
            ["Run", "Read", "Rest"][copy.title],
            ["active", "completed", "archived"][copy.status],
        );
        let history: Vec<Value> = copy
            .logs
            .iter()
            .map(|(on, value, at)| json!({ "date": DAYS[*on], "value": value, "createdAt": at }))
            .collect();
        let mut goal = json!({
            "id": id, "type": "habit", "title": title,
            "status": status,
            "createdAt": copy.created, "updatedAt": fields + 1, "fieldsAt": fields,
            "history": history,
        });
        match copy.length {
            0 => {}
            1 => goal["durationDays"] = Value::Null,
            _ => goal["durationDays"] = json!(30),
        }
        for (name, at) in [
            ("statusAt", copy.parts.0),
            ("lengthAt", copy.parts.1),
            ("detailsAt", copy.parts.2),
        ] {
            if at > 0 {
                goal[name] = json!(at);
            }
        }
        goals.insert(id.to_owned(), goal);
    }
    let goals = json!({ "version": 2, "goalsById": goals });
    parts.push((GOALS_KEY, goals));
    let export = ReactNativeExport::parse(&file(phone.as_of_ms, &parts)).unwrap();
    assert_eq!(
        export.left_out.unreadable, 0,
        "the test wrote a file the import could not read"
    );
    export
}

proptest! {
    #![proptest_config(ProptestConfig::with_cases(400))]

    #[test]
    fn two_files_read_in_either_order_leave_the_same_data(one in phone(), two in phone()) {
        let (one, two) = (written(&one), written(&two));
        let mut first = Store::open_in_memory().unwrap();
        first.import(&one).unwrap();
        first.import(&two).unwrap();
        let mut second = Store::open_in_memory().unwrap();
        second.import(&two).unwrap();
        second.import(&one).unwrap();
        prop_assert_eq!(dump(&first), dump(&second));

        // Reading either again changes nothing.
        let settled = dump(&first);
        first.import(&one).unwrap();
        first.import(&two).unwrap();
        prop_assert_eq!(dump(&first), settled);

        // Each part of each day is its newest copy, and the day's own times follow from its parts.
        for key in DAYS {
            let copies: Vec<&ImportedDay> = one.days.iter().chain(&two.days).filter(|d| d.day == day(key)).collect();
            let entry = first.entry(day(key)).unwrap();
            prop_assert_eq!(entry.is_some(), !copies.is_empty());
            if let Some(entry) = entry {
                let grade = copies.iter().map(|d| (d.mood_at_ms, d.mood.as_str())).max().unwrap();
                let note = copies.iter().map(|d| (d.note_at_ms, d.note.as_str())).max().unwrap();
                prop_assert_eq!((entry.mood_at_ms, entry.mood.as_str()), grade);
                prop_assert_eq!((entry.note_at_ms, entry.note.as_str()), note);
                prop_assert_eq!(entry.created_at_ms, copies.iter().map(|d| d.created_at_ms).min().unwrap());
                prop_assert_eq!(entry.updated_at_ms, entry.mood_at_ms.max(entry.note_at_ms));
            }
            // A habit either file checked is checked.
            for state in first.habits_for(day(key)).unwrap() {
                let in_a_file = one.check_offs.iter().chain(&two.check_offs).any(|c| c.day == day(key) && c.habit == state.habit);
                prop_assert_eq!(state.checked, in_a_file);
                let switches = one.tracking.iter().chain(&two.tracking).filter(|t| t.habit == state.habit);
                let newest = switches.map(|t| (t.switched_at_ms, t.tracked)).max();
                prop_assert_eq!(state.tracked, newest.is_none_or(|(_, tracked)| tracked));
            }
            for reminder in first.reminders_for(day(key)).unwrap() {
                let copies = one.reminders.iter().chain(&two.reminders).filter(|r| r.id == reminder.id);
                let newest = copies.clone().map(|r| (r.done_at_ms, r.done)).max().unwrap();
                prop_assert_eq!((reminder.done_at_ms, reminder.done), newest);
                let time_of_day = copies.map(|r| (r.remind_at_ms, r.remind_minutes)).max().unwrap();
                prop_assert_eq!((reminder.remind_at_ms, reminder.remind_minutes), time_of_day);
            }
        }
        let read: usize = DAYS.iter().map(|key| first.reminders_for(day(key)).unwrap().len()).sum();
        let mut ids: Vec<&str> = one.reminders.iter().chain(&two.reminders).map(|r| r.id.as_str()).collect();
        ids.sort_unstable();
        ids.dedup();
        prop_assert_eq!(read, ids.len());

        // The next change here orders after every time in both files, whatever the phone's clock reads.
        let newest = first.change_clock().unwrap().last_ms();
        prop_assert!(newest >= one.as_of_ms.max(two.as_of_ms));
        let at = first.set_mood(day("2026-03-09"), Mood::APlus, 1).unwrap().updated_at_ms;
        let made = first.set_note(day("2026-03-09"), "made here", 1).unwrap();
        prop_assert!(at > newest && made.note_at_ms > at);
    }
}

/// What the export file carries of a store: every day, check-off, switch and reminder, with the
/// times they last changed. A reminder's title time and deleted rows are not in the file.
fn carried(store: &Store) -> Vec<String> {
    let mut out = Vec::new();
    for query in [
        "SELECT * FROM mood_entries ORDER BY date",
        "SELECT date, habit_id FROM habit_checks WHERE checked = 1 ORDER BY date, habit_id",
        "SELECT * FROM habit_tracking ORDER BY habit_id",
        "SELECT id, date, title, done, remind_minutes, sort_index, created_at_ms, done_at_ms, remind_at_ms, order_at_ms
         FROM reminders WHERE deleted_at_ms IS NULL ORDER BY id",
        "SELECT * FROM goals WHERE deleted_at_ms IS NULL ORDER BY id",
        "SELECT * FROM goal_progress ORDER BY goal_id, date",
    ] {
        let mut statement = store.conn.prepare(query).unwrap();
        let columns = statement.column_count();
        let mut rows = statement.query([]).unwrap();
        while let Some(row) = rows.next().unwrap() {
            let cells: Vec<String> = (0..columns).map(|i| format!("{:?}", row.get_ref(i).unwrap())).collect();
            out.push(cells.join(", "));
        }
    }
    out
}

#[test]
fn an_export_of_an_empty_store_reads_back_as_nothing() {
    let empty = Store::open_in_memory().unwrap();
    let file = ReactNativeExport::parse(&empty.export(EXPORTED).unwrap()).unwrap();
    assert_eq!(
        (
            file.days.len(),
            file.check_offs.len(),
            file.tracking.len(),
            file.reminders.len()
        ),
        (0, 0, 0, 0)
    );
    assert_eq!(file.left_out, LeftOut::default());
}

#[test]
fn an_export_keeps_what_was_made_here_and_leaves_out_what_was_deleted() {
    let mut store = Store::open_in_memory().unwrap();
    let (first, second) = (day("2026-03-01"), day("2026-03-02"));
    store.set_mood(first, Mood::A, 100).unwrap();
    store
        .set_note(first, "a note with \"quotes\" and 🌿", 101)
        .unwrap();
    store.set_habit_checked(first, Habit::Workout, true, 102).unwrap();
    store
        .set_habit_checked(first, Habit::Meditate, true, 103)
        .unwrap();
    store
        .set_habit_checked(first, Habit::Meditate, false, 104)
        .unwrap();
    store.set_habit_tracked(Habit::ReadBook, false, 105).unwrap();
    let kept = store.add_reminder(second, "Call the bank", "phone", 106).unwrap();
    let gone = store.add_reminder(second, "Gone", "phone", 107).unwrap();
    store.delete_reminder(&gone.id, 108).unwrap();
    store.set_mood(second, Mood::C, 109).unwrap();
    store.delete_day(second, 110).unwrap();

    // A reminder moved on the old app keeps its place and the time it was moved.
    let moved = json!([{ "id": "moved", "title": "Moved", "done": false, "createdAt": 50, "sortIndex": 7, "orderAt": 60 }]);
    store
        .import(&parsed(&[("kairo.tasks.day.2026-03-03", moved)]))
        .unwrap();

    let text = store.export(EXPORTED).unwrap();
    let mut fresh = Store::open_in_memory().unwrap();
    fresh.import(&ReactNativeExport::parse(&text).unwrap()).unwrap();
    assert_eq!(carried(&fresh), carried(&store));
    let file = ReactNativeExport::parse(&text).unwrap();
    assert_eq!(file.left_out, LeftOut::default());
    assert_eq!(
        file.days
            .iter()
            .map(|d| (d.day, d.mood, d.note.as_str()))
            .collect::<Vec<_>>(),
        vec![(first, Mood::A, "a note with \"quotes\" and 🌿")]
    );
    assert_eq!(
        file.check_offs
            .iter()
            .map(|c| (c.day, c.habit, c.checked))
            .collect::<Vec<_>>(),
        vec![(first, Habit::Workout, true), (first, Habit::Meditate, false)]
    );
    assert!(
        file.tracking
            .iter()
            .any(|t| t.habit == Habit::ReadBook && !t.tracked)
    );
    assert_eq!(
        file.reminders.iter().map(|r| r.id.as_str()).collect::<Vec<_>>(),
        vec![kept.id.as_str(), "moved"]
    );
}

proptest! {
    #![proptest_config(ProptestConfig::with_cases(400))]

    /// Exporting what a phone holds and reading the file into an empty phone gives the same days,
    /// check-offs, switches and reminders, every time included; reading it back into the phone it
    /// came from changes no day, check-off, switch or reminder.
    #[test]
    fn an_export_read_back_gives_the_same_data(one in phone(), two in phone()) {
        let mut source = Store::open_in_memory().unwrap();
        source.import(&written(&one)).unwrap();
        source.import(&written(&two)).unwrap();
        // A change made here, on top of what came in.
        source.set_mood(day("2026-03-09"), Mood::B, 1).unwrap();
        let file = ReactNativeExport::parse(&source.export(EXPORTED).unwrap()).unwrap();
        prop_assert_eq!(file.left_out, LeftOut::default());

        let mut fresh = Store::open_in_memory().unwrap();
        fresh.import(&file).unwrap();
        prop_assert_eq!(carried(&fresh), carried(&source));
        prop_assert!(fresh.change_clock().unwrap().last_ms() >= source.change_clock().unwrap().last_ms());

        // The file holds no time for a check-off, so one that is read again takes the file's time,
        // as it must for two files to merge in either order. Nothing a person sees changes.
        let rows = |store: &Store| {
            let mut rows = carried(store);
            rows.extend(dump(store).into_iter().filter(|row| row.starts_with("removed_days")));
            rows
        };
        let before = rows(&source);
        source.import(&file).unwrap();
        prop_assert_eq!(rows(&source), before);
    }
}

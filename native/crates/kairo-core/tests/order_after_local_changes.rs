//! Adversarial review: "two files read in either order leave the same data", tried on a phone that
//! already holds data and has changed it: a base file read in, then changes made here, then two
//! more files in either order.
//!
//! `without_removed_days` is expected to PASS (the claim held for check-offs cleared here, habits
//! switched here, reminders changed and deleted here, and days changed here).
//! `with_removed_days` is expected to FAIL: the same property once a day can be removed here.

#![allow(clippy::unwrap_used, clippy::expect_used)]

use std::path::Path;

use kairo_core::{Day, Habit, Mood, ReactNativeExport, Store};
use proptest::prelude::*;
use rusqlite::Connection;
use serde_json::{Map, Value, json};

const DAYS: [&str; 2] = ["2026-03-01", "2026-03-02"];
const GRADES: [&str; 3] = ["A", "B", "F"];
const NOTES: [&str; 3] = ["", "one", "two"];
const IDS: [&str; 2] = ["task-1", "task-2"];

/// A reminder, whether it is done and when that changed, and its time of day and when that changed.
type ReminderCopy = (usize, bool, Option<i64>, Option<u16>, Option<i64>);

#[derive(Debug, Clone)]
struct FileSpec {
    as_of: i64,
    /// day, grade, note, created, grade time, note time
    days: Vec<(usize, usize, usize, i64, i64, i64)>,
    checks: Vec<(usize, usize)>,
    /// habit, shown, time
    switches: Vec<(usize, bool, Option<i64>)>,
    /// id, done, done time, minutes, minutes time
    reminders: Vec<ReminderCopy>,
}

fn file_spec(times: std::ops::Range<i64>) -> impl Strategy<Value = FileSpec> {
    let t = times.clone();
    (
        times.clone(),
        prop::collection::vec(
            (
                0..2usize,
                0..3usize,
                0..3usize,
                1..4i64,
                t.clone(),
                prop_oneof![Just(0i64), t.clone()],
            ),
            0..3,
        ),
        prop::collection::vec((0..2usize, 0..2usize), 0..3),
        prop::collection::vec((0..2usize, any::<bool>(), prop::option::of(t.clone())), 0..2),
        prop::collection::vec(
            (
                0..2usize,
                any::<bool>(),
                prop::option::of(t.clone()),
                prop::option::of(0u16..2),
                prop::option::of(t),
            ),
            0..3,
        ),
    )
        .prop_map(|(as_of, days, checks, switches, reminders)| FileSpec {
            as_of,
            days,
            checks,
            switches,
            reminders,
        })
}

fn written(spec: &FileSpec) -> ReactNativeExport {
    let mut entries = Map::new();
    for (which, grade, note, created, mood_at, note_at) in &spec.days {
        let updated = (*mood_at).max(*note_at).max(*created);
        entries.insert(
            DAYS[*which].to_owned(),
            json!({ "date": DAYS[*which], "mood": GRADES[*grade], "note": NOTES[*note], "createdAt": created, "updatedAt": updated, "moodAt": mood_at, "noteAt": note_at }),
        );
    }
    let mut selections: Map<String, Value> = Map::new();
    for (which, habit) in &spec.checks {
        let ids = selections.entry(DAYS[*which]).or_insert_with(|| json!([]));
        ids.as_array_mut().unwrap().push(json!(Habit::ALL[*habit].id()));
    }
    let mut hidden = Vec::new();
    let mut times = Map::new();
    let mut seen = Vec::new();
    for (habit, shown, at) in &spec.switches {
        if seen.contains(habit) {
            continue;
        }
        seen.push(*habit);
        if !shown {
            hidden.push(Habit::ALL[*habit].id());
        }
        if let Some(at) = at {
            times.insert(Habit::ALL[*habit].id().to_owned(), json!(at));
        }
    }
    let tracked: Vec<&str> = Habit::ALL
        .iter()
        .map(|h| h.id())
        .filter(|id| !hidden.contains(id))
        .collect();
    let mut items = Vec::new();
    let mut seen = Vec::new();
    for (which, done, done_at, minutes, remind_at) in &spec.reminders {
        if seen.contains(which) {
            continue;
        }
        seen.push(*which);
        // One id is always the same reminder: same words, same day, same made time.
        let mut item = json!({ "id": IDS[*which], "title": format!("Reminder {}", IDS[*which]), "done": done, "createdAt": 1 });
        if let Some(done_at) = done_at {
            item["doneAt"] = json!(done_at);
        }
        item["reminderMinutes"] = json!(minutes);
        if let Some(remind_at) = remind_at {
            item["remindAt"] = json!(remind_at);
        }
        items.push(item);
    }
    let parts: Vec<(&str, Value)> = vec![
        ("kairo.entries", Value::Object(entries)),
        (
            "kairo.habitSelections",
            json!({ "v": 3, "selections": selections, "toggleTotals": {} }),
        ),
        ("kairo.trackedHabits", json!(tracked)),
        ("kairo.trackedHabits.syncTimes", Value::Object(times)),
        ("kairo.tasks.day.2026-03-01", Value::Array(items)),
    ];
    let kv: Map<String, Value> = parts
        .iter()
        .map(|(key, value)| ((*key).to_owned(), Value::String(value.to_string())))
        .collect();
    let text =
        json!({ "kind": "kairo.localExport.v1", "formatRevision": 1, "exportedAtMs": spec.as_of, "kv": kv })
            .to_string();
    let export = ReactNativeExport::parse(&text).unwrap();
    assert_eq!(export.left_out.unreadable, 0);
    export
}

#[derive(Debug, Clone)]
enum Here {
    Grade(usize, usize),
    Note(usize, usize),
    RemoveDay(usize),
    Check(usize, usize, bool),
    Track(usize, bool),
    Done(usize, bool),
    Minutes(usize, Option<u16>),
    DeleteReminder(usize),
}

fn here(with_removals: bool) -> impl Strategy<Value = Here> {
    prop_oneof![
        3 => (0..2usize, 0..3usize).prop_map(|(d, g)| Here::Grade(d, g)),
        3 => (0..2usize, 0..3usize).prop_map(|(d, n)| Here::Note(d, n)),
        if with_removals { 3 } else { 0 } => (0..2usize).prop_map(Here::RemoveDay),
        2 => (0..2usize, 0..2usize, any::<bool>()).prop_map(|(d, h, on)| Here::Check(d, h, on)),
        2 => (0..2usize, any::<bool>()).prop_map(|(h, on)| Here::Track(h, on)),
        2 => (0..2usize, any::<bool>()).prop_map(|(r, on)| Here::Done(r, on)),
        2 => (0..2usize, prop::option::of(0u16..2)).prop_map(|(r, m)| Here::Minutes(r, m)),
        2 => (0..2usize).prop_map(Here::DeleteReminder),
    ]
}

fn apply(store: &mut Store, op: &Here, wall_ms: i64) {
    let day = |which: usize| Day::parse(DAYS[which]).unwrap();
    // A change that has nothing to change (no such day or reminder) is refused, which is fine here.
    match op {
        Here::Grade(d, g) => drop(store.set_mood(day(*d), Mood::parse(GRADES[*g]).unwrap(), wall_ms)),
        Here::Note(d, n) => drop(store.set_note(day(*d), NOTES[*n], wall_ms)),
        Here::RemoveDay(d) => drop(store.delete_day(day(*d), wall_ms)),
        Here::Check(d, h, on) => drop(store.set_habit_checked(day(*d), Habit::ALL[*h], *on, wall_ms)),
        Here::Track(h, on) => drop(store.set_habit_tracked(Habit::ALL[*h], *on, wall_ms)),
        Here::Done(r, on) => drop(store.set_reminder_done(IDS[*r], *on, wall_ms)),
        Here::Minutes(r, m) => drop(store.set_reminder_time(IDS[*r], *m, wall_ms)),
        Here::DeleteReminder(r) => drop(store.delete_reminder(IDS[*r], wall_ms)),
    }
}

fn dump(path: &Path) -> Vec<String> {
    let conn = Connection::open(path).unwrap();
    let mut out = Vec::new();
    for table in [
        "mood_entries",
        "removed_days",
        "habit_checks",
        "habit_tracking",
        "reminders",
        "kairo_meta",
    ] {
        let mut statement = conn
            .prepare(&format!("SELECT * FROM {table} ORDER BY 1, 2"))
            .unwrap();
        let columns = statement.column_count();
        let mut rows = statement.query([]).unwrap();
        while let Some(row) = rows.next().unwrap() {
            let cells: Vec<String> = (0..columns)
                .map(|index| match row.get_ref(index).unwrap() {
                    rusqlite::types::ValueRef::Text(text) => format!("{:?}", String::from_utf8_lossy(text)),
                    other => format!("{other:?}"),
                })
                .collect();
            out.push(format!("{table}: {}", cells.join(", ")));
        }
    }
    out
}

fn settle(base: &ReactNativeExport, ops: &[(Here, i64)], files: [&ReactNativeExport; 2]) -> Vec<String> {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("kairo.db");
    let mut store = Store::open(&path).unwrap();
    store.import(base).unwrap();
    for (op, wall_ms) in ops {
        apply(&mut store, op, *wall_ms);
    }
    for file in files {
        store.import(file).unwrap();
    }
    // Reading both again changes nothing.
    drop(store);
    let settled = dump(&path);
    let mut store = Store::open(&path).unwrap();
    for file in files {
        store.import(file).unwrap();
    }
    drop(store);
    assert_eq!(
        dump(&path),
        settled,
        "reading the same two files again changed something"
    );
    settled
}

proptest! {
    #![proptest_config(ProptestConfig { cases: 1500, failure_persistence: None, ..ProptestConfig::default() })]

    #[test]
    fn without_removed_days(
        base in file_spec(1..6),
        ops in prop::collection::vec((here(false), 1i64..14), 0..8),
        one in file_spec(1..30),
        two in file_spec(1..30),
    ) {
        let (base, one, two) = (written(&base), written(&one), written(&two));
        prop_assert_eq!(settle(&base, &ops, [&one, &two]), settle(&base, &ops, [&two, &one]));
    }

    #[test]
    fn with_removed_days(
        base in file_spec(1..6),
        ops in prop::collection::vec((here(true), 1i64..14), 0..8),
        one in file_spec(1..30),
        two in file_spec(1..30),
    ) {
        let (base, one, two) = (written(&base), written(&one), written(&two));
        prop_assert_eq!(settle(&base, &ops, [&one, &two]), settle(&base, &ops, [&two, &one]));
    }
}

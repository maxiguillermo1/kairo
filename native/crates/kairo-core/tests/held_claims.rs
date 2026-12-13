//! Adversarial review: claims I tried to break and could not. Every test here is expected to PASS.

#![allow(clippy::unwrap_used, clippy::expect_used)]

use std::path::Path;

use kairo_core::{
    CoreError, Day, Habit, Mood, PhotoStore, ReactNativeExport, Store, normalize_note, year_layout,
};
use rusqlite::Connection;
use serde_json::{Map, Value, json};

fn day(key: &str) -> Day {
    Day::parse(key).unwrap()
}

const V1: &str = "CREATE TABLE mood_entries (
        date TEXT PRIMARY KEY NOT NULL CHECK (length(date) = 10),
        mood TEXT NOT NULL CHECK (mood IN ('A+', 'A', 'B', 'C', 'D', 'F')),
        note TEXT NOT NULL DEFAULT '',
        created_at_ms INTEGER NOT NULL,
        updated_at_ms INTEGER NOT NULL,
        mood_at_ms INTEGER NOT NULL,
        note_at_ms INTEGER NOT NULL
     ) WITHOUT ROWID;
     CREATE TABLE kairo_meta (key TEXT PRIMARY KEY NOT NULL, value TEXT NOT NULL) WITHOUT ROWID;
     INSERT INTO mood_entries VALUES ('2026-03-01', 'B', 'kept', 100, 200, 100, 200);
     INSERT INTO kairo_meta VALUES ('change_clock_ms', '200');
     INSERT INTO kairo_meta VALUES ('device_id', 'phoneA');";
const V2: &str = "CREATE TABLE habit_checks (
        date TEXT NOT NULL CHECK (length(date) = 10),
        habit_id TEXT NOT NULL,
        checked INTEGER NOT NULL CHECK (checked IN (0, 1)),
        changed_at_ms INTEGER NOT NULL,
        PRIMARY KEY (date, habit_id)
     ) WITHOUT ROWID;
     CREATE TABLE habit_tracking (
        habit_id TEXT PRIMARY KEY NOT NULL,
        tracked INTEGER NOT NULL CHECK (tracked IN (0, 1)),
        switched_at_ms INTEGER NOT NULL
     ) WITHOUT ROWID;
     INSERT INTO habit_checks VALUES ('2026-03-01', 'workout', 1, 150);
     INSERT INTO habit_tracking VALUES ('meditate', 0, 160);";
const V3: &str = "CREATE TABLE reminders (
        id TEXT PRIMARY KEY NOT NULL,
        date TEXT NOT NULL CHECK (length(date) = 10),
        title TEXT NOT NULL,
        done INTEGER NOT NULL CHECK (done IN (0, 1)),
        created_at_ms INTEGER NOT NULL,
        title_at_ms INTEGER NOT NULL,
        done_at_ms INTEGER NOT NULL,
        deleted_at_ms INTEGER
     ) WITHOUT ROWID;
     CREATE INDEX reminders_by_date ON reminders (date, created_at_ms);
     INSERT INTO reminders VALUES ('phoneA-170', '2026-03-01', 'Call the bank', 1, 170, 170, 180, NULL);
     INSERT INTO reminders VALUES ('phoneA-190', '2026-03-01', 'Deleted', 0, 190, 190, 190, 195);";
const V4: &str = "CREATE TABLE removed_days (
        date TEXT PRIMARY KEY NOT NULL CHECK (length(date) = 10),
        removed_at_ms INTEGER NOT NULL
     ) WITHOUT ROWID;
     INSERT INTO removed_days VALUES ('2026-03-02', 199);";
const V5: &str = "ALTER TABLE reminders ADD COLUMN remind_minutes INTEGER
        CHECK (remind_minutes IS NULL OR (remind_minutes >= 0 AND remind_minutes < 1440));
     ALTER TABLE reminders ADD COLUMN remind_at_ms INTEGER NOT NULL DEFAULT 0;
     UPDATE reminders SET remind_at_ms = created_at_ms;
     INSERT INTO reminders VALUES ('phoneA-196', '2026-03-01', 'Made after, with a time', 0, 196, 196, 196, NULL, 570, 197);";
const V6: &str = "ALTER TABLE reminders ADD COLUMN sort_index INTEGER NOT NULL DEFAULT 0;
     ALTER TABLE reminders ADD COLUMN order_at_ms INTEGER NOT NULL DEFAULT 0;
     UPDATE reminders SET order_at_ms = created_at_ms;
     UPDATE reminders SET sort_index = 0 WHERE id = 'phoneA-170';
     UPDATE reminders SET sort_index = 1 WHERE id = 'phoneA-190';
     UPDATE reminders SET sort_index = 2, order_at_ms = 198 WHERE id = 'phoneA-196';";

/// A file as the build at `version` left it, with a row in every table that build had.
fn file_at(path: &Path, version: i64) {
    let conn = Connection::open(path).unwrap();
    for (step, sql) in [(1, V1), (2, V2), (3, V3), (4, V4), (5, V5), (6, V6)] {
        if version >= step {
            conn.execute_batch(sql).unwrap();
        }
    }
    conn.pragma_update(None, "user_version", version).unwrap();
}

#[test]
fn a_file_from_every_older_build_opens_and_keeps_what_it_held() {
    for version in 1..=6 {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("kairo.db");
        file_at(&path, version);
        for open in 0..2 {
            let mut store =
                Store::open(&path).unwrap_or_else(|err| panic!("schema {version}, open {open}: {err}"));
            let d = day("2026-03-01");
            let entry = store.entry(d).unwrap().unwrap();
            assert_eq!(
                (entry.mood, entry.note.as_str(), entry.note_at_ms),
                (Mood::B, "kept", 200)
            );
            assert_eq!(store.device_id("other").unwrap(), "phoneA");
            let habits = store.habits_for(d).unwrap();
            let workout = habits.iter().find(|h| h.habit == Habit::Workout).unwrap();
            let meditate = habits.iter().find(|h| h.habit == Habit::Meditate).unwrap();
            assert_eq!(workout.checked, version >= 2, "schema {version}");
            assert_eq!(meditate.tracked, version < 2, "schema {version}");
            // The second open also sees the reminder the first open added.
            let reminders = store.reminders_for(d).unwrap();
            assert_eq!(
                reminders.len(),
                usize::from(version >= 3) + usize::from(version >= 5) + open,
                "schema {version}, open {open}"
            );
            // Reminders from before they had a place show in the order they were made, and the
            // one added after the upgrade goes last.
            let places: Vec<i64> = reminders.iter().map(|r| r.sort_index).collect();
            assert!(
                places.windows(2).all(|pair| pair[0] < pair[1]),
                "schema {version}: {places:?}"
            );
            let made: Vec<i64> = reminders.iter().map(|r| r.created_at_ms).collect();
            assert!(
                made.windows(2).all(|pair| pair[0] < pair[1]),
                "schema {version}: {made:?}"
            );
            if version >= 5 {
                let timed = reminders.iter().find(|r| r.id == "phoneA-196").unwrap();
                assert_eq!(
                    (timed.remind_minutes, timed.remind_at_ms, timed.order_at_ms),
                    // A schema 6 file keeps the place time it held; an older one gets its made time.
                    (Some(570), 197, if version >= 6 { 198 } else { 196 })
                );
            }
            if version >= 3 {
                let held = reminders.iter().find(|r| r.id == "phoneA-170").unwrap();
                assert_eq!(
                    (held.done, held.done_at_ms, held.remind_minutes, held.remind_at_ms),
                    (true, 180, None, 170)
                );
            }
            if open == 1 {
                let added = reminders.iter().find(|r| r.id == "phoneA-201").unwrap();
                assert_eq!(added.remind_minutes, Some(60));
            }
            // The clock came through: the first change after the upgrade orders after the file's last.
            if open == 0 {
                assert_eq!(store.change_clock().unwrap().last_ms(), 200);
                let added = store.add_reminder(d, "after the upgrade", "phoneA", 5).unwrap();
                assert_eq!(added.created_at_ms, 201);
                assert!(store.set_reminder_time(&added.id, Some(60), 5).unwrap());
            }
        }
        let conn = Connection::open(&path).unwrap();
        let found: i64 = conn
            .query_row("PRAGMA user_version", [], |row| row.get(0))
            .unwrap();
        assert_eq!(found, 7);
        if version >= 4 {
            let removed: i64 = conn
                .query_row(
                    "SELECT removed_at_ms FROM removed_days WHERE date = '2026-03-02'",
                    [],
                    |r| r.get(0),
                )
                .unwrap();
            assert_eq!(removed, 199);
        }
    }
}

/// Every row of every table, as text, in a fixed order.
fn every_row(conn: &Connection) -> Vec<(String, Vec<String>)> {
    let tables: Vec<String> = conn
        .prepare("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name")
        .unwrap()
        .query_map([], |row| row.get(0))
        .unwrap()
        .map(Result::unwrap)
        .collect();
    tables
        .into_iter()
        .map(|table| {
            let mut rows: Vec<String> = conn
                .prepare(&format!("SELECT * FROM {table}"))
                .unwrap()
                .query_map([], |row| {
                    let n = row.as_ref().column_count();
                    Ok((0..n)
                        .map(|i| format!("{:?}", row.get_ref(i).unwrap()))
                        .collect::<Vec<_>>()
                        .join("|"))
                })
                .unwrap()
                .map(Result::unwrap)
                .collect();
            rows.sort();
            (table, rows)
        })
        .collect()
}

#[test]
fn a_file_from_schema_6_gains_goals_and_keeps_every_row_it_held() {
    use kairo_core::{GoalDetails, GoalKind, GoalStatus};
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("kairo.db");
    file_at(&path, 6);
    let before = every_row(&Connection::open(&path).unwrap());
    assert!(
        before.iter().map(|(_, rows)| rows.len()).sum::<usize>() >= 9,
        "{before:?}"
    );
    drop(Store::open(&path).unwrap());
    let conn = Connection::open(&path).unwrap();
    let found: i64 = conn
        .query_row("PRAGMA user_version", [], |row| row.get(0))
        .unwrap();
    assert_eq!(found, 7);
    let after: Vec<_> = every_row(&conn)
        .into_iter()
        .filter(|(table, rows)| !(table.starts_with("goal") && rows.is_empty()))
        .collect();
    assert_eq!(after, before);
    drop(conn);
    // Goals work in the upgraded file, after its clock, and stay when it is opened again.
    let mut store = Store::open(&path).unwrap();
    let goal = store
        .create_goal(&GoalDetails::new(GoalKind::Habit, "Walk"), None, "phoneA", 5)
        .unwrap();
    assert_eq!(goal.created_at_ms, 201);
    assert!(store.log_goal(&goal.id, day("2026-03-01"), 1.0, "", 5).unwrap());
    drop(store);
    let store = Store::open(&path).unwrap();
    let held = store.goal(&goal.id).unwrap().unwrap();
    assert_eq!(held.status, GoalStatus::Completed { at_ms: 202 });
    assert_eq!(store.goal_logs(&goal.id).unwrap().len(), 1);
    assert_eq!(store.entry(day("2026-03-01")).unwrap().unwrap().note, "kept");
}

#[test]
fn an_upgrade_that_fails_partway_leaves_the_file_at_its_old_schema() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("kairo.db");
    file_at(&path, 4);
    // The second statement of the upgrade to 5 fails: the column it adds is already there.
    Connection::open(&path)
        .unwrap()
        .execute_batch("ALTER TABLE reminders ADD COLUMN remind_at_ms INTEGER NOT NULL DEFAULT 0;")
        .unwrap();
    assert!(Store::open(&path).is_err());
    let conn = Connection::open(&path).unwrap();
    let found: i64 = conn
        .query_row("PRAGMA user_version", [], |row| row.get(0))
        .unwrap();
    assert_eq!(found, 4);
    let columns: Vec<String> = conn
        .prepare("SELECT name FROM pragma_table_info('reminders')")
        .unwrap()
        .query_map([], |row| row.get(0))
        .unwrap()
        .map(Result::unwrap)
        .collect();
    assert!(!columns.contains(&"remind_minutes".to_owned()), "{columns:?}");
    let rows: i64 = conn
        .query_row("SELECT count(*) FROM reminders", [], |r| r.get(0))
        .unwrap();
    assert_eq!(rows, 2);
}

#[test]
fn a_file_with_tables_and_no_schema_number_is_refused_and_keeps_its_rows() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("kairo.db");
    file_at(&path, 4);
    Connection::open(&path)
        .unwrap()
        .pragma_update(None, "user_version", 0)
        .unwrap();
    assert!(matches!(Store::open(&path), Err(CoreError::Storage(_))));
    let conn = Connection::open(&path).unwrap();
    let rows: i64 = conn
        .query_row("SELECT count(*) FROM mood_entries", [], |r| r.get(0))
        .unwrap();
    assert_eq!(rows, 1);
}

#[test]
fn odd_text_is_never_read_as_a_day() {
    for bad in [
        "+2026-03-1",
        "2026-03-01\n",
        "2026-03-01 ",
        "2026-03-01\0",
        "2026\u{2010}03-01",
        "２０２６０３",      // ten bytes? no: fullwidth digits, 18 bytes
        "\u{0662}026-03-01", // Arabic-Indic digit: 11 bytes
        "éé-03-01",          // 10 bytes, not ASCII
        "ééééé",             // exactly 10 bytes of non-ASCII
        "0000-12-31",
        "-001-01-01",
        "2026-+3-01",
        "2026- 3-01",
        "1e03-01-01",
        "2026-02-29",
        "1900-02-29",
    ] {
        assert!(Day::parse(bad).is_err(), "{bad:?} was read as a day");
    }
    for good in ["0001-01-01", "9999-12-31", "2000-02-29", "2400-02-29"] {
        assert_eq!(Day::parse(good).unwrap().key(), good);
    }
}

#[test]
fn a_year_layout_matches_known_calendars() {
    // 1 January: 2024 Monday, 2000 Saturday, 1900 Monday, 0001 Monday (proleptic), 9999 Friday.
    for (year, weekday, february) in [
        (2024, 1, 29),
        (2000, 6, 29),
        (1900, 1, 28),
        (1, 1, 28),
        (9999, 5, 28),
    ] {
        let months = year_layout(year);
        assert_eq!(
            (months[0].first_weekday, months[1].days),
            (weekday, february),
            "{year}"
        );
    }
    assert!(year_layout(i32::MAX).is_empty());
    assert!(year_layout(i32::MIN).is_empty());
    assert!(year_layout(-1).is_empty());
}

#[test]
fn notes_at_and_around_the_limit_and_with_odd_characters() {
    assert_eq!(normalize_note(&"a".repeat(200)).chars().count(), 200);
    assert_eq!(normalize_note(&"a".repeat(201)).chars().count(), 200);
    // The 200th character is a space: the cut note does not end in it.
    assert_eq!(normalize_note(&format!("{} b", "a".repeat(199))), "a".repeat(199));
    // Normalizing twice is the same as once, on a few awkward notes.
    for note in [
        format!("{} b c", "a".repeat(198)),
        "\u{feff} lead".to_owned(),
        "a\u{0}b".to_owned(),
        "\u{202e}right to left\u{202c}".to_owned(),
        "\u{1F468}\u{200D}\u{1F469}\u{200D}\u{1F467}".repeat(60),
        "a\u{85}b\u{2028}c\u{3000}d".to_owned(),
    ] {
        let once = normalize_note(&note);
        assert_eq!(normalize_note(&once), once, "{note:?}");
        assert!(once.chars().count() <= 200);
    }
    // A NUL inside a note is kept by the file and read back whole.
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("kairo.db");
    let mut store = Store::open(&path).unwrap();
    store.set_mood(day("2026-03-01"), Mood::B, 1).unwrap();
    store.set_note(day("2026-03-01"), "before\0after", 2).unwrap();
    drop(store);
    let store = Store::open(&path).unwrap();
    assert_eq!(
        store.entry(day("2026-03-01")).unwrap().unwrap().note,
        "before\0after"
    );
}

fn file(as_of: Value, parts: &[(&str, Value)]) -> String {
    let kv: Map<String, Value> = parts
        .iter()
        .map(|(key, value)| ((*key).to_owned(), Value::String(value.to_string())))
        .collect();
    json!({ "kind": "kairo.localExport.v1", "formatRevision": 1, "exportedAtMs": as_of, "kv": kv })
        .to_string()
}

#[test]
fn odd_numbers_and_shapes_in_a_file_are_refused_or_left_out_and_never_panic() {
    let refused = |text: &str| matches!(ReactNativeExport::parse(text), Err(CoreError::BadImport(_)));
    // Raw texts, so the number is spelled exactly as written here.
    let with_time = |time: &str| {
        format!(r#"{{"kind":"kairo.localExport.v1","formatRevision":1,"exportedAtMs":{time},"kv":{{}}}}"#)
    };
    assert_eq!(
        ReactNativeExport::parse(&with_time("1e3")).unwrap().as_of_ms,
        1_000
    );
    assert_eq!(
        ReactNativeExport::parse(&with_time("1000.0")).unwrap().as_of_ms,
        1_000
    );
    for bad in [
        "-0",
        "0.5",
        "-1",
        "1e400",
        "1e30",
        "7258118400000",
        "9223372036854775808",
        "null",
        "\"5\"",
    ] {
        assert!(refused(&with_time(bad)), "took exportedAtMs {bad}");
    }
    // A duplicate key: the last one is the one read, as JSON.parse does.
    let twice = r#"{"kind":"x","kind":"kairo.localExport.v1","formatRevision":1,"exportedAtMs":5,"exportedAtMs":7,"kv":{}}"#;
    assert_eq!(ReactNativeExport::parse(twice).unwrap().as_of_ms, 7);
    // Nested past any sense: refused, no stack overflow.
    let deep = format!("{}{}", "[".repeat(200_000), "]".repeat(200_000));
    assert!(refused(&deep));
    assert!(refused(
        &with_time("5").replace("{}}", &format!("{{\"kairo.entries\":\"{deep}\"}}}}"))
    ));
    // An empty part is refused whole; an empty kv is an empty export.
    assert!(refused(
        &file(json!(5), &[]).replace("\"kv\":{}", "\"kv\":{\"kairo.entries\":\"\"}")
    ));
    let empty = ReactNativeExport::parse(&file(json!(5), &[])).unwrap();
    assert!(empty.days.is_empty() && empty.reminders.is_empty());

    // Odd values inside a day and a reminder: left out or read by the rule, never a panic.
    let export = ReactNativeExport::parse(&file(
        json!(1_000),
        &[
            (
                "kairo.entries",
                json!({
                    "2026-03-01": { "date": "2026-03-01", "mood": "A", "note": "x", "createdAt": 1e2, "updatedAt": 2e2, "moodAt": -0.0, "noteAt": -0.0 },
                    "2026-03-02": { "date": "2026-03-02", "mood": "A", "note": "x", "createdAt": 0, "updatedAt": 200 },
                    "2026-03-03": { "date": "2026-03-04", "mood": "A", "note": "x", "createdAt": 1, "updatedAt": 2 },
                    "2026-03-05": { "date": "2026-03-05", "mood": "A", "note": "x", "createdAt": 1.5, "updatedAt": 2 },
                }),
            ),
            (
                "kairo.tasks.day.2026-03-01",
                json!([
                    { "id": "a", "title": "t", "reminderMinutes": -0.4 },
                    { "id": "b", "title": "t", "reminderMinutes": 1439.5 },
                    { "id": "c", "title": "t", "reminderMinutes": 1e300 },
                    { "id": "d", "title": "t", "reminderMinutes": 65536 },
                    { "id": "x".repeat(129), "title": "t" },
                    { "id": "e", "title": "\u{a0}\u{2003}" },
                    null, 5, "words", [], {},
                ]),
            ),
        ],
    ))
    .unwrap();
    assert_eq!(export.days.len(), 1);
    assert_eq!((export.days[0].mood_at_ms, export.days[0].note_at_ms), (200, 0));
    let minutes: Vec<(String, Option<u16>)> = export
        .reminders
        .iter()
        .map(|r| (r.id.clone(), r.remind_minutes))
        .collect();
    assert_eq!(
        minutes,
        [
            ("a".to_owned(), Some(0)),
            ("b".to_owned(), None),
            ("c".to_owned(), None),
            ("d".to_owned(), None)
        ]
    );
    let mut store = Store::open_in_memory().unwrap();
    store.import(&export).unwrap();
}

#[test]
fn reading_the_real_export_again_after_changes_here_takes_nothing_back() {
    let fixture = include_str!("fixtures/react-native-export.json");
    let export = ReactNativeExport::parse(fixture).unwrap();
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("kairo.db");
    let mut store = Store::open(&path).unwrap();
    store.import(&export).unwrap();
    // Changes here, with the phone's clock set back to before the export.
    let d = day("2026-05-01");
    store.set_mood(d, Mood::F, 5).unwrap();
    store.set_note(d, "changed here", 5).unwrap();
    store.delete_day(day("2026-05-02"), 5).unwrap();
    store.set_habit_checked(d, Habit::Workout, false, 5).unwrap();
    store.set_habit_tracked(Habit::NoJunkFood, true, 5).unwrap();
    let reminders = store.reminders_for(d).unwrap();
    store.set_reminder_done(&reminders[0].id, false, 5).unwrap();
    store.delete_reminder(&reminders[1].id, 5).unwrap();
    let rows = |path: &Path| -> Vec<String> {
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
            let mut found = statement.query([]).unwrap();
            while let Some(row) = found.next().unwrap() {
                out.push(
                    (0..columns)
                        .map(|i| format!("{:?}", row.get_ref(i).unwrap()))
                        .collect::<Vec<_>>()
                        .join(","),
                );
            }
        }
        out
    };
    let before = rows(&path);
    let summary = store.import(&export).unwrap();
    assert_eq!(
        (
            summary.days_added,
            summary.days_changed,
            summary.check_offs_added,
            summary.habit_choices_changed,
            summary.reminders_added,
            summary.reminders_changed
        ),
        (0, 0, 0, 0, 0, 0)
    );
    assert_eq!(rows(&path), before);
}

#[test]
fn a_removal_and_a_file_change_at_the_same_moment_settle_the_same_way_every_time() {
    let mut store = Store::open_in_memory().unwrap();
    let d = day("2026-03-01");
    store.set_mood(d, Mood::C, 500).unwrap();
    store.delete_day(d, 1_000).unwrap();
    let tied = ReactNativeExport::parse(&file(
        json!(1_000),
        &[(
            "kairo.entries",
            json!({ "2026-03-01": { "date": "2026-03-01", "mood": "A", "note": "", "createdAt": 1_000, "updatedAt": 1_000, "moodAt": 1_000, "noteAt": 0 } }),
        )],
    ))
    .unwrap();
    assert_eq!(store.import(&tied).unwrap().days_added, 1);
    assert_eq!(store.import(&tied).unwrap().days_added, 0);
    assert_eq!(store.entry(d).unwrap().unwrap().mood, Mood::A);
}

#[test]
fn photos_from_odd_sources_leave_the_day_as_it_was() {
    let dir = tempfile::tempdir().unwrap();
    let folder = dir.path().join("day-photos");
    let picked = dir.path().join("picked.jpg");
    std::fs::write(&picked, b"JPEG").unwrap();
    let d = day("2026-03-01");
    let mut store = PhotoStore::open(&folder).unwrap();
    let first = store.set_photo(d, &picked, 1_000).unwrap();
    let names = |folder: &Path| -> Vec<String> {
        let mut names: Vec<String> = std::fs::read_dir(folder)
            .unwrap()
            .map(|e| e.unwrap().file_name().to_string_lossy().into_owned())
            .collect();
        names.sort();
        names
    };
    // A folder, a path through `..` that is not there, and the photos folder itself.
    assert!(store.set_photo(d, dir.path(), 2_000).is_err());
    assert!(
        store
            .set_photo(d, &folder.join("../../no/such.jpg"), 2_000)
            .is_err()
    );
    assert!(store.set_photo(d, &folder, 2_000).is_err());
    assert_eq!(store.photo(d), Some(first.clone()));
    assert_eq!(names(&folder), ["2026-03-01.1000.jpg"]);
    // A link to a real file is copied, not kept as a link.
    #[cfg(unix)]
    {
        let link = dir.path().join("link.jpg");
        std::os::unix::fs::symlink(&picked, &link).unwrap();
        let second = store.set_photo(d, &link, 2_000).unwrap();
        assert!(
            !std::fs::symlink_metadata(&second)
                .unwrap()
                .file_type()
                .is_symlink()
        );
        assert_eq!(std::fs::read(&second).unwrap(), b"JPEG");
    }
    // The day's own photo picked again is kept, under a new name.
    let current = store.photo(d).unwrap();
    let again = store.set_photo(d, &current, 10).unwrap();
    assert_eq!(std::fs::read(&again).unwrap(), b"JPEG");
    assert_eq!(names(&folder).len(), 1);
    // A half-written file with a higher stamp does not win over the day's photo on the next open.
    std::fs::write(folder.join("2026-03-01.9999999999999.jpg.part"), b"half").unwrap();
    let reopened = PhotoStore::open(&folder).unwrap();
    assert_eq!(reopened.photo(d), Some(again));
    assert_eq!(names(&folder).len(), 1);
    // A clock before 1970 still names a file the next open reads.
    let mut store = reopened;
    let early = store.set_photo(day("2026-03-02"), &picked, -5).unwrap();
    assert_eq!(
        PhotoStore::open(&folder).unwrap().photo(day("2026-03-02")),
        Some(early)
    );
}

#[test]
fn a_clock_before_1970_or_at_zero_still_orders_changes() {
    let mut store = Store::open_in_memory().unwrap();
    let d = day("2026-03-01");
    let first = store.set_mood(d, Mood::B, i64::MIN).unwrap();
    let second = store.set_note(d, "x", 0).unwrap();
    let third = store.set_mood(d, Mood::A, -1).unwrap();
    assert!(first.mood_at_ms < second.note_at_ms && second.note_at_ms < third.mood_at_ms);
    assert!(first.mood_at_ms > 0);
}

/// Not a pass/fail claim: how long the import's own check of a large file takes. Run with
/// `--ignored --nocapture`.
#[test]
#[ignore = "a measurement"]
fn how_long_reading_many_reminders_takes() {
    for days in [50_u32, 100, 200] {
        let mut parts: Vec<(String, Value)> = Vec::new();
        let first = chrono_free_days(days);
        for (index, key) in first.iter().enumerate() {
            let items: Vec<Value> = (0..100)
                .map(|n| json!({ "id": format!("task-{index:05}-{n:03}-abcdefgh"), "title": "Call the bank", "done": false, "createdAt": 1_780_000_000_000_i64 + i64::from(n), "sortIndex": n, "reminderMinutes": null }))
                .collect();
            parts.push((format!("kairo.tasks.day.{key}"), Value::Array(items)));
        }
        let borrowed: Vec<(&str, Value)> = parts.iter().map(|(k, v)| (k.as_str(), v.clone())).collect();
        let text = file(json!(1_780_000_720_000_i64), &borrowed);
        let started = std::time::Instant::now();
        let export = ReactNativeExport::parse(&text).unwrap();
        println!(
            "{} reminders, file {} bytes: parse took {:?}",
            export.reminders.len(),
            text.len(),
            started.elapsed()
        );
    }
}

fn chrono_free_days(count: u32) -> Vec<String> {
    let mut out = Vec::new();
    'years: for year in 2020..2030 {
        for month in year_layout(year) {
            for d in 1..=month.days {
                if out.len() as u32 == count {
                    break 'years;
                }
                out.push(Day::from_ymd(year, month.month, d).unwrap().key());
            }
        }
    }
    out
}

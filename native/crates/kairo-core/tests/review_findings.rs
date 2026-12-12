//! Bugs an adversarial review found in the core on 2026-12-12, each as the promise it broke. Every
//! test here failed before its fix. Claims the same review could not break are in `held_claims.rs`.

#![allow(clippy::unwrap_used, clippy::expect_used)]

use std::path::Path;

use kairo_core::{Day, Mood, PhotoStore, ReactNativeExport, Store, normalize_note};
use rusqlite::Connection;
use serde_json::{Map, Value, json};

const ENTRIES: &str = "kairo.entries";

fn day(key: &str) -> Day {
    Day::parse(key).unwrap()
}

/// An export file as the React Native app writes one: each part is JSON text inside `kv`.
fn file(as_of_ms: i64, parts: &[(&str, Value)]) -> String {
    let kv: Map<String, Value> = parts
        .iter()
        .map(|(key, value)| ((*key).to_owned(), Value::String(value.to_string())))
        .collect();
    json!({ "kind": "kairo.localExport.v1", "formatRevision": 1, "exportedAtMs": as_of_ms, "schemaMetaRaw": null, "kv": kv })
        .to_string()
}

fn export(as_of_ms: i64, parts: &[(&str, Value)]) -> ReactNativeExport {
    ReactNativeExport::parse(&file(as_of_ms, parts)).unwrap()
}

/// Every row of every table, read through a second connection to the same file.
fn dump(path: &Path) -> Vec<String> {
    let conn = Connection::open(path).unwrap();
    let mut out = Vec::new();
    for (table, order) in [
        ("mood_entries", "date"),
        ("removed_days", "date"),
        ("habit_checks", "date, habit_id"),
        ("habit_tracking", "habit_id"),
        ("reminders", "id"),
        ("kairo_meta", "key"),
    ] {
        let mut statement = conn
            .prepare(&format!("SELECT * FROM {table} ORDER BY {order}"))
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
    // The phone's own id is random per file and is not what these tests compare.
    out.retain(|row| !row.contains("device_id"));
    out
}

/// Reads `files` in the order given into a store that `before` prepared, and returns every row.
fn read_in(before: impl Fn(&mut Store), files: &[&ReactNativeExport]) -> Vec<String> {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("kairo.db");
    let mut store = Store::open(&path).unwrap();
    before(&mut store);
    for file in files {
        store.import(file).unwrap();
    }
    drop(store);
    dump(&path)
}

// 1. A note from the old app is dropped when the day was graded here first.
//
// The React Native app records a note that was never written as time 0, so any written note beats
// it. `Store::set_mood` stamps the empty note of a brand-new day with the time of the grade, so the
// empty note "wins" over a real note written earlier on the old phone.
#[test]
fn a_note_written_on_the_old_phone_comes_in_when_the_day_was_only_graded_here() {
    let mut store = Store::open_in_memory().unwrap();
    let d = day("2026-05-01");
    // The new phone: the person taps a grade for today. They never touch the note.
    store.set_mood(d, Mood::B, 1_780_000_900_000).unwrap();
    // The old phone, earlier the same day: the same grade, and a note.
    let old_phone = export(
        1_780_000_720_000,
        &[(
            ENTRIES,
            json!({ "2026-05-01": { "date": "2026-05-01", "mood": "B", "note": "Walked by the river",
                "createdAt": 1_780_000_000_000_i64, "updatedAt": 1_780_000_060_000_i64,
                "moodAt": 1_780_000_000_000_i64, "noteAt": 1_780_000_060_000_i64 } }),
        )],
    );
    let summary = store.import(&old_phone).unwrap();
    let entry = store.entry(d).unwrap().unwrap();
    assert_eq!(
        entry.note, "Walked by the river",
        "the old phone's note was dropped for a note nobody wrote here (summary: {summary:?})"
    );
}

// 2. One half-emoji note refuses the whole export.
//
// The React Native app cuts a note with `collapsed.slice(0, 200)`, which counts UTF-16 units and
// can cut an emoji in half. `JSON.stringify` writes the lone half as the escape `\ud83d`
// (checked with Node: `JSON.stringify(("a".repeat(199) + "\u{1F600}").slice(0, 200))`).
// serde_json refuses a lone surrogate escape, so `kairo.entries` "is not readable" and every day,
// habit and reminder in the file is refused with it.
#[test]
fn a_note_the_old_app_cut_through_an_emoji_does_not_refuse_the_whole_file() {
    let cut_note = format!("{}\\ud83d", "a".repeat(199));
    let entries = format!(
        r#"{{"2026-05-01":{{"date":"2026-05-01","mood":"B","note":"{cut_note}","createdAt":1780000000000,"updatedAt":1780000060000,"noteAt":1780000060000,"moodAt":1780000000000}},"2026-05-02":{{"date":"2026-05-02","mood":"A+","note":"","createdAt":1780000120000,"updatedAt":1780000120000,"noteAt":0,"moodAt":1780000120000}}}}"#
    );
    let text =
        json!({ "kind": "kairo.localExport.v1", "formatRevision": 1, "exportedAtMs": 1_780_000_720_000_i64,
        "schemaMetaRaw": null, "kv": { "kairo.entries": entries } })
        .to_string();
    let parsed = ReactNativeExport::parse(&text);
    let export = parsed
        .as_ref()
        .map_err(ToString::to_string)
        .expect("the whole export was refused");
    assert_eq!(export.days.len(), 2);
}

// Mending a cut emoji must leave a whole one alone: both halves written as escapes are one letter.
#[test]
fn a_whole_emoji_written_as_two_escapes_is_read_as_that_emoji() {
    let entries = r#"{"2026-05-01":{"date":"2026-05-01","mood":"B","note":"sun \ud83c\udf1e out","createdAt":1780000000000,"updatedAt":1780000060000,"noteAt":1780000060000,"moodAt":1780000000000}}"#;
    let text =
        json!({ "kind": "kairo.localExport.v1", "formatRevision": 1, "exportedAtMs": 1_780_000_720_000_i64,
        "schemaMetaRaw": null, "kv": { "kairo.entries": entries } })
        .to_string();
    let mut store = Store::open_in_memory().unwrap();
    store.import(&ReactNativeExport::parse(&text).unwrap()).unwrap();
    assert_eq!(
        store.entry(day("2026-05-01")).unwrap().unwrap().note,
        "sun \u{1F31E} out"
    );
}

// 3. "Two files read in either order leave the same data" does not hold once a day was removed here.
//
// The removal record is deleted when a newer copy makes the day live again, so a part older than
// the removal is refused before that and taken in after it.
#[test]
fn two_files_leave_the_same_day_in_either_order_when_the_day_was_removed_here() {
    let removed_here = |store: &mut Store| {
        store.set_mood(day("2026-03-01"), Mood::C, 500).unwrap();
        assert!(store.delete_day(day("2026-03-01"), 1_000).unwrap());
    };
    // Older than the removal in both parts.
    let older = export(
        2_000,
        &[(
            ENTRIES,
            json!({ "2026-03-01": { "date": "2026-03-01", "mood": "A", "note": "written before the day was removed",
                "createdAt": 100, "updatedAt": 950, "moodAt": 900, "noteAt": 950 } }),
        )],
    );
    // Graded again on the old phone after the removal. Its note was never written (time 0).
    let newer = export(
        2_000,
        &[(
            ENTRIES,
            json!({ "2026-03-01": { "date": "2026-03-01", "mood": "B", "note": "",
                "createdAt": 1_050, "updatedAt": 1_100, "moodAt": 1_100, "noteAt": 0 } }),
        )],
    );
    let older_first = read_in(removed_here, &[&older, &newer]);
    let newer_first = read_in(removed_here, &[&newer, &older]);
    assert_eq!(older_first, newer_first);
}

// 3b. The same, where the part older than the removal is the grade.
#[test]
fn two_files_leave_the_same_grade_in_either_order_when_the_day_was_removed_here() {
    let removed_here = |store: &mut Store| {
        store.set_mood(day("2026-03-01"), Mood::C, 500).unwrap();
        assert!(store.delete_day(day("2026-03-01"), 1_000).unwrap());
    };
    // Its note is newer than the removal, so it makes the day live, with a grade from before it.
    let noted_after = export(
        2_000,
        &[(
            ENTRIES,
            json!({ "2026-03-01": { "date": "2026-03-01", "mood": "A", "note": "written after",
                "createdAt": 100, "updatedAt": 1_100, "moodAt": 900, "noteAt": 1_100 } }),
        )],
    );
    // Wholly older than the removal, with a grade newer than the other file's.
    let graded_before = export(
        2_000,
        &[(
            ENTRIES,
            json!({ "2026-03-01": { "date": "2026-03-01", "mood": "F", "note": "",
                "createdAt": 100, "updatedAt": 950, "moodAt": 950, "noteAt": 0 } }),
        )],
    );
    let one = read_in(removed_here, &[&noted_after, &graded_before]);
    let other = read_in(removed_here, &[&graded_before, &noted_after]);
    assert_eq!(one, other);
}

fn reminders_file(as_of_ms: i64, on: &str, items: Value) -> ReactNativeExport {
    export(as_of_ms, &[(&format!("kairo.tasks.day.{on}"), items)])
}

// 4. Two files that disagree about a reminder's words: the first one read wins.
#[test]
fn two_files_that_disagree_about_a_reminders_words_leave_the_same_data_in_either_order() {
    let one = reminders_file(
        2_000,
        "2026-03-01",
        json!([{ "id": "task-1", "title": "Call the bank", "done": false, "createdAt": 100 }]),
    );
    let two = reminders_file(
        2_000,
        "2026-03-01",
        json!([{ "id": "task-1", "title": "Call the bank about the card", "done": false, "createdAt": 100 }]),
    );
    assert_eq!(read_in(|_| {}, &[&one, &two]), read_in(|_| {}, &[&two, &one]));
}

// 4b. Two files that put one reminder on different days: the first one read wins.
#[test]
fn two_files_that_disagree_about_a_reminders_day_leave_the_same_data_in_either_order() {
    let one = reminders_file(
        2_000,
        "2026-03-01",
        json!([{ "id": "task-1", "title": "Call the bank", "done": false, "createdAt": 100 }]),
    );
    let two = reminders_file(
        2_000,
        "2026-03-02",
        json!([{ "id": "task-1", "title": "Call the bank", "done": false, "createdAt": 100 }]),
    );
    assert_eq!(read_in(|_| {}, &[&one, &two]), read_in(|_| {}, &[&two, &one]));
}

// 4c. Two files that agree on everything but when a reminder was made: `created_at_ms` settles on
// the earlier, `title_at_ms` stays whatever the first file read said.
#[test]
fn two_files_that_disagree_about_when_a_reminder_was_made_leave_the_same_data_in_either_order() {
    let one = reminders_file(
        2_000,
        "2026-03-01",
        json!([{ "id": "task-1", "title": "Call the bank", "done": false, "createdAt": 100 }]),
    );
    let two = reminders_file(
        2_000,
        "2026-03-01",
        json!([{ "id": "task-1", "title": "Call the bank", "done": false, "createdAt": 200 }]),
    );
    assert_eq!(read_in(|_| {}, &[&one, &two]), read_in(|_| {}, &[&two, &one]));
}

// 5. The order the person dragged their reminders into is lost.
//
// The React Native app shows a day's reminders by `sortIndex` (its `sortDayItems`), which the person
// changes by dragging (`reorderOpenTasksForDate`). The import reads no `sortIndex`, and
// `reminders_for` orders by the time made.
#[test]
fn reminders_come_in_in_the_order_the_person_left_them() {
    let mut store = Store::open_in_memory().unwrap();
    let dragged = reminders_file(
        1_780_000_720_000,
        "2026-05-01",
        json!([
            { "id": "task-b", "title": "Made second, dragged to the top", "done": false, "createdAt": 1_780_000_480_000_i64, "sortIndex": 0 },
            { "id": "task-a", "title": "Made first", "done": false, "createdAt": 1_780_000_420_000_i64, "sortIndex": 1 },
        ]),
    );
    store.import(&dragged).unwrap();
    let titles: Vec<String> = store
        .reminders_for(day("2026-05-01"))
        .unwrap()
        .into_iter()
        .map(|reminder| reminder.title)
        .collect();
    assert_eq!(titles, ["Made second, dragged to the top", "Made first"]);
}

// The place the file writes for a reminder is its place, wherever it sits in the file's list.
#[test]
fn a_reminders_written_place_counts_over_where_it_sits_in_the_file() {
    let mut store = Store::open_in_memory().unwrap();
    let listed_in_made_order = reminders_file(
        1_780_000_720_000,
        "2026-05-01",
        json!([
            { "id": "task-a", "title": "Made first", "done": false, "createdAt": 1_780_000_420_000_i64, "sortIndex": 1 },
            { "id": "task-b", "title": "Made second, dragged to the top", "done": false, "createdAt": 1_780_000_480_000_i64, "sortIndex": 0 },
        ]),
    );
    store.import(&listed_in_made_order).unwrap();
    let titles: Vec<String> = store
        .reminders_for(day("2026-05-01"))
        .unwrap()
        .into_iter()
        .map(|reminder| reminder.title)
        .collect();
    assert_eq!(titles, ["Made second, dragged to the top", "Made first"]);
}

// 6. An imported day can say it last changed before it was made.
#[test]
fn a_day_read_in_never_changed_before_it_was_made() {
    let mut store = Store::open_in_memory().unwrap();
    // Valid by the React Native app's rules (createdAt <= updatedAt, moodAt <= updatedAt). Its
    // `UNCHANGED_GRADE_TIME` is a grade time of 1 on a day made now.
    let file = export(
        1_780_000_720_000,
        &[(
            ENTRIES,
            json!({ "2026-05-01": { "date": "2026-05-01", "mood": "B", "note": "",
                "createdAt": 1_780_000_000_000_i64, "updatedAt": 1_780_000_000_000_i64, "moodAt": 1, "noteAt": 0 } }),
        )],
    );
    store.import(&file).unwrap();
    let entry = store.entry(day("2026-05-01")).unwrap().unwrap();
    assert!(
        entry.updated_at_ms >= entry.created_at_ms,
        "updated_at_ms {} is before created_at_ms {}",
        entry.updated_at_ms,
        entry.created_at_ms
    );
}

// 7. The change clock stops moving at its top, so "later than every time given out before" fails
// and no reminder can be added again (its id repeats).
#[test]
fn a_change_after_the_latest_possible_time_still_orders_after_it() {
    let mut store = Store::open_in_memory().unwrap();
    let d = day("2026-03-01");
    let first = store.set_mood(d, Mood::B, i64::MAX).unwrap();
    let second = store.set_mood(d, Mood::A, 5).unwrap();
    assert!(
        second.mood_at_ms > first.mood_at_ms,
        "the second change is stamped {} and the first {}",
        second.mood_at_ms,
        first.mood_at_ms
    );
}

#[test]
fn two_reminders_can_be_added_after_the_clock_read_the_latest_possible_time() {
    let mut store = Store::open_in_memory().unwrap();
    let d = day("2026-03-01");
    store.add_reminder(d, "first", "phoneA", i64::MAX).unwrap();
    let second = store.add_reminder(d, "second", "phoneA", 5);
    assert!(second.is_ok(), "{:?}", second.err().map(|err| err.to_string()));
}

// 8. A reminder id from a file that looks like one made here blocks the reminder made here at that time.
#[test]
fn a_reminder_can_be_added_at_a_time_an_imported_id_names() {
    let mut store = Store::open_in_memory().unwrap();
    let device = store.device_id("phoneA").unwrap();
    let file = reminders_file(
        1_000,
        "2026-03-01",
        json!([{ "id": format!("{device}-5000"), "title": "From a file", "done": false, "createdAt": 900 }]),
    );
    store.import(&file).unwrap();
    let made = store.add_reminder(day("2026-03-01"), "Made here", &device, 5_000);
    assert!(made.is_ok(), "{:?}", made.err().map(|err| err.to_string()));
}

fn photo_fixture() -> (tempfile::TempDir, std::path::PathBuf, std::path::PathBuf) {
    let dir = tempfile::tempdir().unwrap();
    let picked = dir.path().join("picked.jpg");
    std::fs::write(&picked, b"JPEG").unwrap();
    let folder = dir.path().join("day-photos");
    (dir, picked, folder)
}

// 9. A photo saved with a clock reading 16 digits of milliseconds is written under a name the next
// open does not read: the photo is not shown, and Clear All Data leaves the file.
#[test]
fn a_photo_saved_is_there_after_reopening_whatever_the_clock_read() {
    let (_dir, picked, folder) = photo_fixture();
    let d = day("2026-03-01");
    let saved = PhotoStore::open(&folder)
        .unwrap()
        .set_photo(d, &picked, 1_000_000_000_000_000)
        .unwrap();
    assert!(saved.exists());
    let mut reopened = PhotoStore::open(&folder).unwrap();
    let shown = reopened.photo(d);
    reopened.clear().unwrap();
    assert_eq!(
        (shown, saved.exists()),
        (Some(saved.clone()), false),
        "left: what the next open shows for the day, and whether Clear All Data left the file"
    );
}

// 10. A file whose stamp has a leading zero is taken as the day's photo, and the path handed out
// for it is a file that does not exist.
#[test]
fn the_path_given_for_a_days_photo_is_a_file_that_exists() {
    let (_dir, _picked, folder) = photo_fixture();
    std::fs::create_dir_all(&folder).unwrap();
    std::fs::write(folder.join("2026-03-01.007.jpg"), b"JPEG").unwrap();
    let store = PhotoStore::open(&folder).unwrap();
    if let Some(path) = store.photo(day("2026-03-01")) {
        assert!(path.exists(), "{} does not exist", path.display());
    }
}

// 11. "Counted in characters, as the person sees them": the cut takes the accent off the last
// letter and leaves half a flag.
#[test]
fn a_note_cut_at_the_limit_does_not_change_its_last_letter() {
    let accented = normalize_note(&format!("{}e\u{301}", "a".repeat(199)));
    assert!(
        !accented.ends_with('e'),
        "the note now ends in a bare e: its accent (U+0301) was cut off"
    );
}

#[test]
fn a_note_cut_at_the_limit_does_not_end_in_half_a_flag() {
    let flag = normalize_note(&format!("{}\u{1F1FA}\u{1F1F8}", "a".repeat(199)));
    assert!(
        !flag.ends_with('\u{1F1FA}'),
        "the note now ends in a lone regional indicator U+1F1FA, half of the US flag"
    );
}

//! What a file says about when things changed, and what a phone does with it.
#![allow(clippy::unwrap_used)]

use kairo_core::{Day, Habit, LATEST_TIME_MS, Mood, ReactNativeExport, Store};

fn read(store: &mut Store, text: &str) {
    store.import(&ReactNativeExport::parse(text).unwrap()).unwrap();
}

fn checked(store: &Store, day: Day, habit: Habit) -> bool {
    store
        .habits_for(day)
        .unwrap()
        .into_iter()
        .any(|h| h.habit == habit && h.checked)
}

/// Phone A checks a habit at 100 and B, which read it, clears it at 200. A's file made at 300 has
/// nothing newer than 100 to say, and must not check it again.
#[test]
fn an_old_check_off_in_a_new_file_does_not_undo_a_clear() {
    let (day, habit) = (Day::parse("2026-06-17").unwrap(), Habit::Workout);
    let (mut a, mut b) = (Store::open_in_memory().unwrap(), Store::open_in_memory().unwrap());
    a.set_habit_checked(day, habit, true, 100).unwrap();
    read(&mut b, &a.export(100).unwrap());
    assert!(checked(&b, day, habit));
    b.set_habit_checked(day, habit, false, 200).unwrap();
    for _ in 0..2 {
        read(&mut b, &a.export(300).unwrap());
        assert!(!checked(&b, day, habit), "the clear was undone");
    }
    // And the clear reaches A, which a file that left clears out could not do.
    read(&mut a, &b.export(400).unwrap());
    assert!(
        !checked(&a, day, habit),
        "the clear never reached the other phone"
    );
    a.set_habit_checked(day, habit, true, 500).unwrap();
    read(&mut b, &a.export(600).unwrap());
    assert!(checked(&b, day, habit), "a newer check-off was left out");
}

/// A file from before check-offs had times says only that it was so when it was made. A clear made
/// here after reading it stands when it is read again.
#[test]
fn a_file_with_no_times_does_not_undo_a_clear_made_since() {
    let (day, habit) = (Day::parse("2026-06-17").unwrap(), Habit::Workout);
    let mut a = Store::open_in_memory().unwrap();
    a.set_habit_checked(day, habit, true, 100).unwrap();
    let mut old: serde_json::Value = serde_json::from_str(&a.export(300).unwrap()).unwrap();
    old["kv"]
        .as_object_mut()
        .unwrap()
        .remove("kairo.habitSelections.times");
    let old = old.to_string();
    let mut b = Store::open_in_memory().unwrap();
    read(&mut b, &old);
    assert!(checked(&b, day, habit));
    b.set_habit_checked(day, habit, false, 200).unwrap();
    read(&mut b, &old);
    assert!(!checked(&b, day, habit));
}

/// A time a millisecond short of 2200 is one the file may hold. What is changed after it must still
/// be a time every Kairo reads.
#[test]
fn changes_after_the_last_time_a_file_may_hold_can_be_read_back() {
    let mut far = Store::open_in_memory().unwrap();
    let day = |n: u32| Day::from_ymd(2026, 6, n).unwrap();
    far.set_mood(day(1), Mood::A, 1_000).unwrap();
    let mut text: serde_json::Value = serde_json::from_str(&far.export(2_000).unwrap()).unwrap();
    let last = LATEST_TIME_MS - 1;
    text["exportedAtMs"] = last.into();
    let entries = text["kv"]["kairo.entries"]
        .as_str()
        .unwrap()
        .replace("1000", &last.to_string());
    text["kv"]["kairo.entries"] = entries.into();
    let text = text.to_string();

    let mut mine = Store::open_in_memory().unwrap();
    read(&mut mine, &text);
    mine.set_mood(day(1), Mood::F, 5_000).unwrap();
    for n in 2..=20 {
        mine.set_mood(day(n), Mood::B, 5_000).unwrap();
    }
    let back = ReactNativeExport::parse(&mine.export(6_000).unwrap()).unwrap();
    assert_eq!((back.days.len(), back.left_out.unreadable), (20, 0));
    // The file again undoes nothing, and a second round changes nothing.
    read(&mut mine, &text);
    assert_eq!(mine.entry(day(1)).unwrap().unwrap().mood, Mood::F);
    let mut other = Store::open_in_memory().unwrap();
    other.import(&back).unwrap();
    assert_eq!(other.entry(day(1)).unwrap().unwrap().mood, Mood::F);
}

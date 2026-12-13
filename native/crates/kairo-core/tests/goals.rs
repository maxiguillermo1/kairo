//! Goals in the store, with the React Native app's `goalsStorage.test.js` as the spec. Times are
//! passed in, so the tests that mock `Date.now()` there pass the same numbers here.

#![allow(clippy::unwrap_used, clippy::expect_used)]

use std::collections::BTreeMap;
use std::num::NonZeroU32;

use kairo_core::{CoreError, Day, Goal, GoalDetails, GoalKind, GoalLength, GoalProgress, GoalStatus, Store};
use proptest::prelude::*;

fn day(key: &str) -> Day {
    Day::parse(key).unwrap()
}

fn days(n: u32) -> GoalLength {
    GoalLength::Days(NonZeroU32::new(n).unwrap())
}

fn details(kind: GoalKind, title: &str, target_value: f64) -> GoalDetails {
    GoalDetails {
        target_value,
        ..GoalDetails::new(kind, title)
    }
}

fn made(store: &mut Store, length: Option<GoalLength>, target: f64, wall_ms: i64) -> Goal {
    store
        .create_goal(
            &details(GoalKind::Habit, "Run", target),
            length,
            "phoneA",
            wall_ms,
        )
        .unwrap()
}

fn held(store: &Store, id: &str) -> Goal {
    store.goal(id).unwrap().unwrap()
}

fn clock(store: &Store) -> i64 {
    store.change_clock().unwrap().last_ms()
}

// Row 72: a log moves the goal's activity time, and only a change to its fields moves their time.
#[test]
fn a_log_moves_the_activity_time_and_only_a_change_to_the_fields_moves_theirs() {
    let mut store = Store::open_in_memory().unwrap();
    let g = made(&mut store, Some(days(2)), 10.0, 1_000_000);
    assert_eq!((g.updated_at_ms, g.fields_at_ms), (1_000_000, 1_000_000));
    assert!(
        store
            .log_goal(&g.id, day("2026-05-11"), 1.0, "", 1_001_000)
            .unwrap()
    );
    let now = held(&store, &g.id);
    assert_eq!(
        (now.status, now.updated_at_ms, now.fields_at_ms),
        (GoalStatus::Active, 1_001_000, 1_000_000)
    );
    assert!(store.set_goal_length(&g.id, days(3), 1_002_000).unwrap());
    let now = held(&store, &g.id);
    assert_eq!((now.updated_at_ms, now.fields_at_ms), (1_002_000, 1_002_000));
    store
        .log_goal(&g.id, day("2026-05-12"), 1.0, "", 1_003_000)
        .unwrap();
    let now = held(&store, &g.id);
    assert_eq!((now.status, now.fields_at_ms), (GoalStatus::Active, 1_002_000));
    store
        .log_goal(&g.id, day("2026-05-13"), 1.0, "", 1_004_000)
        .unwrap();
    let now = held(&store, &g.id);
    assert_eq!(
        (now.status, now.updated_at_ms, now.fields_at_ms),
        (GoalStatus::Completed { at_ms: 1_004_000 }, 1_004_000, 1_004_000)
    );
    assert!(store.resume_goal(&g.id, 1_005_000).unwrap());
    assert_eq!(held(&store, &g.id).fields_at_ms, 1_005_000);
    assert!(store.pause_goal(&g.id, 1_006_000).unwrap());
    let now = held(&store, &g.id);
    assert_eq!(
        (now.status, now.fields_at_ms),
        (
            GoalStatus::Paused {
                at_ms: 1_006_000,
                completed_at_ms: None
            },
            1_006_000
        )
    );
    store.resume_goal(&g.id, 1_007_000).unwrap();
    assert!(store.complete_goal(&g.id, 1_008_000).unwrap());
    let now = held(&store, &g.id);
    assert_eq!(
        (now.status, now.fields_at_ms),
        (GoalStatus::Completed { at_ms: 1_008_000 }, 1_008_000)
    );
}

// Row 77: each change moves only the time of the part it touches, and the times survive a reopen.
#[test]
fn each_change_moves_only_the_time_of_its_part_across_a_reopen() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("kairo.db");
    let mut store = Store::open(&path).unwrap();
    let g = made(&mut store, Some(days(2)), 10.0, 2_000_000);
    assert_eq!(
        (g.status_at_ms, g.length_at_ms, g.details_at_ms),
        (2_000_000, 2_000_000, 2_000_000)
    );
    store.pause_goal(&g.id, 2_001_000).unwrap();
    let now = held(&store, &g.id);
    assert_eq!((now.status_at_ms, now.length_at_ms), (2_001_000, 2_000_000));
    // Row 78: pausing a paused goal keeps when it paused and takes the time.
    assert!(store.pause_goal(&g.id, 2_002_000).unwrap());
    let now = held(&store, &g.id);
    assert_eq!(
        (now.status, now.status_at_ms, now.length_at_ms),
        (
            GoalStatus::Paused {
                at_ms: 2_001_000,
                completed_at_ms: None
            },
            2_002_000,
            2_000_000
        )
    );
    store.set_goal_length(&g.id, days(3), 2_003_000).unwrap();
    let now = held(&store, &g.id);
    assert_eq!(
        (now.status_at_ms, now.length_at_ms, now.details_at_ms),
        (2_002_000, 2_003_000, 2_000_000)
    );
    store.resume_goal(&g.id, 2_004_000).unwrap();
    store
        .log_goal(&g.id, day("2026-05-11"), 1.0, "", 2_005_000)
        .unwrap();
    store
        .log_goal(&g.id, day("2026-05-12"), 1.0, "", 2_006_000)
        .unwrap();
    store
        .log_goal(&g.id, day("2026-05-13"), 1.0, "", 2_007_000)
        .unwrap();
    let before = held(&store, &g.id);
    assert_eq!(
        (
            before.status,
            before.status_at_ms,
            before.length_at_ms,
            before.details_at_ms
        ),
        (
            GoalStatus::Completed { at_ms: 2_007_000 },
            2_007_000,
            2_003_000,
            2_000_000
        )
    );
    let logs = store.goal_logs(&g.id).unwrap();
    drop(store);
    let store = Store::open(&path).unwrap();
    assert_eq!(held(&store, &g.id), before);
    assert_eq!(store.goal_logs(&g.id).unwrap(), logs);
}

// Row 78: a length set to what it already is keeps it and takes the time.
#[test]
fn a_length_set_to_what_it_already_is_takes_the_time() {
    let mut store = Store::open_in_memory().unwrap();
    let g = made(&mut store, Some(days(30)), 10.0, 5_000);
    assert!(store.set_goal_length(&g.id, days(30), 6_000).unwrap());
    let same = held(&store, &g.id);
    assert_eq!(
        (same.length, same.status, same.length_at_ms, same.status_at_ms),
        (Some(days(30)), GoalStatus::Active, 6_000, 5_000)
    );
    // Made after the first in the same millisecond, it takes a later time (row 86).
    store
        .set_goal_length(&g.id, GoalLength::NeverEnding, 6_000)
        .unwrap();
    assert_eq!(held(&store, &g.id).length_at_ms, 6_001);
}

#[test]
fn completing_a_goal_that_is_not_active_changes_nothing_not_even_the_clock() {
    let mut store = Store::open_in_memory().unwrap();
    let g = made(&mut store, None, 1.0, 1_000);
    assert!(store.complete_goal(&g.id, 2_000).unwrap());
    let done = held(&store, &g.id);
    assert_eq!(done.status, GoalStatus::Completed { at_ms: 2_000 });
    assert!(!store.complete_goal(&g.id, 3_000).unwrap());
    assert_eq!(held(&store, &g.id), done);
    assert_eq!(clock(&store), 2_000);
}

#[test]
fn a_new_log_replaces_the_days_row_and_the_same_log_again_writes_nothing() {
    let mut store = Store::open_in_memory().unwrap();
    let g = store
        .create_goal(
            &details(GoalKind::Target, "Daily walk", 30.0),
            None,
            "phoneA",
            1_000,
        )
        .unwrap();
    let d = day("2026-05-11");
    assert!(store.log_goal(&g.id, d, 20.0, "  First   log. ", 2_000).unwrap());
    assert!(store.log_goal(&g.id, d, 20.0, "Duplicate log.", 3_000).unwrap());
    let logs = store.goal_logs(&g.id).unwrap();
    assert_eq!(logs.len(), 1);
    assert_eq!(
        (logs[0].value, logs[0].note.as_str(), logs[0].created_at_ms),
        (20.0, "Duplicate log.", 3_000)
    );
    assert_eq!(store.goal_progress(&g.id, d).unwrap().current_value, 20.0);
    // The same value with an empty note changes the value.
    assert!(store.log_goal(&g.id, d, 25.0, "Duplicate log.", 4_000).unwrap());
    assert_eq!(store.goal_progress(&g.id, d).unwrap().current_value, 25.0);
    // A double tap: the same amount and note, after the note is tidied, writes nothing.
    let before = (
        held(&store, &g.id),
        store.goal_logs(&g.id).unwrap(),
        clock(&store),
    );
    assert!(!store.log_goal(&g.id, d, 25.0, " Duplicate  log.", 5_000).unwrap());
    assert_eq!(
        (
            held(&store, &g.id),
            store.goal_logs(&g.id).unwrap(),
            clock(&store)
        ),
        before
    );
}

#[test]
fn a_log_below_0_or_not_a_number_is_refused_and_writes_nothing() {
    let mut store = Store::open_in_memory().unwrap();
    let g = made(&mut store, None, 10.0, 1_000);
    for bad in [-1.0, f64::NAN, f64::INFINITY, f64::NEG_INFINITY, -0.000_1] {
        assert!(matches!(
            store.log_goal(&g.id, day("2026-05-12"), bad, "", 2_000),
            Err(CoreError::BadGoalValue(_))
        ));
    }
    assert!(store.goal_logs(&g.id).unwrap().is_empty());
    assert_eq!(clock(&store), 1_000);
    // 0 is a log: the day is logged and not done.
    assert!(
        store
            .log_goal(&g.id, day("2026-05-12"), 0.0, "rest", 2_000)
            .unwrap()
    );
    let progress = store.goal_progress(&g.id, day("2026-05-12")).unwrap();
    assert_eq!((progress.logged_days, progress.done_on_day), (0, false));
    // A note is one line, cut on whole characters at 200: the app's normalizeNote stops there
    // before goalsStorage's own slice(0, 240) is reached.
    let long = "é".repeat(300);
    store
        .log_goal(&g.id, day("2026-05-13"), 1.0, &long, 3_000)
        .unwrap();
    assert_eq!(store.goal_logs(&g.id).unwrap()[1].note.chars().count(), 200);
}

#[test]
fn paused_and_completed_goals_take_no_log() {
    let mut store = Store::open_in_memory().unwrap();
    let paused = made(&mut store, None, 10.0, 1_000);
    store.pause_goal(&paused.id, 2_000).unwrap();
    let done = made(&mut store, None, 10.0, 3_000);
    store.complete_goal(&done.id, 4_000).unwrap();
    for g in [&paused, &done] {
        let before = held(&store, &g.id);
        assert!(
            !store
                .log_goal(&g.id, day("2026-05-11"), 1.0, "Should not save", 9_000)
                .unwrap()
        );
        assert_eq!(held(&store, &g.id), before);
        assert!(store.goal_logs(&g.id).unwrap().is_empty());
    }
    assert_eq!(clock(&store), 4_000);
}

// "uses duration days for percent and supports never-ending counters".
#[test]
fn a_length_in_days_completes_the_goal_and_never_ending_reopens_it_at_0_percent() {
    let mut store = Store::open_in_memory().unwrap();
    let g = made(&mut store, Some(days(2)), 99.0, 1_000);
    store.log_goal(&g.id, day("2026-05-11"), 1.0, "", 2_000).unwrap();
    assert_eq!(
        store.goal_progress(&g.id, day("2026-05-11")).unwrap().percent,
        50.0
    );
    store.log_goal(&g.id, day("2026-05-12"), 1.0, "", 3_000).unwrap();
    assert_eq!(
        store.goal_progress(&g.id, day("2026-05-12")).unwrap().percent,
        100.0
    );
    assert_eq!(held(&store, &g.id).status, GoalStatus::Completed { at_ms: 3_000 });
    store
        .set_goal_length(&g.id, GoalLength::NeverEnding, 4_000)
        .unwrap();
    let endless = held(&store, &g.id);
    assert_eq!(
        (endless.status, endless.status_at_ms, endless.length_at_ms),
        (GoalStatus::Active, 4_000, 4_000)
    );
    assert_eq!(
        store.goal_progress(&g.id, day("2026-05-12")).unwrap().percent,
        0.0
    );
    // A goal that never ends does not complete by itself.
    for (n, key) in ["2026-05-13", "2026-05-14", "2026-05-15"].into_iter().enumerate() {
        store
            .log_goal(&g.id, day(key), 1.0, "", 5_000 + n as i64)
            .unwrap();
    }
    assert_eq!(held(&store, &g.id).status, GoalStatus::Active);
    // A paused goal that was completed keeps when, until never ending forgets it.
    let other = made(&mut store, None, 1.0, 10_000);
    store.complete_goal(&other.id, 11_000).unwrap();
    store.pause_goal(&other.id, 12_000).unwrap();
    assert_eq!(
        held(&store, &other.id).status,
        GoalStatus::Paused {
            at_ms: 12_000,
            completed_at_ms: Some(11_000)
        }
    );
    store
        .set_goal_length(&other.id, GoalLength::NeverEnding, 13_000)
        .unwrap();
    assert_eq!(
        held(&store, &other.id).status,
        GoalStatus::Paused {
            at_ms: 12_000,
            completed_at_ms: None
        }
    );
}

// With no length, the days logged count against the target, as `addGoalProgress` does.
#[test]
fn without_a_length_the_logged_days_reaching_the_target_complete_the_goal() {
    let mut store = Store::open_in_memory().unwrap();
    let g = made(&mut store, None, 2.0, 1_000);
    store.log_goal(&g.id, day("2026-05-11"), 5.0, "", 2_000).unwrap();
    assert_eq!(held(&store, &g.id).status, GoalStatus::Active);
    store.log_goal(&g.id, day("2026-05-12"), 1.0, "", 3_000).unwrap();
    assert_eq!(held(&store, &g.id).status, GoalStatus::Completed { at_ms: 3_000 });
}

#[test]
fn a_goal_needs_a_title_and_its_text_is_tidied_and_its_target_kept_above_0() {
    let mut store = Store::open_in_memory().unwrap();
    for title in ["", "   ", "\n\t"] {
        assert!(matches!(
            store.create_goal(&GoalDetails::new(GoalKind::Habit, title), None, "phoneA", 1_000),
            Err(CoreError::EmptyGoalTitle)
        ));
    }
    assert!(store.goals().unwrap().is_empty());
    for (target, kept) in [
        (f64::NAN, 1.0),
        (f64::INFINITY, 1.0),
        (0.0, 1.0),
        (-3.0, 1.0),
        (2.5, 2.5),
    ] {
        let g = store
            .create_goal(
                &details(GoalKind::Average, "  Read\n gently ", target),
                None,
                "phoneA",
                1_000,
            )
            .unwrap();
        assert_eq!(
            (g.details.title.as_str(), g.details.target_value),
            ("Read gently", kept)
        );
        assert_eq!(held(&store, &g.id), g);
    }
    let long = store
        .create_goal(
            &GoalDetails::new(GoalKind::Project, &"x".repeat(500)),
            None,
            "phoneA",
            1_000,
        )
        .unwrap();
    assert_eq!(long.details.title.len(), 160);
    // The app tidies every goal text with normalizeNote, which stops at 200 before the field's
    // own cut (model/goal.js), so a goal's notes keep 200 characters, not 1,000.
    let mut wordy = GoalDetails::new(GoalKind::Project, "Write");
    wordy.notes = "n".repeat(1_200);
    let wordy = store.create_goal(&wordy, None, "phoneA", 1_000).unwrap();
    assert_eq!(wordy.details.notes.chars().count(), 200);
}

#[test]
fn deleting_a_goal_takes_it_and_its_days_away_and_keeps_its_fields_as_a_dated_row() {
    let mut store = Store::open_in_memory().unwrap();
    let g = made(&mut store, Some(days(7)), 10.0, 1_000);
    store.set_goal_length(&g.id, days(30), 2_000).unwrap();
    store
        .log_goal(&g.id, day("2026-05-11"), 1.0, "note", 3_000)
        .unwrap();
    let keep = made(&mut store, None, 10.0, 3_500);
    assert!(store.delete_goal(&g.id, 4_000).unwrap());
    assert!(!store.delete_goal(&g.id, 5_000).unwrap());
    assert_eq!(store.goal(&g.id).unwrap(), None);
    assert_eq!(
        store
            .goals()
            .unwrap()
            .iter()
            .map(|g| g.id.clone())
            .collect::<Vec<_>>(),
        vec![keep.id]
    );
    assert!(store.goal_logs(&g.id).unwrap().is_empty());
    assert!(matches!(
        store.log_goal(&g.id, day("2026-05-12"), 1.0, "", 6_000),
        Err(CoreError::NoSuchGoal)
    ));
    assert!(matches!(
        store.pause_goal(&g.id, 6_000),
        Err(CoreError::NoSuchGoal)
    ));
    assert!(matches!(
        store.goal_progress(&g.id, day("2026-05-12")),
        Err(CoreError::NoSuchGoal)
    ));
    assert_eq!(clock(&store), 4_000);
}

#[test]
fn goals_list_active_then_completed_then_paused_newest_change_first() {
    let mut store = Store::open_in_memory().unwrap();
    let mut ids = BTreeMap::new();
    for (n, title) in ["Older", "Newer", "Newest", "Done", "Paused"]
        .into_iter()
        .enumerate()
    {
        let g = store
            .create_goal(
                &GoalDetails::new(GoalKind::Habit, title),
                None,
                "phoneA",
                1_000 * (n as i64 + 1),
            )
            .unwrap();
        ids.insert(title, g.id);
    }
    store.complete_goal(&ids["Done"], 9_000).unwrap();
    store.pause_goal(&ids["Paused"], 9_000).unwrap();
    let titles: Vec<String> = store
        .goals()
        .unwrap()
        .into_iter()
        .map(|g| g.details.title)
        .collect();
    assert_eq!(titles, ["Newest", "Newer", "Older", "Done", "Paused"]);
}

#[test]
fn a_goal_made_in_the_same_moment_as_another_takes_the_next_free_id() {
    let mut store = Store::open_in_memory().unwrap();
    let a = made(&mut store, None, 1.0, 1_000);
    let b = made(&mut store, None, 1.0, 1_000);
    assert_eq!((a.id.as_str(), b.id.as_str()), ("phoneA-1000", "phoneA-1001"));
}

#[test]
fn clear_all_data_removes_every_goal_and_its_days() {
    let mut store = Store::open_in_memory().unwrap();
    let g = made(&mut store, None, 10.0, 1_000);
    store.log_goal(&g.id, day("2026-05-11"), 1.0, "", 2_000).unwrap();
    let gone = made(&mut store, None, 10.0, 3_000);
    store.delete_goal(&gone.id, 4_000).unwrap();
    store.clear_all().unwrap();
    assert!(store.goals().unwrap().is_empty());
    assert!(store.goal_logs(&g.id).unwrap().is_empty());
    // The deleted goal's row went too. The clock stays, so the next goal still orders after it all.
    assert_eq!(made(&mut store, None, 1.0, 1).id, "phoneA-4001");
}

/// What a person can do to goals.
#[derive(Debug, Clone)]
enum Op {
    Create(GoalKind, Option<u32>, bool, u8),
    Log(usize, u32, u8, bool),
    Complete(usize),
    Pause(usize),
    Resume(usize),
    Length(usize, Option<u32>),
    Delete(usize),
    Reopen,
}

fn op() -> impl Strategy<Value = Op> {
    let kind = prop::sample::select(GoalKind::ALL.to_vec());
    prop_oneof![
        2 => (kind, prop::option::of(1u32..=4), any::<bool>(), 1u8..=4).prop_map(|(k, d, never, t)| Op::Create(k, d, never, t)),
        6 => (0usize..4, 1u32..=5, 0u8..=3, any::<bool>()).prop_map(|(g, d, v, n)| Op::Log(g, d, v, n)),
        1 => (0usize..4).prop_map(Op::Complete),
        1 => (0usize..4).prop_map(Op::Pause),
        1 => (0usize..4).prop_map(Op::Resume),
        1 => (0usize..4, prop::option::of(1u32..=4)).prop_map(|(g, d)| Op::Length(g, d)),
        1 => (0usize..4).prop_map(Op::Delete),
        1 => Just(Op::Reopen),
    ]
}

/// The model: what each goal is as the React Native app's rules say, by its own simple reckoning.
#[derive(Debug, Clone)]
struct Model {
    kind: GoalKind,
    target: f64,
    length: Option<GoalLength>,
    /// 0 active, 1 completed, 2 paused.
    status: u8,
    logs: BTreeMap<u32, (f64, String)>,
}

impl Model {
    fn completes(&self) -> bool {
        let logged = self.logs.values().filter(|(v, _)| *v > 0.0).count() as f64;
        match self.length {
            Some(GoalLength::Days(n)) => logged >= f64::from(n.get()),
            Some(GoalLength::NeverEnding) => false,
            None => logged >= self.target,
        }
    }
}

fn status_code(status: GoalStatus) -> u8 {
    match status {
        GoalStatus::Active => 0,
        GoalStatus::Completed { .. } => 1,
        GoalStatus::Paused { .. } => 2,
    }
}

fn length_of(choice: Option<u32>) -> GoalLength {
    choice.map_or(GoalLength::NeverEnding, days)
}

proptest! {
    #![proptest_config(ProptestConfig::with_cases(200))]

    /// Whatever a person does to a few goals, with the phone's clock reading anything and the app
    /// closed and opened at any point: each goal holds the status, length and days the rules give;
    /// its progress is what its days add up to; a change that writes stamps a time later than every
    /// time before and moves only its own part's time; a change that writes nothing moves no clock.
    #[test]
    fn goals_hold_what_the_rules_say(ops in prop::collection::vec((op(), 0i64..5_000), 0..50)) {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("kairo.db");
        let mut store = Store::open(&path).unwrap();
        let mut made: Vec<(String, Option<Model>)> = Vec::new();
        let mut newest = 0i64;
        for (op, wall_ms) in ops {
            let pick = |g: usize| (!made.is_empty()).then(|| g % made.len());
            let acted: Option<String> = match op {
                Op::Log(g, ..) | Op::Complete(g) | Op::Pause(g) | Op::Resume(g) | Op::Length(g, _) | Op::Delete(g) => pick(g).map(|i| made[i].0.clone()),
                _ => None,
            };
            let before: BTreeMap<String, Goal> = store.goals().unwrap().into_iter().map(|g| (g.id.clone(), g)).collect();
            // What the op wrote, by the model, and the part whose time it must move.
            let (wrote, part): (bool, Option<&str>) = match op {
                Op::Create(kind, d, never, target) => {
                    let length = match (d, never) { (Some(n), _) => Some(days(n)), (None, true) => Some(GoalLength::NeverEnding), (None, false) => None };
                    let g = store.create_goal(&details(kind, "Goal", f64::from(target)), length, "phoneA", wall_ms).unwrap();
                    made.push((g.id, Some(Model { kind, target: f64::from(target), length, status: 0, logs: BTreeMap::new() })));
                    (true, None)
                }
                Op::Reopen => {
                    drop(store);
                    store = Store::open(&path).unwrap();
                    (false, None)
                }
                Op::Log(g, d, v, with_note) => {
                    let Some(i) = pick(g) else { continue };
                    let value = [0.0, 1.0, 2.5, 4.0][usize::from(v)];
                    let note = if with_note { "a" } else { "" };
                    let result = store.log_goal(&made[i].0, Day::from_ymd(2026, 5, d).unwrap(), value, note, wall_ms);
                    match &mut made[i].1 {
                        None => { prop_assert!(matches!(result, Err(CoreError::NoSuchGoal))); (false, None) }
                        Some(m) => {
                            let expect = m.status == 0 && m.logs.get(&d) != Some(&(value, note.to_owned()));
                            prop_assert_eq!(result.unwrap(), expect);
                            if expect {
                                m.logs.insert(d, (value, note.to_owned()));
                                if m.completes() { m.status = 1; }
                            }
                            (expect, if expect && m.status == 1 { Some("status") } else { None })
                        }
                    }
                }
                Op::Complete(g) | Op::Pause(g) | Op::Resume(g) | Op::Length(g, _) | Op::Delete(g) => {
                    let Some(i) = pick(g) else { continue };
                    let id = made[i].0.clone();
                    let result = match op {
                        Op::Complete(_) => store.complete_goal(&id, wall_ms),
                        Op::Pause(_) => store.pause_goal(&id, wall_ms),
                        Op::Resume(_) => store.resume_goal(&id, wall_ms),
                        Op::Length(_, d) => store.set_goal_length(&id, length_of(d), wall_ms),
                        _ => store.delete_goal(&id, wall_ms),
                    };
                    match (&mut made[i].1, &op) {
                        (None, Op::Delete(_)) => { prop_assert!(!result.unwrap()); (false, None) }
                        (None, _) => { prop_assert!(matches!(result, Err(CoreError::NoSuchGoal))); (false, None) }
                        (Some(_), Op::Delete(_)) => { prop_assert!(result.unwrap()); made[i].1 = None; (true, None) }
                        (Some(m), Op::Complete(_)) => {
                            let wrote = m.status == 0;
                            if wrote { m.status = 1; }
                            prop_assert_eq!(result.unwrap(), wrote);
                            (wrote, wrote.then_some("status"))
                        }
                        (Some(m), Op::Pause(_)) => { m.status = 2; prop_assert!(result.unwrap()); (true, Some("status")) }
                        (Some(m), Op::Resume(_)) => { m.status = 0; prop_assert!(result.unwrap()); (true, Some("status")) }
                        (Some(m), Op::Length(_, d)) => {
                            let length = length_of(*d);
                            let reopens = length == GoalLength::NeverEnding && m.status == 1;
                            if reopens { m.status = 0; }
                            m.length = Some(length);
                            prop_assert!(result.unwrap());
                            (true, Some("length"))
                        }
                        _ => unreachable!(),
                    }
                }
            };
            let now = store.change_clock().unwrap().last_ms();
            if wrote {
                prop_assert!(now > newest, "a write stamped {} after {}", now, newest);
                newest = now;
            } else {
                prop_assert_eq!(now, newest, "a change that wrote nothing moved the clock");
            }
            let today = Day::from_ymd(2026, 5, 3).unwrap();
            let mut live = 0;
            for (id, model) in &made {
                let goal = store.goal(id).unwrap();
                let Some(m) = model else { prop_assert_eq!(goal, None); continue };
                live += 1;
                let goal = goal.unwrap();
                prop_assert_eq!(status_code(goal.status), m.status, "{:?}", op);
                prop_assert_eq!(goal.length, m.length);
                let logs: BTreeMap<u32, (f64, String)> = store.goal_logs(id).unwrap().into_iter().map(|l| (l.day.day_of_month(), (l.value, l.note))).collect();
                prop_assert_eq!(&logs, &m.logs);
                // The times keep their order, and a part's time is the newest stamp only when the
                // op changed that part of this goal.
                prop_assert!(goal.created_at_ms == goal.details_at_ms);
                prop_assert!(goal.status_at_ms <= goal.fields_at_ms && goal.length_at_ms <= goal.fields_at_ms);
                prop_assert!(goal.fields_at_ms <= goal.updated_at_ms && goal.updated_at_ms <= newest);
                if let Some(old) = before.get(id) {
                    let acted = wrote && Some(id) == acted.as_ref();
                    if !acted {
                        prop_assert_eq!(&goal, old, "a goal the op did not touch changed: {:?}", op);
                    }
                    let status_moves = acted && (part == Some("status") || goal.status != old.status);
                    let length_moves = acted && (part == Some("length") || goal.length != old.length);
                    prop_assert_eq!(goal.status_at_ms, if status_moves { now } else { old.status_at_ms }, "status time {:?}", op);
                    prop_assert_eq!(goal.length_at_ms, if length_moves { now } else { old.length_at_ms }, "length time {:?}", op);
                    prop_assert_eq!(goal.details_at_ms, old.details_at_ms);
                    prop_assert_eq!(&goal.details, &old.details);
                }
                // Progress, by the model's own reckoning.
                let positive: Vec<u32> = m.logs.iter().filter(|(_, (v, _))| *v > 0.0).map(|(d, _)| *d).collect();
                let current = if m.logs.is_empty() { 0.0 } else if m.kind == GoalKind::Average {
                    m.logs.values().map(|(v, _)| v).sum::<f64>() / m.logs.len() as f64
                } else { m.logs.values().map(|(v, _)| v).sum::<f64>() };
                let share = match m.length {
                    Some(GoalLength::Days(n)) => positive.len() as f64 / f64::from(n.get()),
                    Some(GoalLength::NeverEnding) => 0.0,
                    None => current / m.target,
                };
                let streak = (1..=3).rev().take_while(|d| positive.contains(d)).count() as u32;
                let progress = store.goal_progress(id, today).unwrap();
                prop_assert_eq!(progress, GoalProgress {
                    current_value: current,
                    logged_days: positive.len() as u32,
                    percent: share.min(1.0) * 100.0,
                    streak,
                    done_on_day: positive.contains(&3),
                });
            }
            prop_assert_eq!(store.goals().unwrap().len(), live);
        }
    }
}

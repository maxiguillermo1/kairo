//! The core against the React Native goals engine's own answers (a differential test).
//!
//! `fixtures/goal-engine-corpus.json` holds seeded cases and what that app's `normalizeGoal` and
//! `goalMath` gave for them. The React Native app left this repo on 2026-12-26 (`DECISIONS.md` § 30),
//! so the file is now a frozen record of its answers and nothing rewrites it. The test that wrote
//! it is in that app's last commit: `git show 1a1ac8e:src/data/model/goalEngineCorpus.test.js`.
//! Here every case goes through the core, and any answer that differs fails, with the case printed.
//! Change the file only for a rule Maxi has decided to change, and say so in `DECISIONS.md`.

#![allow(clippy::unwrap_used, clippy::expect_used)]

use std::num::NonZeroU32;

use kairo_core::{CoreError, Day, GoalDetails, GoalKind, GoalLength, GoalLog, GoalProgress, Store};
use serde_json::Value;

const CORPUS: &str = include_str!("fixtures/goal-engine-corpus.json");

fn corpus() -> Value {
    serde_json::from_str(CORPUS).expect("the corpus is JSON")
}

fn kind(id: &str) -> GoalKind {
    match id {
        "habit" => GoalKind::Habit,
        "target" => GoalKind::Target,
        "average" => GoalKind::Average,
        "project" => GoalKind::Project,
        other => panic!("unknown goal type {other}"),
    }
}

fn length(raw: &Value) -> Option<GoalLength> {
    match raw {
        Value::String(s) if s == "unset" => None,
        Value::String(s) if s == "never" => Some(GoalLength::NeverEnding),
        Value::Number(n) => {
            let days = u32::try_from(n.as_u64().expect("a whole number of days")).unwrap();
            Some(GoalLength::Days(NonZeroU32::new(days).expect("above 0")))
        }
        other => panic!("unknown length {other}"),
    }
}

/// Equal up to the last bit of a double that JSON's text can carry.
fn same(a: f64, b: f64) -> bool {
    a == b || (a - b).abs() <= 1e-9 * a.abs().max(b.abs())
}

fn text(case: &Value, key: &str) -> String {
    case[key].as_str().expect("text").to_owned()
}

/// The engine's answer with the core's one deliberate difference applied: a space just before the
/// cut is trimmed (`store::as_note` says why). The engine trims before it cuts, so a trailing space
/// in its answer can only come from the cut.
fn as_the_core_keeps_it(answer: String) -> String {
    answer.trim_end_matches(' ').to_owned()
}

#[test]
fn progress_matches_the_react_native_engine_on_every_case() {
    let corpus = corpus();
    let cases = corpus["progress"].as_array().expect("progress cases");
    assert!(cases.len() >= 400, "the corpus shrank to {} cases", cases.len());
    let mut store = Store::open_in_memory().unwrap();
    let mut wrong = Vec::new();
    for (i, case) in cases.iter().enumerate() {
        let mut details = GoalDetails::new(kind(case["type"].as_str().unwrap()), "Goal");
        details.target_value = case["target"].as_f64().unwrap();
        let wall = i64::try_from(i).unwrap() * 10 + 1_000;
        let goal = store
            .create_goal(&details, length(&case["length"]), "corpus", wall)
            .unwrap();
        let logs: Vec<GoalLog> = case["history"]
            .as_array()
            .unwrap()
            .iter()
            .map(|pair| GoalLog {
                day: Day::parse(pair[0].as_str().unwrap()).unwrap(),
                value: pair[1].as_f64().unwrap(),
                note: String::new(),
                created_at_ms: 1,
            })
            .collect();
        let day = Day::parse(case["day"].as_str().unwrap()).unwrap();
        let got = GoalProgress::of(&goal, &logs, day);
        let want = &case["out"];
        let agrees = same(goal.details.target_value, want["target"].as_f64().unwrap())
            && same(got.current_value, want["currentValue"].as_f64().unwrap())
            && u64::from(got.logged_days) == want["loggedDays"].as_u64().unwrap()
            && same(got.percent, want["percent"].as_f64().unwrap())
            && u64::from(got.streak) == want["streak"].as_u64().unwrap()
            && got.done_on_day == want["doneOnDay"].as_bool().unwrap();
        if !agrees {
            wrong.push(format!(
                "case {i}: {case}\n  core: target {} value {} days {} percent {} streak {} done {}",
                goal.details.target_value,
                got.current_value,
                got.logged_days,
                got.percent,
                got.streak,
                got.done_on_day
            ));
        }
    }
    assert!(
        wrong.is_empty(),
        "{} of {} cases differ from the React Native goals engine. Fix the core to match it; a \
         difference meant by design goes in `as_the_core_keeps_it` with its reason:\n{}",
        wrong.len(),
        cases.len(),
        wrong.join("\n")
    );
}

#[test]
fn text_is_tidied_as_the_react_native_engine_tidies_it_on_every_case() {
    let corpus = corpus();
    let cases = corpus["text"].as_array().expect("text cases");
    assert!(cases.len() >= 120, "the corpus shrank to {} cases", cases.len());
    let mut store = Store::open_in_memory().unwrap();
    let day = Day::parse("2026-05-01").unwrap();
    let mut wrong = Vec::new();
    for (i, case) in cases.iter().enumerate() {
        let mut details = GoalDetails::new(GoalKind::Habit, &text(case, "title"));
        details.unit = text(case, "unit");
        details.notes = text(case, "notes");
        let wall = i64::try_from(i).unwrap() * 10 + 1_000;
        let made = store.create_goal(&details, None, "corpus", wall);
        let got = match made {
            Err(CoreError::EmptyGoalTitle) => None,
            Err(other) => panic!("case {i}: {other}"),
            Ok(goal) => {
                store
                    .log_goal(&goal.id, day, 1.0, &text(case, "note"), wall + 1)
                    .unwrap();
                let note = store.goal_logs(&goal.id).unwrap()[0].note.clone();
                Some((goal.details.title, goal.details.unit, goal.details.notes, note))
            }
        };
        let want = &case["out"];
        let want = (!want.is_null()).then(|| {
            (
                as_the_core_keeps_it(text(want, "title")),
                as_the_core_keeps_it(text(want, "unit")),
                as_the_core_keeps_it(text(want, "notes")),
                as_the_core_keeps_it(text(want, "note")),
            )
        });
        if got != want {
            wrong.push(format!("case {i}: input {case}\n  core: {got:?}"));
        }
    }
    assert!(
        wrong.is_empty(),
        "{} of {} cases differ from the React Native goals engine. Fix the core to match it; a \
         difference meant by design goes in `as_the_core_keeps_it` with its reason:\n{}",
        wrong.len(),
        cases.len(),
        wrong.join("\n")
    );
}

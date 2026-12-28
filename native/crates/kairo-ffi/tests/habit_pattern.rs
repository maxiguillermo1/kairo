//! The year map names the habit its better days had in common, through the calls Swift makes.

#![allow(clippy::unwrap_used, clippy::expect_used)]

use kairo_ffi::{HabitKind, Kairo, MoodGrade};

#[test]
fn the_year_map_names_the_habit_of_the_better_days() {
    let dir = tempfile::tempdir().unwrap();
    let kairo = Kairo::open(
        dir.path().join("kairo.db").to_string_lossy().into_owned(),
        dir.path().join("day-photos").to_string_lossy().into_owned(),
    )
    .unwrap();
    assert_eq!(kairo.year_map(2026, "2026-12-31".into()).unwrap().pattern, None);
    for day in 1..=10 {
        let key = format!("2026-04-{day:02}");
        let good = day <= 5;
        kairo
            .set_mood(key.clone(), if good { MoodGrade::A } else { MoodGrade::C })
            .unwrap();
        if good {
            kairo.set_habit_checked(key, HabitKind::Workout, true).unwrap();
        }
    }
    // A check-off in another year does not count toward this one.
    kairo
        .set_habit_checked("2025-04-01".into(), HabitKind::Meditate, true)
        .unwrap();
    let pattern = kairo
        .year_map(2026, "2026-12-31".into())
        .unwrap()
        .pattern
        .unwrap();
    assert_eq!(
        (
            pattern.habit,
            pattern.label.as_str(),
            pattern.with,
            pattern.without
        ),
        (HabitKind::Workout, "Workout", 90, 70)
    );
    assert_eq!(kairo.year_map(2025, "2026-12-31".into()).unwrap().pattern, None);
}

#[test]
fn the_demo_year_shows_a_pattern() {
    let dir = tempfile::tempdir().unwrap();
    let kairo = Kairo::open(
        dir.path().join("kairo.db").to_string_lossy().into_owned(),
        dir.path().join("day-photos").to_string_lossy().into_owned(),
    )
    .unwrap();
    kairo.fill_demo_year(2026, "2026-12-13".into()).unwrap();
    let pattern = kairo
        .year_map(2026, "2026-12-31".into())
        .unwrap()
        .pattern
        .unwrap();
    println!("demo pattern: {pattern:?}");
    assert_eq!(pattern.habit, HabitKind::Workout);
}

#[test]
fn the_demo_year_names_its_highest_month() {
    let dir = tempfile::tempdir().unwrap();
    let kairo = Kairo::open(
        dir.path().join("kairo.db").to_string_lossy().into_owned(),
        dir.path().join("day-photos").to_string_lossy().into_owned(),
    )
    .unwrap();
    kairo.fill_demo_year(2026, "2026-12-13".into()).unwrap();
    let insights = kairo.year_insights(2026, "2026-12-13".into()).unwrap();
    println!("demo insights: {insights:?}");
    assert!(
        insights
            .iter()
            .any(|i| matches!(i, kairo_ffi::YearInsight::HighestMonth { .. }))
    );
}

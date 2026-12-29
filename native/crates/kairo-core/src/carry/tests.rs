#![allow(clippy::unwrap_used)]
use proptest::prelude::*;

use super::*;

fn day(n: u32) -> Day {
    Day::from_ymd(2026, 3, n).unwrap()
}

fn send(from: &Store, to: &mut Store) {
    assert!(to.merge_carried(&from.carried_days().unwrap(), &[]).unwrap());
}

#[test]
fn a_day_removed_on_one_phone_goes_from_the_other_and_does_not_come_back() {
    let (mut a, mut b) = (Store::open_in_memory().unwrap(), Store::open_in_memory().unwrap());
    a.set_mood(day(1), Mood::A, 100).unwrap();
    a.set_note(day(1), "sea", 101).unwrap();
    send(&a, &mut b);
    assert_eq!(b.entry(day(1)).unwrap().unwrap().note, "sea");
    let old = b.carried_days().unwrap();
    a.delete_day(day(1), 200).unwrap();
    send(&a, &mut b);
    assert_eq!(b.entry(day(1)).unwrap(), None);
    b.merge_carried(&old, &[]).unwrap();
    a.merge_carried(&old, &[]).unwrap();
    assert_eq!((a.count().unwrap(), b.count().unwrap()), (0, 0));
}

#[test]
fn a_mood_and_a_note_from_two_phones_both_stand() {
    let (mut a, mut b) = (Store::open_in_memory().unwrap(), Store::open_in_memory().unwrap());
    a.set_mood(day(1), Mood::B, 100).unwrap();
    send(&a, &mut b);
    b.set_note(day(1), "from b", 150).unwrap();
    a.set_mood(day(1), Mood::F, 160).unwrap();
    send(&a, &mut b);
    send(&b, &mut a);
    for phone in [&a, &b] {
        let held = phone.entry(day(1)).unwrap().unwrap();
        assert_eq!((held.mood, held.note.as_str()), (Mood::F, "from b"));
    }
}

#[test]
fn a_sender_who_keeps_notes_to_itself_leaves_the_note_here_alone() {
    let mut a = Store::open_in_memory().unwrap();
    a.set_mood(day(1), Mood::B, 100).unwrap();
    a.set_note(day(1), "mine", 110).unwrap();
    let grade = CarriedGrade {
        mood: Mood::A,
        at_ms: 500,
        created_at_ms: 100,
    };
    a.merge_carried(
        &[CarriedDay {
            day: day(1),
            removed_at_ms: 0,
            grade: Some(grade),
            note: None,
        }],
        &[],
    )
    .unwrap();
    let held = a.entry(day(1)).unwrap().unwrap();
    assert_eq!((held.mood, held.note.as_str()), (Mood::A, "mine"));
}

#[test]
fn an_impossible_time_changes_nothing_at_all() {
    let mut a = Store::open_in_memory().unwrap();
    let with = |n, at_ms| CarriedDay {
        day: day(n),
        removed_at_ms: 0,
        grade: Some(CarriedGrade {
            mood: Mood::A,
            at_ms,
            created_at_ms: 1,
        }),
        note: None,
    };
    for bad in [-1, i64::MAX] {
        assert!(a.merge_carried(&[with(1, 5), with(2, bad)], &[]).is_err());
        assert_eq!(a.count().unwrap(), 0);
    }
}

#[test]
fn a_change_made_after_a_merge_orders_after_it_whatever_the_clock_says() {
    let (mut ahead, mut behind) = (Store::open_in_memory().unwrap(), Store::open_in_memory().unwrap());
    ahead.set_mood(day(1), Mood::B, 9_000).unwrap();
    send(&ahead, &mut behind);
    behind.set_mood(day(1), Mood::F, 5).unwrap();
    send(&behind, &mut ahead);
    assert_eq!(ahead.entry(day(1)).unwrap().unwrap().mood, Mood::F);
}

#[test]
fn each_clear_has_a_name_and_days_asked_for_before_it_do_not_come_in_after() {
    let mut a = Store::open_in_memory().unwrap();
    assert!(a.clears().unwrap().is_empty());
    a.set_mood(day(1), Mood::B, 100).unwrap();
    let on_their_way = a.carried_days().unwrap();
    a.clear_all().unwrap();
    assert!(!a.merge_carried(&on_their_way, &[]).unwrap());
    assert_eq!(a.count().unwrap(), 0);
    a.clear_all().unwrap();
    let names = a.clears().unwrap();
    assert!(names.len() == 2 && names[0] != names[1] && names.iter().all(|n| n.len() == 32));
    assert!(a.merge_carried(&on_their_way, &names).unwrap());
}

proptest! {
    /// Three phones change the same few days in any order and meet in any order, with some of what
    /// they send arriving twice. Once each has heard the others until nothing is new, they agree.
    #[test]
    fn three_phones_end_with_the_same_days(steps in prop::collection::vec((0usize..3, 0u8..5, 1u32..4, 0usize..6), 1..60)) {
        let mut phones: Vec<Store> = (0..3).map(|_| Store::open_in_memory().unwrap()).collect();
        let moods = [Mood::APlus, Mood::A, Mood::B, Mood::C, Mood::D, Mood::F];
        for (i, (who, what, on, value)) in steps.into_iter().enumerate() {
            // Clocks disagree, and some changes fall on one moment.
            let wall = 1_000 + (i as i64 / 2) * 10 + who as i64 * 25;
            match what {
                0 | 1 => { phones[who].set_mood(day(on), moods[value], wall).unwrap(); }
                2 => { let _ = phones[who].set_note(day(on), ["", "a", "b", "c", "d", "e"][value], wall); }
                3 => { phones[who].delete_day(day(on), wall).unwrap(); }
                _ => {
                    let sent = phones[who].carried_days().unwrap();
                    phones[value % 3].merge_carried(&sent, &[]).unwrap();
                    phones[value % 3].merge_carried(&sent, &[]).unwrap();
                }
            }
        }
        for _ in 0..3 {
            for from in 0..3 {
                let sent = phones[from].carried_days().unwrap();
                for phone in &mut phones { phone.merge_carried(&sent, &[]).unwrap(); }
            }
        }
        let first = phones[0].carried_days().unwrap();
        prop_assert_eq!(&first, &phones[1].carried_days().unwrap());
        prop_assert_eq!(&first, &phones[2].carried_days().unwrap());
    }
}

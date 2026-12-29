//! Smaller promises, one at a time. Each was a fault an independent reviewer planted and no journey saw.
#![allow(clippy::unwrap_used, clippy::expect_used, clippy::panic)]

mod people;

use std::fs;

use kairo_core::Mood;
use people::*;
use serde_json::{Value, json};
use vault::{Cloud, CloudError, Device, Http, KeyError, SyncError, approve, spoken_code};

fn two() -> (Person, Phone, Phone) {
    let (person, session) = Person::new();
    let (a, recovery) = Phone::first(&person, session);
    let b = Phone::recovered(&person, &recovery);
    (person, a, b)
}

fn folder(phone: &Phone) -> std::path::PathBuf {
    fs::read_dir(phone.home.path())
        .unwrap()
        .flatten()
        .next()
        .unwrap()
        .path()
}

/// Changes what one kind of request answers.
struct Bends<'a>(&'a mut Http, fn(&mut Value));
impl Cloud for Bends<'_> {
    fn call(&mut self, function: &str, arguments: Value) -> Result<Value, CloudError> {
        let mut said = self.0.call(function, arguments)?;
        if function == "vault_pull" {
            (self.1)(&mut said);
        }
        Ok(said)
    }
}

#[test]
fn a_page_the_phone_could_not_save_is_read_again() {
    let (_p, mut a, mut b) = two();
    a.store().set_mood(day(1), Mood::A, 1).unwrap();
    a.synced();
    b.synced();
    a.store().set_mood(day(1), Mood::B, 5).unwrap();
    a.synced();
    // The phone's store refuses, as a full phone's does.
    let db = rusqlite::Connection::open(folder(&b).join("history-1/kairo.db")).unwrap();
    db.execute_batch(
        "CREATE TRIGGER no BEFORE INSERT ON mood_entries BEGIN SELECT raise(ABORT, 'no room'); END;
         CREATE TRIGGER nor BEFORE UPDATE ON mood_entries BEGIN SELECT raise(ABORT, 'no room'); END",
    )
    .unwrap();
    assert!(matches!(b.sync(), Err(SyncError::Disk(_))));
    db.execute_batch("DROP TRIGGER no; DROP TRIGGER nor").unwrap();
    b.synced();
    assert_eq!(b.days(), [row(1, "B", "")]);
}

#[test]
fn a_change_left_out_of_a_page_is_not_passed_over() {
    let (_p, mut a, mut b) = two();
    for n in 1..=3 {
        a.store().set_mood(day(n), Mood::A, i64::from(n)).unwrap();
    }
    a.synced();
    let mut bent = Bends(&mut b.cloud, |said| {
        if let Some(changes) = said["changes"].as_array_mut().filter(|c| c.len() > 1) {
            changes.remove(1);
        }
    });
    assert!(matches!(
        b.account.sync(&mut bent, &mut b.ring),
        Err(SyncError::Nonsense)
    ));
    let mut none = Bends(&mut b.cloud, |said| said["changes"] = json!([]));
    assert!(matches!(
        b.account.sync(&mut none, &mut b.ring),
        Err(SyncError::Nonsense)
    ));
    b.synced();
    assert_eq!(b.days().len(), 3);
}

#[test]
fn a_change_from_a_newer_app_stops_nothing_and_is_not_called_damage() {
    let (_p, mut a, mut b) = two();
    a.store().set_mood(day(1), Mood::A, 1).unwrap();
    a.store().set_mood(day(2), Mood::B, 1).unwrap();
    a.synced();
    let mut bent = Bends(&mut b.cloud, |said| {
        if said["changes"][0]["body"].is_string() {
            said["changes"][0]["body"] = json!("2:00");
        }
    });
    let done = b.account.sync(&mut bent, &mut b.ring).unwrap();
    assert_eq!((done.newer, done.damaged, done.everything()), (1, 0, false));
    assert_eq!(b.days().len(), 1);
    // The app that can read it begins again where the old one could not.
    let file = fs::read_dir(b.home.path())
        .unwrap()
        .next()
        .unwrap()
        .unwrap()
        .path();
    rusqlite::Connection::open(file.join("sync.db"))
        .unwrap()
        .pragma_update(None, "user_version", 0)
        .unwrap();
    b.close_and_open();
    b.synced();
    assert_eq!(b.days().len(), 2);
}

#[test]
fn everything_unsent_is_put_aside_at_a_clear_elsewhere() {
    let (_p, mut a, mut b) = two();
    a.synced();
    b.synced();
    for n in 1..=3 {
        b.store().set_mood(day(n), Mood::B, i64::from(n)).unwrap();
    }
    a.store().clear_all().unwrap();
    a.synced();
    assert_eq!(b.sync().unwrap().set_aside, 3);
    let held = b.account.held().unwrap();
    assert_eq!(held.iter().map(|h| h.contents.len()).sum::<usize>(), 3);
}

#[test]
fn a_server_from_before_a_clear_empties_nothing() {
    let (p, mut a, _b) = two();
    a.synced();
    a.store().clear_all().unwrap();
    a.store().set_mood(day(1), Mood::A, 1).unwrap();
    a.synced();
    db(&format!(
        "update vault_private.accounts set generation = 1 where owner = '{0}'; delete from vault_private.steps where owner = '{0}'",
        p.id
    ));
    a.synced();
    assert!(
        a.account.last_confirmed().unwrap().0 > 2,
        "the server was brought forward"
    );
    assert_eq!(a.days().len(), 1);
}

#[test]
fn what_a_kill_left_behind_is_gone_at_the_next_open() {
    let (_p, mut a, _b) = two();
    a.store().set_mood(day(1), Mood::A, 1).unwrap();
    let at = folder(&a);
    fs::create_dir(at.join("history-7")).unwrap();
    fs::write(at.join("held-x.coming"), "private").unwrap();
    a.close_and_open();
    assert!(!at.join("history-7").exists() && !at.join("held-x.coming").exists());
    assert_eq!(a.days().len(), 1);
}

#[test]
fn a_devices_place_is_its_keys_and_a_revoked_one_is_not_approved_again() {
    let (p, mut a, b) = two();
    let another = Device::make().unwrap();
    let mut session = p.sign_in();
    let taken = session.cloud.call(
        "vault_join",
        json!({ "device_id": a.ring.device.id, "public_key": another.public_key(), "word": "x" }),
    );
    assert_eq!(taken.unwrap_err(), CloudError::NotAllowed);
    a.cloud
        .call("vault_revoke", json!({ "device_id": b.ring.device.id }))
        .unwrap();
    let key = a.key();
    assert_eq!(
        approve(&mut a.cloud, &key, &b.ring.device.id, &b.ring.device.public_key()).unwrap(),
        None
    );
    // Nor once the new key is made and others may be let in again.
    a.synced();
    let key = a.key();
    assert_eq!(
        approve(&mut a.cloud, &key, &b.ring.device.id, &b.ring.device.public_key()).unwrap(),
        None
    );
    let mut lost = b;
    let back = lost.joins();
    assert_eq!(back.unwrap_err(), KeyError::Cloud(CloudError::NotAllowed));
}

#[test]
fn a_request_has_a_most_and_a_code_has_eighty_bits() {
    let (p, mut a, _b) = two();
    let many: Vec<Value> = (0..501)
        .map(|n| json!({ "id": format!("{n:064}"), "sealed": true, "body": "1:00" }))
        .collect();
    let said = a
        .cloud
        .call("vault_push", json!({ "generation": 1, "changes": many }));
    assert!(matches!(said, Err(CloudError::Refused(_))));
    assert_eq!(p.changes(), 0);
    let key = a.key();
    let new = Phone::locked(&p);
    let code = approve(
        &mut a.cloud,
        &key,
        &new.ring.device.id,
        &new.ring.device.public_key(),
    )
    .unwrap()
    .unwrap();
    for shown in [code, spoken_code(&new.ring.device.public_key())] {
        assert_eq!(shown.chars().filter(|c| *c != '-').count(), 16);
    }
}

/// Does something once, just before or just after the first request of one kind. After, the answer is lost.
struct Once<'a>(&'a mut Http, &'static str, bool, Option<Box<dyn FnOnce() + 'a>>);
impl Cloud for Once<'_> {
    fn call(&mut self, function: &str, arguments: Value) -> Result<Value, CloudError> {
        let act = if function == self.1 { self.3.take() } else { None };
        let Some(act) = act else {
            return self.0.call(function, arguments);
        };
        if self.2 {
            self.0.call(function, arguments)?;
            act();
            return Err(CloudError::NoAnswer);
        }
        act();
        self.0.call(function, arguments)
    }
}

#[test]
fn a_day_saved_while_a_clear_is_on_its_way_is_put_aside() {
    let (_p, mut a, mut b) = two();
    a.store().set_mood(day(1), Mood::D, 1).unwrap();
    a.synced();
    b.synced();
    a.store().clear_all().unwrap();
    let mut other = Once(
        &mut a.cloud,
        "vault_reset",
        false,
        Some(Box::new(|| {
            b.store().set_mood(day(9), Mood::A, 50).unwrap();
            b.synced();
        })),
    );
    let done = a.account.sync(&mut other, &mut a.ring).unwrap();
    drop(other);
    assert_eq!((done.set_aside, a.days().len()), (1, 0));
    let held = a.account.held().unwrap();
    assert!(String::from_utf8_lossy(&held[0].contents[0]).contains("2026-05-09"));
}

#[test]
fn what_was_cleared_on_purpose_is_not_offered_back() {
    let (_p, mut a, _b) = two();
    a.store().set_mood(day(1), Mood::D, 1).unwrap();
    // The server has the day and this phone never heard so.
    let mut lost = Once(&mut a.cloud, "vault_push", true, Some(Box::new(|| ())));
    assert!(a.account.sync(&mut lost, &mut a.ring).is_err());
    drop(lost);
    a.store().clear_all().unwrap();
    a.synced();
    assert_eq!(a.account.held().unwrap(), []);
    assert_eq!(a.days(), []);
}

/// Each step is signed, so the server cannot make one up. It cannot leave one out either.
#[test]
fn a_step_the_server_leaves_out_is_noticed() {
    let (_p, mut a, mut b) = two();
    a.store().set_mood(day(1), Mood::A, 1).unwrap();
    a.synced();
    b.synced();
    a.store().clear_all().unwrap();
    a.synced();
    a.account.agree_to("", 1).unwrap();
    a.synced();
    let mut bent = Bends(&mut b.cloud, |said| {
        if let Some(steps) = said["steps"].as_array_mut() {
            steps.retain(|s| s["kind"] != "clear");
        }
    });
    let read = b.account.sync(&mut bent, &mut b.ring);
    assert!(matches!(read, Err(SyncError::StepNotProven)), "{read:?}");
    b.synced();
    assert_eq!(b.days(), []);
}

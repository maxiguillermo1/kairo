//! What an independent reviewer broke, each as they reproduced it (2026-12-28), and how it must be now.
#![allow(clippy::unwrap_used, clippy::expect_used, clippy::panic)]

mod people;

use std::fs;
use std::path::Path;

use kairo_cloud::APP;
use kairo_core::{Mood, Store};
use people::*;
use serde_json::{Value, json};
use tempfile::TempDir;
use vault::{AccountKey, Cloud, CloudError, Http, Joined, KeyError, Scope, SyncError, approve, join};

/// Everything back to how the folder was, as a phone restored from its own backup.
fn restore(phone: &mut Phone, from: &Path) {
    let elsewhere = TempDir::new().unwrap();
    phone.account = open(elsewhere.path(), &phone.person);
    fs::remove_dir_all(phone.home.path()).unwrap();
    copy(from, phone.home.path());
    phone.account = open(phone.home.path(), &phone.person);
}
fn dir(phone: &Phone) -> std::path::PathBuf {
    fs::read_dir(phone.home.path())
        .unwrap()
        .flatten()
        .next()
        .unwrap()
        .path()
}
/// Does something once, just before (or after) the first request of one kind.
struct During<'a> {
    cloud: &'a mut Http,
    at: &'static str,
    after: bool,
    act: Option<Box<dyn FnOnce() + 'a>>,
}
impl Cloud for During<'_> {
    fn call(&mut self, f: &str, a: Value) -> Result<Value, CloudError> {
        let hit = f == self.at && self.act.is_some();
        if hit && !self.after {
            (self.act.take().unwrap())();
        }
        let out = self.cloud.call(f, a);
        if hit && self.after {
            (self.act.take().unwrap())();
        }
        out
    }
}

fn two() -> (Person, Phone, Phone, String) {
    let (person, session) = Person::new();
    let (a, recovery) = Phone::first(&person, session);
    let b = Phone::recovered(&person, &recovery);
    (person, a, b, recovery)
}

#[test]
fn a_change_landing_during_a_resend_is_not_skipped() {
    let (_p, mut a, mut b, recovery) = two();
    a.store().set_mood(day(1), Mood::C, 1).unwrap();
    a.synced();
    b.synced();
    a.store().set_mood(day(1), Mood::A, 10).unwrap();
    b.store().set_mood(day(1), Mood::F, 5).unwrap();
    // b has read; a's newer edit lands; b's older one lands after it.
    {
        let a = &mut a;
        let mut c = During {
            cloud: &mut b.cloud,
            at: "vault_push",
            after: false,
            act: Some(Box::new(move || a.synced())),
        };
        assert!(b.account.sync(&mut c, &mut b.ring).unwrap().everything());
    }
    b.store().set_mood(day(2), Mood::B, 20).unwrap();
    let done = {
        let b = &mut b;
        let mut c = During {
            cloud: &mut a.cloud,
            at: "vault_push",
            after: false,
            act: Some(Box::new(move || b.synced())),
        };
        a.account.sync(&mut c, &mut a.ring).unwrap()
    };
    println!(
        "a: {done:?} everything={} waiting={} days={:?}",
        done.everything(),
        a.account.waiting().unwrap(),
        a.days()
    );
    for _ in 0..3 {
        a.synced();
    }
    let mut c = Phone::recovered(&_p, &recovery);
    c.synced();
    println!("after 3 more syncs a={:?} clean phone={:?}", a.days(), c.days());
    assert_eq!(a.days(), c.days());
}

struct Says {
    answers: Vec<Value>,
    heard: Vec<(String, Value)>,
}
impl Cloud for Says {
    fn call(&mut self, f: &str, a: Value) -> Result<Value, CloudError> {
        self.heard.push((f.into(), a));
        Ok(self.answers.remove(0))
    }
}

#[test]
fn a_new_phone_refuses_a_key_the_server_made() {
    let scope = Scope {
        app: APP.into(),
        person: "p".into(),
    };
    let mut phone = ring();
    let (id, public) = (phone.device.id.clone(), phone.device.public_key());
    let key = |byte: u8| AccountKey::from_keychain(&[byte; 32], scope.clone()).unwrap();
    // The server's own key, sealed to the new phone's public key by the vault's own public functions.
    // The trusted phone holds another, and shows its code.
    let mut catch = Says {
        answers: vec![json!({ "approved": true }); 2],
        heard: vec![],
    };
    let code = approve(&mut catch, &key(1), &id, &public).unwrap().unwrap();
    let servers_code = approve(&mut catch, &key(7), &id, &public).unwrap().unwrap();
    assert_ne!(code, servers_code);
    let mut server = Says {
        answers: vec![
            json!({ "generation": 1, "head": 0, "key_id": key(7).id(), "recovery": "00", "sealed_key": catch.heard[1].1["sealed_key"] }),
        ],
        heard: vec![],
    };
    let Joined::Offered(offer) = join(&mut server, &scope, &mut phone).unwrap() else {
        panic!("used without asking")
    };
    assert_eq!(
        offer.accept(&mut server, &mut phone, &code).unwrap_err(),
        KeyError::WrongCode
    );
    assert_eq!(server.heard.len(), 1, "nothing was sent after");
}

#[test]
fn an_unapproved_sign_in_cannot_empty_every_phone() {
    let (p, mut a, mut b, _r) = two();
    a.store().set_mood(day(1), Mood::A, 1).unwrap();
    a.synced();
    b.synced();
    let mut thief = Phone::locked(&p); // password only: no key, not approved
    let said = thief.cloud.call(
        "vault_reset",
        json!({"generation":1,"reset_id":"e".repeat(64),"seen":1,"proof":"e".repeat(64),"terms":"x"}),
    );
    assert_eq!(said.unwrap_err(), CloudError::NotAllowed);
    a.sync().unwrap();
    b.sync().unwrap();
    println!(
        "a={:?} b={:?} held a={} b={} server={}",
        a.days(),
        b.days(),
        a.account.held().unwrap().len(),
        b.account.held().unwrap().len(),
        p.changes()
    );
    let r = thief
        .cloud
        .call("vault_revoke", json!({"device_id": a.ring.device.id}));
    assert_eq!(r.unwrap_err(), CloudError::NotAllowed);
    assert!(a.sync().is_ok());
    assert_eq!(a.days().len(), 1);
}

#[test]
fn a_revoke_stops_a_push_and_a_pull_already_waiting() {
    let (p, mut a, mut b, _r) = two();
    a.store().set_mood(day(1), Mood::A, 1).unwrap();
    a.synced();
    let mut slips = vec![];
    for f in ["vault_push", "vault_pull", "vault_reset"] {
        if f != "vault_push" {
            b = Phone::recovered(&p, &_r);
        }
        // The revoke, done as its function does it, holds the account's row a moment.
        let sql = format!(
            "begin; select 1 from vault_private.accounts where owner='{0}' for update; update vault_private.devices set revoked_at=now(), sealed_key=null where owner='{0}' and device_id='{1}'; select pg_sleep(1); commit;",
            p.id, b.ring.device.id
        );
        let t = std::thread::spawn(move || db(&sql));
        std::thread::sleep(std::time::Duration::from_millis(400));
        let args = match f {
            "vault_push" => {
                json!({"generation":1,"changes":[{"id":"a".repeat(64),"sealed":true,"body":"1:00"}]})
            }
            "vault_pull" => json!({"generation":1,"step":"","after":0,"most":5}),
            _ => {
                json!({"generation":1,"reset_id":"d".repeat(64),"seen":1,"proof":"d".repeat(64),"terms":"x"})
            }
        };
        let said = b.cloud.call(f, args.clone());
        t.join().unwrap();
        println!(
            "{f} waiting while revoked: {}; asked again: {:?}",
            said.as_ref()
                .map(|v| v.to_string().chars().take(90).collect::<String>())
                .unwrap_or_else(|e| e.to_string()),
            b.cloud.call(f, args)
        );
        if said.is_ok() {
            slips.push(f)
        }
    }
    assert!(slips.is_empty(), "went through after the revoke: {slips:?}");
}

#[test]
fn a_clear_during_a_read_stays_cleared() {
    let (_p, mut a, mut b, _r) = two();
    for n in 1..=3 {
        a.store().set_mood(day(n), Mood::D, i64::from(n)).unwrap();
    }
    a.synced();
    let file = dir(&b).join("history-1/kairo.db");
    // The person taps Clear in the app (its own handle on the file) while b is reading.
    let mut c = During {
        cloud: &mut b.cloud,
        at: "vault_pull",
        after: true,
        act: Some(Box::new(move || Store::open(&file).unwrap().clear_all().unwrap())),
    };
    let first = b.account.sync(&mut c, &mut b.ring).unwrap();
    drop(c);
    println!(
        "b after clear mid-read: {first:?} waiting={} days={}",
        b.account.waiting().unwrap(),
        b.days().len()
    );
    b.synced();
    a.synced();
    b.synced();
    println!("after everyone synced: a={:?} b={:?}", a.days(), b.days());
    assert!(b.days().is_empty(), "cleared days came back for good");
}

/// A phone that cleared once, was backed up, later followed another's clear and cleared again, then restored.
fn restored() -> (Person, Phone, Phone) {
    let (p, mut a, mut b, _r) = two();
    a.store().set_mood(day(1), Mood::A, 1).unwrap();
    a.synced();
    b.synced();
    a.store().clear_all().unwrap();
    a.synced();
    b.synced(); // gen 2
    let backup = TempDir::new().unwrap();
    copy(a.home.path(), backup.path());
    b.store().clear_all().unwrap();
    b.synced();
    a.synced(); // gen 3, a follows
    a.store().clear_all().unwrap();
    a.synced();
    b.synced(); // gen 4
    restore(&mut a, backup.path());
    a.synced();
    (p, a, b)
}

#[test]
fn a_clear_on_a_restored_phone_clears() {
    let (p, mut a, mut b) = restored();
    b.store().set_mood(day(5), Mood::F, 50).unwrap();
    b.synced();
    a.synced();
    assert_eq!(a.days().len(), 1);
    a.store().clear_all().unwrap();
    println!(
        "cleared; a={:?} waiting={}",
        a.days(),
        a.account.waiting().unwrap()
    );
    let done = a.sync().unwrap();
    b.synced();
    println!(
        "sync {done:?} everything={} waiting={} a={:?} b={:?} server={}",
        done.everything(),
        a.account.waiting().unwrap(),
        a.days(),
        b.days(),
        p.changes()
    );
    assert!(
        a.days().is_empty(),
        "the clear was thrown away and its days came back"
    );
}

#[test]
fn held_work_is_not_written_over() {
    let (_p, mut a, mut b) = restored();
    b.store().clear_all().unwrap();
    b.synced();
    a.synced(); // gen 5: a's folder 3
    let _ = &mut a;
    // Same as f06, but one more clear by b before a's, so a's name is of an older generation.
    let (_p, mut a, mut b) = {
        let (p, mut a, mut b, _r) = two();
        a.store().set_mood(day(1), Mood::A, 1).unwrap();
        a.synced();
        b.synced();
        a.store().clear_all().unwrap();
        a.synced();
        b.synced();
        let backup = TempDir::new().unwrap();
        copy(a.home.path(), backup.path());
        b.store().clear_all().unwrap();
        b.synced();
        a.synced();
        a.store().clear_all().unwrap();
        a.synced();
        b.synced();
        b.store().clear_all().unwrap();
        b.synced(); // 5
        restore(&mut a, backup.path());
        a.synced();
        (p, a, b)
    };
    a.store().clear_all().unwrap();
    a.store().set_mood(day(11), Mood::A, 100).unwrap();
    let one = a.sync().unwrap();
    println!(
        "first: {one:?} held={:?}",
        a.account
            .held()
            .unwrap()
            .iter()
            .map(|h| h.contents.len())
            .collect::<Vec<_>>()
    );
    a.store().set_mood(day(12), Mood::B, 110).unwrap();
    b.store().clear_all().unwrap();
    b.synced();
    let two = a.sync().unwrap();
    let held = a.account.held().unwrap();
    let all: String = held
        .iter()
        .flat_map(|h| h.contents.iter())
        .map(|c| String::from_utf8_lossy(c).into_owned())
        .collect();
    println!("second: {two:?} held={all}");
    // In the history or put aside: nowhere is not an answer.
    let days: String = a.days().into_iter().map(|d| d.0 + " ").collect();
    let all = all + &days;
    assert!(
        all.contains("2026-05-11") && all.contains("2026-05-12"),
        "a set-aside day was written over"
    );
}

#[test]
fn a_server_put_back_and_written_to_since_is_noticed() {
    let (p, mut a, mut b, recovery) = two();
    a.synced();
    b.synced();
    a.store().set_mood(day(1), Mood::A, 1).unwrap();
    a.synced();
    db(&format!(
        "delete from vault_private.changes where owner='{0}'; update vault_private.accounts set head=0 where owner='{0}'",
        p.id
    ));
    b.store().set_mood(day(2), Mood::B, 2).unwrap();
    b.synced();
    let done = a.sync().unwrap();
    let mut c = Phone::recovered(&p, &recovery);
    c.synced();
    println!(
        "a {done:?} everything={} waiting={} a={:?} clean={:?}",
        done.everything(),
        a.account.waiting().unwrap(),
        a.days(),
        c.days()
    );
    assert_eq!(a.days(), c.days());
}

/// A phone that read the history notices and puts it right. A new phone that never saw it cannot, and
/// DESIGN.md says so.
#[test]
fn a_change_taken_out_of_the_middle_is_put_back_by_a_phone_that_read_it() {
    let (p, mut a, mut b, _r) = two();
    for n in 1..=3 {
        a.store().set_mood(day(n), Mood::A, i64::from(n)).unwrap();
        a.synced();
    }
    db(&format!(
        "delete from vault_private.changes where owner='{0}' and seq=2; update vault_private.changes set seq=2 where owner='{0}' and seq=3; update vault_private.accounts set head=2 where owner='{0}'",
        p.id
    ));
    b.synced();
    assert_eq!(b.days().len(), 2);
    a.synced();
    b.synced();
    assert_eq!(b.days().len(), 3);
}

#[test]
fn a_store_back_from_its_older_copy_catches_up() {
    let (_p, mut a, mut b, _r) = two();
    a.store().set_mood(day(1), Mood::D, 1).unwrap();
    a.synced();
    let file = dir(&a).join("history-1/kairo.db");
    let kept = TempDir::new().unwrap();
    let elsewhere = TempDir::new().unwrap();
    a.account = open(elsewhere.path(), &a.person);
    copy(file.parent().unwrap(), kept.path());
    a.close_and_open();
    a.store().set_mood(day(1), Mood::A, 10).unwrap();
    a.synced();
    b.synced();
    a.account = open(elsewhere.path(), &a.person);
    fs::remove_dir_all(file.parent().unwrap()).unwrap();
    copy(kept.path(), file.parent().unwrap());
    a.close_and_open();
    let done = a.sync().unwrap();
    b.synced();
    a.synced();
    println!(
        "a {done:?} waiting={} a={:?} b={:?}",
        a.account.waiting().unwrap(),
        a.days(),
        b.days()
    );
    assert_eq!(a.days(), b.days());
}

#[test]
fn a_late_clear_does_not_silently_take_days_saved_after_it() {
    let mut lost = vec![];
    for clears in [1, 2] {
        let (_p, mut a, mut b, _r) = two();
        a.store().set_mood(day(1), Mood::D, 1).unwrap();
        a.synced();
        b.synced();
        for _ in 0..clears {
            a.store().clear_all().unwrap();
        }
        if clears == 2 {
            // the first is told, then the signal goes
            struct Once<'a>(&'a mut Http, bool);
            impl Cloud for Once<'_> {
                fn call(&mut self, f: &str, v: Value) -> Result<Value, CloudError> {
                    if self.1 {
                        return Err(CloudError::NoAnswer);
                    }
                    self.1 = true;
                    self.0.call(f, v)
                }
            }
            assert!(
                a.account
                    .sync(&mut Once(&mut a.cloud, false), &mut a.ring)
                    .is_err()
            );
        }
        b.synced();
        b.store().set_mood(day(9), Mood::A, 1_000_000).unwrap();
        b.synced();
        a.synced();
        let done = b.sync().unwrap();
        println!(
            "{clears} clear(s) offline: b {done:?} days={:?} held={}",
            b.days(),
            b.account.held().unwrap().len()
        );
        let kept: String = a
            .account
            .held()
            .unwrap()
            .iter()
            .flat_map(|h| h.contents.iter())
            .map(|c| String::from_utf8_lossy(c).into_owned())
            .collect();
        if b.days().is_empty() && !kept.contains("2026-05-09") {
            lost.push(clears)
        }
        assert!(
            !kept.contains("2026-05-01"),
            "what was cleared on purpose is not offered back"
        );
    }
    assert!(
        lost.is_empty(),
        "b's day, saved after the clear and shown as synced, went without a word: {lost:?}"
    );
}

#[test]
fn a_clear_nobody_with_the_key_made_empties_no_phone() {
    let (p, mut a, mut b, _r) = two();
    a.store().set_mood(day(1), Mood::A, 1).unwrap();
    a.synced();
    b.synced();
    let id = &p.id;
    for plant in [
        "update vault_private.accounts set generation = 2 where owner = '$'",
        "insert into vault_private.steps (owner, step_id, generation, kind, key_id, proof, parent) select '$', repeat('a', 64), 2, 'clear', key_id, repeat('b', 64), '' from vault_private.keys where owner = '$'",
    ] {
        db(&plant.replace('$', id));
        for phone in [&mut a, &mut b] {
            assert!(matches!(phone.sync(), Err(SyncError::StepNotProven)));
            assert_eq!(phone.days().len(), 1);
        }
    }
}

#[test]
fn one_odd_note_does_not_stop_the_rest() {
    let (p, mut a, _b, _r) = two();
    let zalgo: String = (0..200).map(|_| format!("e{}", "\u{301}".repeat(200))).collect();
    a.store().set_mood(day(1), Mood::A, 1).unwrap();
    let e = a.store().set_note(day(1), &zalgo, 2).unwrap();
    a.store().set_mood(day(2), Mood::A, 3).unwrap();
    let r = a.sync();
    println!(
        "note bytes kept {}; sync {r:?}; server has {}",
        e.note.len(),
        p.changes()
    );
    assert!(p.changes() >= 1);
}

#[test]
fn a_clear_takes_the_held_days_too() {
    let (_p, mut a, mut b, _r) = two();
    a.synced();
    b.synced();
    b.store().set_mood(day(3), Mood::F, 5).unwrap();
    b.store().set_note(day(3), "secret", 6).unwrap();
    a.store().clear_all().unwrap();
    a.synced();
    b.sync().unwrap();
    b.store().clear_all().unwrap();
    b.synced();
    let held = b.account.held().unwrap();
    println!(
        "after b's own clear: held {} {:?}",
        held.len(),
        held.iter()
            .map(|h| String::from_utf8_lossy(&h.contents[0]).into_owned())
            .collect::<Vec<_>>()
    );
    assert!(held.is_empty());
}

#[test]
fn a_store_never_goes_to_another_accounts_server_side() {
    let (_p, mut a, _b, _r) = two();
    let (q, mut other, _c, _s) = two();
    other.synced();
    a.store().set_mood(day(1), Mood::A, 1).unwrap();
    let done = a.account.sync(&mut other.cloud, &mut a.ring);
    assert!(matches!(done, Err(SyncError::WrongPerson)));
    println!(
        "a through q's session: {done:?} waiting={} ; q's server has {}; q: {:?}",
        a.account.waiting().unwrap(),
        q.changes(),
        other.sync()
    );
    assert_eq!(q.changes(), 0);
}

#[test]
fn a_new_store_file_does_not_hide_a_clear() {
    let (_p, mut a, _b, _r) = two();
    a.store().clear_all().unwrap();
    a.store().set_mood(day(1), Mood::A, 1).unwrap();
    a.synced();
    let at = dir(&a).join("history-1");
    let elsewhere = TempDir::new().unwrap();
    a.account = open(elsewhere.path(), &a.person);
    fs::remove_dir_all(&at).unwrap();
    a.close_and_open();
    a.synced();
    assert_eq!(a.days().len(), 1);
    a.store().clear_all().unwrap();
    println!("cleared, waiting={}", a.account.waiting().unwrap());
    a.synced();
    println!("then {:?}", a.days());
    assert!(a.days().is_empty());
}

#[test]
fn hostile_arguments() {
    let (p, mut a, _b, _r) = two();
    let (q, mut z, _c, _s) = two();
    z.store().set_mood(day(1), Mood::A, 1).unwrap();
    z.synced();
    let good = json!({"id":"b".repeat(64),"sealed":true,"body":"1:00"});
    let mut tries = vec![];
    for g in [
        json!(null),
        json!(-1),
        json!(0),
        json!("x"),
        json!(9e30),
        json!([1]),
        json!(i64::MAX),
    ] {
        tries.push(("vault_push", json!({"generation":g,"changes":[good]})));
        tries.push((
            "vault_pull",
            json!({"generation":g,"step": "", "after":0,"most":1}),
        ));
        tries.push((
            "vault_reset",
            json!({"generation":g,"reset_id":"c".repeat(64),"seen":0,"proof":"c".repeat(64),"terms":"x"}),
        ));
    }
    for c in [
        json!(null),
        json!("x"),
        json!({}),
        json!([null]),
        json!([1]),
        json!([[]]),
        json!([{}]),
        json!([{"id":"b","sealed":true,"body":"1"}]),
        json!([{"id":"b".repeat(64),"sealed":null,"body":"1"}]),
        json!([{"id":"b".repeat(64),"sealed":"no","body":"1"}]),
        json!([{"id":"b".repeat(64),"sealed":true,"body":""}]),
        json!([{"id":"b".repeat(64),"sealed":true,"body":"x".repeat(131073)}]),
        json!([{"id":"c".repeat(64),"sealed":true,"body":"1","owner":q.id,"seq":-5}]),
        Value::Array(vec![good.clone(); 501]),
    ] {
        tries.push(("vault_push", json!({"generation":1,"changes":c})));
    }
    for (af, m) in [
        (json!(null), json!(1)),
        (json!(-9), json!(-1)),
        (json!(0), json!(null)),
        (json!(0), json!(2147483647)),
        (json!(i64::MIN), json!(0)),
    ] {
        tries.push((
            "vault_pull",
            json!({"generation":1,"step": "", "after":af,"most":m}),
        ));
    }
    for f in ["vault_revoke", "vault_approve", "vault_join"] {
        for d in [json!(null), json!("x"), json!(z.ring.device.id)] {
            let mut v = json!({"device_id": d});
            if f != "vault_revoke" {
                v["public_key"] = json!(z.ring.device.public_key());
            }
            if f == "vault_approve" {
                v["sealed_key"] = json!("00");
                v["key_id"] = json!(z.key().id());
            }
            if f == "vault_join" {
                v["word"] = json!("x");
            }
            if f == "vault_join" && v["device_id"] == json!(z.ring.device.id) {
                continue;
            }
            tries.push((f, v));
        }
    }
    tries.push((
        "vault_set_keys",
        json!({"key_id":null,"recovery":null,"card":null,"proof_hash":null,"paper_hash":null,"terms":null}),
    ));
    tries.push((
        "vault_set_keys",
        json!({"key_id":"f".repeat(32),"recovery":"x","card":"x","proof_hash":"x","paper_hash":"x","terms":"x"}),
    ));
    tries.push((
        "vault_reset",
        json!({"generation":1,"reset_id":null,"seen":0,"proof":null,"terms":"x"}),
    ));
    println!("{} calls", tries.len());
    for (f, v) in tries {
        let out = a.cloud.call(f, v.clone());
        let s: String = format!("{out:?}").chars().take(150).collect();
        let v: String = v.to_string().chars().take(90).collect();
        println!("{f} {v} -> {s}");
        assert!(!s.contains(&z.key().id()));
    }
    println!(
        "a's account: {} changes, head/gen {}",
        p.changes(),
        db(&format!(
            "select head,generation,bytes from vault_private.accounts where owner='{}'",
            p.id
        ))
    );
    assert_eq!(q.changes(), 1);
    z.synced();
    assert_eq!(z.days().len(), 1);
}

/// Someone with the password who also learned a phone's number and public key does not get its place: that
/// takes a word only the phone can make.
#[test]
fn a_thief_in_a_phones_place_gets_nothing() {
    let (p, mut a, _b, _r) = two();
    let mut s = p.sign_in();
    let place = json!({"device_id": a.ring.device.id, "public_key": a.ring.device.public_key(), "word": "x"});
    for (f, v) in [
        ("vault_join", place),
        ("vault_devices", json!({})),
        ("vault_pull", json!({"generation":1,"step":"","after":0,"most":1})),
        (
            "vault_prove",
            json!({"proof":"0".repeat(64),"member":"0".repeat(64),"paper":"x"}),
        ),
    ] {
        assert_eq!(s.cloud.call(f, v).unwrap_err(), CloudError::NotAllowed, "{f}");
    }
    // Under a number of their own they are on the account, and read, write and clear nothing.
    let mut own = Phone::locked(&p);
    for (f, v) in [
        ("vault_pull", json!({"generation":1,"step":"","after":0,"most":1})),
        ("vault_push", json!({"generation":1,"changes":[]})),
        ("vault_keep_account", json!({})),
        (
            "vault_draft",
            json!({"generation":1,"draft_id":a.ring.device.id,"first":1,"changes":[]}),
        ),
    ] {
        assert_eq!(own.cloud.call(f, v).unwrap_err(), CloudError::NotAllowed, "{f}");
    }
    let guess = json!({"proof":"0".repeat(64),"member":"0".repeat(64),"paper":"x"});
    assert_eq!(own.cloud.call("vault_prove", guess).unwrap()["proven"], false);
    a.synced();
    a.joins().unwrap();
    a.synced();
}

#[test]
fn delete_during_push_leaves_nothing() {
    for _ in 0..10 {
        let (p, mut a, mut b, _r) = two();
        for n in 1..=28 {
            b.store().set_mood(day(n), Mood::A, 5).unwrap();
        }
        let (x, y) = std::thread::scope(|s| {
            let t = s.spawn(|| b.sync());
            let d = a.cloud.call("vault_delete_account", json!({}));
            (d, t.join().unwrap())
        });
        let left = db(&format!(
            "select (select count(*) from vault_private.accounts where owner='{0}')+(select count(*) from vault_private.changes where owner='{0}')+(select count(*) from vault_private.devices where owner='{0}')",
            p.id
        ));
        println!("{x:?} {y:?} left={left} b days {}", b.days().len());
        assert_eq!((left.as_str(), b.days().len()), ("0", 28));
    }
}

#[test]
fn notes_still_travel_after_following_a_clear() {
    let (_p, mut a, mut b, recovery) = two();
    a.store().set_mood(day(1), Mood::A, 1).unwrap();
    a.synced();
    b.synced();
    a.store().clear_all().unwrap();
    a.synced();
    b.synced();
    b.store().set_mood(day(2), Mood::B, 10).unwrap();
    b.store().set_note(day(2), "written after the clear", 11).unwrap();
    let done = b.sync().unwrap();
    let waiting = b.account.waiting().unwrap();
    let mut c = Phone::recovered(&_p, &recovery);
    c.synced();
    println!(
        "b everything={} waiting={waiting} b={:?} clean={:?}",
        done.everything(),
        b.days(),
        c.days()
    );
    assert_eq!(b.days(), c.days());
}

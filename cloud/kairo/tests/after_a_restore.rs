//! What a backup put back must not undo or lose, beside what the reviews found.
#![allow(clippy::unwrap_used, clippy::expect_used, clippy::panic, dead_code)]

mod people;

use kairo_cloud::NOTES;
use kairo_core::Mood;
use people::*;
use serde_json::{Value, json};
use vault::{Cloud, CloudError, Http, SyncError, approve};

fn two() -> (Person, Phone, Phone, String) {
    let (person, session) = Person::new();
    let (a, paper) = Phone::first(&person, session);
    let b = Phone::recovered(&person, &paper);
    (person, a, b, paper)
}
fn one(sql: &str, p: &Person) -> String {
    db(&sql.replace('$', &p.id))
}
const TABLES: [&str; 9] = [
    "accounts",
    "devices",
    "keys",
    "changes",
    "steps",
    "step_keys",
    "olds",
    "old_changes",
    "ledger",
];
fn back_up(p: &Person) -> Vec<(&'static str, String)> {
    TABLES
        .map(|t| {
            let sql = format!("select coalesce(json_agg(t),'[]') from vault_private.{t} t where owner='$'");
            (t, one(&sql, p))
        })
        .to_vec()
}
fn restore(p: &Person, backup: &[(&'static str, String)]) -> Value {
    let kept = one(
        "select coalesce(jsonb_agg(l order by n),'[]') from vault_private.ledger l where owner='$'",
        p,
    );
    let mut sql = format!(
        "begin; delete from vault_private.accounts where owner='{0}'; delete from vault_private.ledger where owner='{0}';",
        p.id
    );
    for (t, rows) in backup {
        sql += &format!(
            "insert into vault_private.{t} overriding system value select r.* from json_populate_recordset(null::vault_private.{t}, $r${rows}$r$) r;"
        );
    }
    serde_json::from_str(&db(
        &(sql + &format!("select vault_private.replay($k${kept}$k$); commit;"))
    ))
    .unwrap()
}
const BESIDE: &str = "select count(*) from vault_private.olds where owner='$'";

/// Every phone is lost, and the key was changed since the backup. The paper key opens the old one too.
#[test]
fn the_recovery_key_brings_back_a_backup_from_before_a_new_key() {
    let (person, mut a, lost, paper) = two();
    a.store().set_mood(day(1), Mood::A, 1).unwrap();
    a.store().set_note(day(1), "words", 2).unwrap();
    a.synced();
    let backup = back_up(&person);
    a.cloud
        .call("vault_revoke", json!({ "device_id": lost.ring.device.id }))
        .unwrap();
    a.synced();
    drop(a);
    assert_eq!(restore(&person, &backup)["failed"], json!([]));
    let mut new = Phone::recovered(&person, &paper);
    new.synced();
    assert_eq!(new.days(), [row(1, "A", "words")]);
    assert_eq!(one(BESIDE, &person), "0");
}

/// A phone that was only approved has no older key. It says so, and the paper key still does it later.
#[test]
fn a_phone_that_cannot_open_the_backup_says_so_and_leaves_it() {
    let (person, mut a, lost, paper) = two();
    a.store().set_mood(day(1), Mood::A, 1).unwrap();
    a.synced();
    let backup = back_up(&person);
    a.cloud
        .call("vault_revoke", json!({ "device_id": lost.ring.device.id }))
        .unwrap();
    a.synced();
    restore(&person, &backup);
    let mut new = Phone::locked(&person);
    let key = a.key();
    let code = approve(
        &mut a.cloud,
        &key,
        &new.ring.device.id,
        &new.ring.device.public_key(),
    )
    .unwrap()
    .unwrap();
    let vault::Joined::Offered(offer) = new.joins().unwrap() else {
        panic!("not offered")
    };
    offer.accept(&mut new.cloud, &mut new.ring, &code).unwrap();
    drop(a);
    let said = new.sync().unwrap();
    assert!(said.older && !said.everything());
    assert_eq!((new.days().len(), one(BESIDE, &person).as_str()), (0, "1"));
    let mut other = Phone::recovered(&person, &paper);
    other.synced();
    new.synced();
    assert_eq!(
        (new.days(), one(BESIDE, &person).as_str()),
        (vec![row(1, "A", "")], "0")
    );
}

/// Cleared since the backup: not one change of it is there, for anyone.
#[test]
fn nothing_of_a_backup_from_before_a_clear_is_kept() {
    let (person, mut a, mut b, paper) = two();
    a.store().set_mood(day(1), Mood::A, 1).unwrap();
    a.synced();
    a.account.agree_to("").unwrap();
    let backup = back_up(&person);
    b.synced();
    b.store().clear_all().unwrap();
    b.synced();
    a.synced();
    b.store().set_mood(day(2), Mood::B, 9).unwrap();
    b.synced();
    assert_eq!(restore(&person, &backup)["cleared"], 1);
    assert_eq!((person.changes(), one(BESIDE, &person).as_str()), (0, "0"));
    let mut new = Phone::recovered(&person, &paper);
    new.synced();
    assert!(new.days().is_empty());
    for p in [&mut b, &mut a, &mut new] {
        p.synced();
        assert_eq!(p.days(), [row(2, "B", "")]);
    }
}

/// The backup is of a history the account had left, and the ledger knows the way from where they part.
#[test]
fn a_backup_of_a_history_that_was_left_is_kept_beside_the_right_one() {
    let (person, mut a, mut b, paper) = two();
    a.store().set_mood(day(1), Mood::A, 1).unwrap();
    a.synced();
    b.synced();
    let first = back_up(&person);
    a.account.agree_to("").unwrap();
    a.synced();
    let way = one(
        "select coalesce(jsonb_agg(l order by n),'[]') from vault_private.ledger l where owner='$'",
        &person,
    );
    // Put back without the last of the ledger, so B makes another step of the same number.
    one(
        "delete from vault_private.ledger where owner='$' and what='step'",
        &person,
    );
    restore(&person, &first);
    b.store().set_mood(day(2), Mood::B, 5).unwrap();
    b.account.agree_to("").unwrap();
    b.synced();
    let left = back_up(&person);
    a.synced();
    drop((a, b));
    // And now the whole ledger says it went A's way.
    one("delete from vault_private.ledger where owner='$'", &person);
    let sql = format!(
        "insert into vault_private.ledger (at, owner, what, detail) select (x->>'at')::timestamptz, '$', x->>'what', x->'detail' from jsonb_array_elements($w${way}$w$) x"
    );
    db(&sql.replace("'$'", &format!("'{}'", person.id)));
    assert_eq!(restore(&person, &left)["failed"], json!([]));
    assert_eq!(
        one(
            "select count(*) from vault_private.steps where owner='$'",
            &person
        ),
        "1"
    );
    let mut new = Phone::recovered(&person, &paper);
    new.synced();
    assert_eq!(new.days(), [row(1, "A", ""), row(2, "B", "")]);
}

/// Backed up after the sign-up and before the first key: the key everyone has is still the account's.
#[test]
fn a_backup_from_before_the_first_key_keeps_the_key() {
    let (person, session) = Person::new();
    let mut early = Phone::with(&person, session.cloud, ring());
    early.joins().unwrap();
    let backup = back_up(&person);
    drop(early);
    let (mut a, paper) = Phone::first(&person, person.sign_in());
    a.store().set_mood(day(1), Mood::A, 1).unwrap();
    a.synced();
    restore(&person, &backup);
    a.joins().unwrap();
    a.synced();
    let mut new = Phone::recovered(&person, &paper);
    new.synced();
    assert_eq!(new.days(), [row(1, "A", "")]);
}

/// Cut off at any request while the backup is taken in, the next sync ends the same.
#[test]
fn a_backup_taken_in_halfway_is_taken_in_whole() {
    struct Cut<'a>(&'a mut Http, usize, bool);
    impl Cloud for Cut<'_> {
        fn call(&mut self, f: &str, a: Value) -> Result<Value, CloudError> {
            if self.1 == 0 {
                if self.2 {
                    let _ = self.0.call(f, a);
                }
                return Err(CloudError::NoAnswer);
            }
            self.1 -= 1;
            self.0.call(f, a)
        }
    }
    let (person, mut a, _b, paper) = two();
    for d in 1..=5 {
        a.store().set_mood(day(d), Mood::A, d as i64).unwrap();
        a.store().set_note(day(d), "words", 9).unwrap();
    }
    a.synced();
    let backup = back_up(&person);
    a.account.agree_to("").unwrap();
    a.synced();
    drop(a);
    let mut ended = false;
    for at in 0..20 {
        for landed in [false, true] {
            restore(&person, &backup);
            let mut new = Phone::recovered(&person, &paper);
            let r = new
                .account
                .sync(&mut Cut(&mut new.cloud, at, landed), &mut new.ring);
            ended |= r.is_ok();
            new.synced();
            assert_eq!((new.days().len(), one(BESIDE, &person).as_str()), (5, "0"));
            assert!(new.days().iter().all(|d| d.2.is_empty()));
        }
    }
    assert!(ended, "never cut after the last request");
}

/// Two phones that had not heard of each other. The one that wants less here holds, whoever syncs first.
#[test]
fn a_no_is_not_undone_by_a_yes_that_had_not_heard_of_it() {
    for no_first in [true, false] {
        let (_p, mut a, mut b, _r) = two();
        a.synced();
        b.synced();
        for yes in ["", NOTES, "", NOTES] {
            a.account.agree_to(yes).unwrap();
        }
        b.account.agree_to("").unwrap();
        if no_first {
            b.synced();
        }
        a.synced();
        b.synced();
        a.synced();
        assert_eq!(
            (a.account.terms().unwrap(), b.account.terms().unwrap()),
            (String::new(), String::new())
        );
        // Said again by someone who knows, it holds.
        a.account.agree_to(NOTES).unwrap();
        a.synced();
        b.synced();
        assert_eq!(b.account.terms().unwrap(), NOTES);
    }
}

/// A server that always asks for a new key does not keep a phone making them.
#[test]
fn a_phone_does_not_make_keys_for_ever() {
    struct Asks<'a>(&'a mut Http, usize);
    impl Cloud for Asks<'_> {
        fn call(&mut self, f: &str, a: Value) -> Result<Value, CloudError> {
            self.1 += usize::from(f == "vault_rewrite");
            let mut said = self.0.call(f, a)?;
            if f == "vault_pull" {
                said["rotate"] = json!(true);
            }
            Ok(said)
        }
    }
    let (_p, mut a, _b, _r) = two();
    let mut asks = Asks(&mut a.cloud, 0);
    let end = a.account.sync(&mut asks, &mut a.ring);
    assert!(matches!(end, Err(SyncError::Nonsense)));
    assert!(asks.1 <= 20, "{}", asks.1);
    a.synced();
}

/// Two histories under one number: what is sent for the one does not land in the other.
#[test]
fn a_change_does_not_land_in_another_history_of_the_same_number() {
    let (person, mut a, _b, _r) = two();
    a.synced();
    let change = json!({ "generation": 1, "step": "f".repeat(64), "changes": [{ "id": "0".repeat(64), "sealed": true, "body": "1:00" }] });
    assert_eq!(a.cloud.call("vault_push", change).unwrap()["stale"], true);
    assert_eq!(person.changes(), 0);
}

/// What no backup can need any more goes from the ledger, and only that.
#[test]
fn the_ledger_lets_go_of_what_is_older_than_every_backup() {
    let (person, mut a, _b, _r) = two();
    a.account.agree_to("").unwrap();
    a.synced();
    let rows = "select count(*) from vault_private.ledger where owner='$'";
    assert_eq!(one(rows, &person), "2");
    one(
        "update vault_private.ledger set at = at - interval '40 days' where owner='$' and what='keys'",
        &person,
    );
    db("select vault_private.forget_ledger(interval '30 days')");
    assert_eq!(one(rows, &person), "1");
}

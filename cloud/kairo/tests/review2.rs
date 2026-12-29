//! The second independent review, of 86468cc: 27 of these 33 broke it. Each says what DESIGN.md promises.
//! Made-up people only.
#![allow(clippy::unwrap_used, clippy::expect_used, clippy::panic, dead_code)]
mod people;
use kairo_cloud::NOTES;
use kairo_core::Mood;
use people::*;
use serde_json::{Value, json};
use vault::{Cloud, CloudError, Http, Joined, approve, join};

fn two() -> (Person, Phone, Phone, String) {
    let (person, session) = Person::new();
    let (a, recovery) = Phone::first(&person, session);
    let b = Phone::recovered(&person, &recovery);
    (person, a, b, recovery)
}
/// A clock that only goes on.
fn now() -> i64 {
    static AT: std::sync::atomic::AtomicI64 = std::sync::atomic::AtomicI64::new(1_000);
    AT.fetch_add(1, std::sync::atomic::Ordering::SeqCst)
}
fn one(sql: &str, p: &Person) -> String {
    db(&sql.replace('$', &p.id))
}
/// Acts just before (`after` false) or after a named call, once, and may lose the answer.
struct At<'a> {
    cloud: &'a mut Http,
    name: &'static str,
    before: Option<Box<dyn FnOnce() + 'a>>,
    lose_answer: bool,
}
impl Cloud for At<'_> {
    fn call(&mut self, f: &str, a: Value) -> Result<Value, CloudError> {
        if f == self.name {
            if let Some(act) = self.before.take() {
                act();
            }
            if self.lose_answer {
                self.lose_answer = false;
                self.cloud.call(f, a)?;
                return Err(CloudError::NoAnswer);
            }
        }
        self.cloud.call(f, a)
    }
}
struct Backup(Vec<(String, String)>, String);
fn back_up(p: &Person) -> Backup {
    let mut t = vec![];
    for table in ["accounts", "devices", "keys", "changes", "steps", "step_keys"] {
        t.push((
            table.to_owned(),
            one(
                &format!("select coalesce(json_agg(t),'[]') from vault_private.{table} t where owner='$'"),
                p,
            ),
        ));
    }
    Backup(t, p.id.clone())
}
fn ledger(p: &Person) -> String {
    one(
        "select coalesce(jsonb_agg(l order by n),'[]') from vault_private.ledger l where owner='$'",
        p,
    )
}
fn restore(b: &Backup, kept: &str) -> String {
    let id = &b.1;
    let mut sql = format!(
        "begin; delete from vault_private.accounts where owner='{id}'; delete from vault_private.ledger where owner='{id}';"
    );
    for (t, rows) in &b.0 {
        sql += &format!(
            "insert into vault_private.{t} select r.* from json_populate_recordset(null::vault_private.{t}, $r${rows}$r$) r;"
        );
    }
    db(&(sql + &format!("select vault_private.replay($k${kept}$k$); commit;")))
}
fn revoke(by: &mut Phone, who: &Phone) {
    assert_eq!(
        by.cloud
            .call("vault_revoke", json!({ "device_id": who.ring.device.id }))
            .unwrap()["revoked"],
        true
    );
}

// ---- 1 keys
/// The revoked phone signs in again with the password under a new number before a trusted phone syncs.
#[test]
fn a_revoked_phone_with_the_password_does_not_get_the_new_key() {
    let (person, mut a, mut lost, _r) = two();
    a.store().set_mood(day(1), Mood::A, 1).unwrap();
    a.synced();
    lost.synced();
    revoke(&mut a, &lost);
    let mut again = Phone::with(
        &person,
        person.sign_in().cloud,
        vault::Ring::new(
            vault::Device::make().unwrap(),
            vec![lost.key()],
            Box::new(|_| Ok(())),
        ),
    );
    println!("join: {:?}", again.joins().map(|j| matches!(j, Joined::Unlocked)));
    a.store().set_mood(day(2), Mood::B, 2).unwrap();
    a.store().set_note(day(2), "written after the revoke", 3).unwrap();
    a.synced();
    assert_ne!(a.key().id(), lost.key().id(), "a new key was made");
    let r = again.sync();
    println!(
        "revoked phone's sync: {r:?}; days {:?}; has the new key: {}",
        again.days(),
        again.key().id() == a.key().id()
    );
    let del = again.cloud.call("vault_delete_account", json!({}));
    println!("revoked phone deletes the account: {del:?}");
    assert!(r.is_err());
}
/// The same, on the other phone's number: it knows the numbers from when it was trusted.
#[test]
fn a_trusted_phone_keeps_its_place_when_it_signs_in_during_a_change_of_key() {
    let (person, mut a, mut b, recovery) = two();
    a.synced();
    b.synced();
    let lost = Phone::recovered(&person, &recovery);
    revoke(&mut a, &lost);
    // B signs in again; its second request (prove) is lost.
    b.cloud = person.sign_in().cloud;
    let mut c = At {
        cloud: &mut b.cloud,
        name: "vault_prove",
        before: Some(Box::new(|| a.synced())),
        lose_answer: false,
    };
    println!("first: {:?}", join(&mut c, &b.person, &mut b.ring).map(|_| ()));
    drop(c);
    let second = b.joins().map(|_| ());
    println!("again: {second:?}");
    println!(
        "approved by A: {:?}",
        approve(
            &mut a.cloud,
            &a.ring.key().unwrap().clone(),
            &b.ring.device.id,
            &b.ring.device.public_key()
        )
        .map(|c| c.is_some())
    );
    let third = b.joins();
    println!("after approval: {third:?}");
    assert!(
        third.is_ok(),
        "neither approval nor the recovery key can be reached from here"
    );
}
/// A phone that has not synced since the new key approves a new one.
#[test]
fn an_approval_with_the_older_key_does_not_shut_out_the_recovery_key() {
    let (person, mut a, mut b, recovery) = two();
    a.synced();
    b.synced();
    let lost = Phone::recovered(&person, &recovery);
    revoke(&mut a, &lost);
    a.synced();
    let mut new = Phone::locked(&person);
    let key = b.key();
    let code = approve(
        &mut b.cloud,
        &key,
        &new.ring.device.id,
        &new.ring.device.public_key(),
    );
    assert_eq!(code.unwrap(), None, "a key that is out is not passed on");
    let j = new.joins();
    println!("join: {j:?}");
    assert!(j.is_ok());
}
/// A device put on the account anew under the same sign-in: which of its two numbers is it?
#[test]
fn a_phone_set_up_anew_in_the_same_sign_in_follows_a_new_key() {
    let (person, mut a, b, recovery) = two();
    a.synced();
    let mut anew = Phone::with(
        &person,
        Http::new(&env("LAB_URL"), &env("LAB_API_KEY"), b.cloud.token.clone()),
        ring(),
    );
    anew.recovers(&recovery).unwrap();
    anew.synced();
    let lost = Phone::recovered(&person, &recovery);
    revoke(&mut a, &lost);
    a.synced();
    let r = anew.sync();
    println!("{r:?}");
    assert!(r.is_ok());
}
/// After a restore, a phone that missed the change of key arrives first.
#[test]
fn a_restore_after_a_new_key_leaves_the_up_to_date_phone_able_to_sync() {
    let (person, mut a, mut away, recovery) = two();
    let lost = Phone::recovered(&person, &recovery);
    a.store().set_mood(day(1), Mood::A, 1).unwrap();
    a.synced();
    away.synced();
    let backup = back_up(&person);
    revoke(&mut a, &lost);
    a.store().set_mood(day(2), Mood::B, 2).unwrap();
    a.synced();
    let kept = ledger(&person);
    println!("replay {}", restore(&backup, &kept));
    away.synced();
    let r = a.sync();
    println!("A: {r:?}, again {:?}", a.sync().map(|_| ()));
    println!(
        "start_over: {:?}, sync {:?}, join {:?}",
        a.account.start_over(),
        a.sync().map(|_| ()),
        a.joins().map(|_| ())
    );
    away.synced();
    println!("the other phone says synced with {:?}", away.days());
    assert!(r.is_ok());
}

// ---- 2 rewrite
/// A restored server, then a clear on one phone; the other is a generation ahead or level.
fn clear_after_restore(rewrites: usize) {
    let (person, mut a, mut c, _r) = two();
    a.store().set_mood(day(1), Mood::A, 1).unwrap();
    a.synced();
    c.synced();
    let backup = back_up(&person);
    for n in 0..rewrites {
        a.account.agree_to(["", NOTES][n % 2], now()).unwrap();
        a.synced();
    }
    let kept = ledger(&person);
    restore(&backup, &kept);
    c.synced();
    c.store().clear_all().unwrap();
    c.synced();
    println!("server after the clear: {} changes", person.changes());
    a.synced();
    c.synced();
    println!(
        "{rewrites} rewrites: A {:?} C {:?} server {}",
        a.days(),
        c.days(),
        person.changes()
    );
    assert_eq!((c.days(), person.changes()), (vec![], 0), "a clear was undone");
}
#[test]
fn a_clear_after_a_restore_stays_a_clear_level() {
    clear_after_restore(1)
}
#[test]
fn a_clear_after_a_restore_stays_a_clear_ahead() {
    clear_after_restore(2)
}
/// Days sent to the restored server and confirmed, by a phone that is then gone.
#[test]
fn a_day_confirmed_after_a_restore_is_not_dropped() {
    let (person, mut a, mut c, recovery) = two();
    a.synced();
    c.synced();
    let backup = back_up(&person);
    a.account.agree_to("", now()).unwrap();
    a.synced();
    let kept = ledger(&person);
    restore(&backup, &kept);
    c.store().set_mood(day(7), Mood::C, 7).unwrap();
    c.synced();
    println!(
        "C removes its copy, as nothing waits: {:?}",
        c.account.remove_this_copy(false)
    );
    a.synced();
    let mut new = Phone::recovered(&person, &recovery);
    new.synced();
    println!("A {:?} new {:?}", a.days(), new.days());
    assert_eq!(new.days(), [row(7, "C", "")]);
}
/// A draft that arrives after the person withdrew.
#[test]
fn no_note_is_left_in_a_draft_after_a_withdrawal() {
    let (person, mut a, mut b, _r) = two();
    b.synced();
    for n in 0..503i64 {
        a.store()
            .set_mood(day(1), [Mood::A, Mood::B][(n % 2) as usize], n + 1)
            .unwrap();
        if n == 0 {
            a.store().set_note(day(1), "private words", 1).unwrap();
        }
        if n < 502 {
            a.synced();
        }
    }
    b.synced();
    // A writes the long history out again; B withdraws just before A's page arrives.
    let mut c = At {
        cloud: &mut a.cloud,
        name: "vault_draft",
        before: Some(Box::new(|| {
            b.account.agree_to("", now()).unwrap();
            b.synced();
        })),
        lose_answer: false,
    };
    let r = a.account.sync(&mut c, &mut a.ring);
    drop(c);
    println!("{r:?}");
    a.synced();
    b.synced();
    let left = one(
        "select count(*)||' rows, '||coalesce(sum(length(body)),0)||' letters' from vault_private.drafts where owner='$'",
        &person,
    );
    println!(
        "terms {:?}; drafts left on the server: {left}",
        a.account.terms().unwrap()
    );

    assert_eq!(left, "0 rows, 0 letters");
}

// ---- 3 consent
/// A phone that once chose notes (and the server already had it so) does not undo a later withdrawal.
#[test]
fn an_older_yes_does_not_undo_a_later_no() {
    let (person, mut a, mut b, recovery) = two();
    a.store().set_mood(day(1), Mood::A, 1).unwrap();
    a.store().set_note(day(1), "private words", 2).unwrap();
    a.synced();
    a.account.agree_to(NOTES, now()).unwrap(); // already so
    a.synced();
    println!("A waits for {}", a.account.waiting().unwrap());
    b.synced();
    b.account.agree_to("", now()).unwrap();
    b.synced();
    let mut mid = Phone::recovered(&person, &recovery);
    mid.synced();
    println!("after the withdrawal a clean phone reads {:?}", mid.days());
    a.synced();
    b.synced();
    let mut new = Phone::recovered(&person, &recovery);
    new.synced();
    println!(
        "after A synced: terms {:?} on B, a clean phone reads {:?}",
        b.account.terms().unwrap(),
        new.days()
    );
    assert_eq!(new.days(), [row(1, "A", "")]);
}
/// The same with nothing but one lost answer.
#[test]
fn a_yes_whose_answer_was_lost_does_not_undo_a_later_no() {
    let (person, mut a, mut b, recovery) = two();
    a.store().set_mood(day(1), Mood::A, 1).unwrap();
    a.store().set_note(day(1), "private words", 2).unwrap();
    a.synced();
    b.synced();
    a.account.agree_to("", now()).unwrap();
    a.synced();
    a.account.agree_to(NOTES, now()).unwrap();
    let mut c = At {
        cloud: &mut a.cloud,
        name: "vault_rewrite",
        before: None,
        lose_answer: true,
    };
    assert!(a.account.sync(&mut c, &mut a.ring).is_err());
    drop(c);
    a.synced();
    b.synced();
    b.account.agree_to("", now()).unwrap();
    b.synced();
    a.synced();
    let mut new = Phone::recovered(&person, &recovery);
    new.synced();
    println!(
        "terms {:?}, a clean phone reads {:?}",
        new.account.terms().unwrap(),
        new.days()
    );
    assert_eq!(new.days(), [row(1, "A", "")]);
}
/// A clear whose answer was lost, then a withdrawal, then the retry.
#[test]
fn a_withdrawal_after_a_clear_whose_answer_was_lost_holds() {
    let (person, mut a, _b, recovery) = two();
    a.store().set_mood(day(1), Mood::A, 1).unwrap();
    a.synced();
    a.store().clear_all().unwrap();
    let mut c = At {
        cloud: &mut a.cloud,
        name: "vault_reset",
        before: None,
        lose_answer: true,
    };
    assert!(a.account.sync(&mut c, &mut a.ring).is_err());
    drop(c);
    a.account.agree_to("", now()).unwrap();
    a.store().set_mood(day(2), Mood::B, 5).unwrap();
    a.store().set_note(day(2), "words after the no", 6).unwrap();
    a.synced();
    println!(
        "A's own terms now: {:?}, waiting {}",
        a.account.terms().unwrap(),
        a.account.waiting().unwrap()
    );
    let mut new = Phone::recovered(&person, &recovery);
    new.synced();
    println!("a clean phone reads {:?}", new.days());
    assert_eq!(new.days(), [row(2, "B", "")]);
}

// ---- notes that never travelled
#[test]
fn starting_over_keeps_or_counts_notes_that_were_never_sent() {
    let (_p, mut a, _b, _r) = two();
    a.account.agree_to("", now()).unwrap();
    a.store().set_mood(day(1), Mood::A, 1).unwrap();
    a.store().set_note(day(1), "only on this phone", 2).unwrap();
    a.synced();
    let n = a.account.start_over().unwrap();
    a.synced();
    println!(
        "set aside {n}, held {}, days {:?}",
        a.account.held().unwrap().len(),
        a.days()
    );
    assert!(n > 0 || a.days() == [row(1, "A", "only on this phone")]);
}
#[test]
fn a_day_put_aside_keeps_its_note() {
    let (_p, mut a, mut b, _r) = two();
    a.account.agree_to("", now()).unwrap();
    a.synced();
    b.synced();
    b.store().set_mood(day(3), Mood::A, 1).unwrap();
    b.store().set_note(day(3), "only on this phone", 2).unwrap();
    a.store().clear_all().unwrap();
    a.synced();
    b.synced();
    let held = b.account.held().unwrap();
    println!(
        "held: {:?}",
        held.iter()
            .flat_map(|h| &h.contents)
            .map(|c| String::from_utf8_lossy(c).into_owned())
            .collect::<Vec<_>>()
    );
    b.account.put_back(&held[0]).unwrap();
    println!("put back: {:?}", b.days());
    assert_eq!(b.days(), [row(3, "A", "only on this phone")]);
}
#[test]
fn taking_the_copy_away_says_that_notes_go_with_it() {
    let (_p, mut a, _b, _r) = two();
    a.account.agree_to("", now()).unwrap();
    a.store().set_mood(day(1), Mood::A, 1).unwrap();
    a.store().set_note(day(1), "only on this phone", 2).unwrap();
    a.synced();
    let r = a.account.remove_this_copy(false);
    println!("{r:?}");
    assert!(r.is_err());
}

// ---- 4 deletion
#[test]
fn a_kept_account_is_not_deleted_by_a_restore() {
    let (person, mut a, _b, _r) = two();
    a.store().set_mood(day(1), Mood::A, 1).unwrap();
    a.synced();
    person
        .sign_in()
        .cloud
        .call("vault_delete_account", json!({}))
        .unwrap();
    // The backup is from the week it was waiting; the week is over when it is restored.
    one(
        "update vault_private.accounts set delete_after = now() - interval '1 hour' where owner='$'",
        &person,
    );
    let backup = back_up(&person);
    a.cloud.call("vault_keep_account", json!({})).unwrap();
    println!(
        "due before the restore: {}",
        db("select vault_private.delete_due()")
    );
    println!(
        "ledger {} replay {}",
        ledger(&person),
        restore(&backup, &ledger(&person))
    );
    println!(
        "due after the restore: {}",
        db("select vault_private.delete_due()")
    );
    assert_eq!(one("select count(*) from auth.users where id='$'", &person), "1");
    let kept = "select delete_after is null from vault_private.accounts where owner='$'";
    assert_eq!(one(kept, &person), "t");
}

// ---- 5 replay
/// The phone joined after the backup and was revoked since.
#[test]
fn a_phone_that_joined_after_the_backup_and_was_revoked_stays_out() {
    let (person, mut a, _b, recovery) = two();
    a.synced();
    let backup = back_up(&person);
    let mut lost = Phone::recovered(&person, &recovery);
    lost.synced();
    revoke(&mut a, &lost);
    assert!(lost.joins().is_err());
    println!("replay {}", restore(&backup, &ledger(&person)));
    let j = lost.joins();
    a.store().set_mood(day(9), Mood::F, 9).unwrap();
    a.synced();
    println!(
        "revoked phone: {:?}, sync {:?}, days {:?}; new key made: {}",
        j.map(|_| ()),
        lost.sync().map(|_| ()),
        lost.days(),
        a.key().id() != lost.key().id()
    );
    assert!(lost.days().is_empty());
}
/// A revoke that no phone has answered with a new key yet, behind a clear and an older new key.
#[test]
fn a_replay_still_asks_for_a_new_key() {
    let (person, mut a, mut l2, recovery) = two();
    let l1 = Phone::recovered(&person, &recovery);
    a.synced();
    l2.synced();
    let backup = back_up(&person);
    revoke(&mut a, &l1);
    a.synced();
    l2.synced();
    a.store().clear_all().unwrap();
    a.synced();
    revoke(&mut a, &l2);
    let q = "select rotate from vault_private.accounts where owner='$'";
    let was = one(q, &person);
    println!("replay {}", restore(&backup, &ledger(&person)));
    println!("rotate before {was}, after {}", one(q, &person));
    a.store().set_mood(day(9), Mood::F, 9).unwrap();
    a.synced();
    println!(
        "still sealed with the key the revoked phone has: {}",
        a.key().id() == l2.key().id()
    );
    assert_ne!(a.key().id(), l2.key().id());
}
/// One person's own row stops the replay for everybody.
#[test]
fn one_account_cannot_stop_a_replay() {
    let (person, mut a, _b, _r) = two();
    let (other, mut o, olost, _r2) = two();
    a.synced();
    o.synced();
    let (b1, b2) = (back_up(&person), back_up(&other));
    revoke(&mut o, &olost);
    // A client of one's own: a real rewrite with one more device in it, which is no device.
    struct More<'a>(&'a mut Http);
    impl Cloud for More<'_> {
        fn call(&mut self, f: &str, mut x: Value) -> Result<Value, CloudError> {
            if f == "vault_rewrite" {
                x["key"]["devices"]["00000000-0000-4000-8000-000000000000"] = json!({ "member": "m" });
            }
            self.0.call(f, x)
        }
    }
    let x = Phone::recovered(&person, &_r);
    revoke(&mut a, &x);
    a.account.sync(&mut More(&mut a.cloud), &mut a.ring).unwrap();
    a.store().clear_all().unwrap();
    a.synced();
    let both = format!(
        "{}{}",
        ledger(&person).trim_end_matches(']'),
        ledger(&other).replacen('[', ",", 1)
    );
    let _ = (&b1, &b2);
    for b in [&b1, &b2] {
        restore(b, "[]");
    }
    let out = std::process::Command::new("psql")
        .args([
            &env("LAB_DB_URL"),
            "-XAtq",
            "-c",
            &format!("select vault_private.replay($k${both}$k$)"),
        ])
        .output()
        .unwrap();
    println!(
        "{}{}",
        String::from_utf8_lossy(&out.stdout),
        String::from_utf8_lossy(&out.stderr)
    );
    assert!(out.status.success());
}
/// A part of the ledger that cannot be laid over: that account is named and shut, and the next is seen to.
#[test]
fn an_account_that_cannot_be_put_right_is_shut_and_the_others_are_not() {
    let (person, mut a, _b, _r) = two();
    let (other, mut o, olost, _r2) = two();
    a.synced();
    o.synced();
    let backup = back_up(&other);
    revoke(&mut o, &olost);
    let kept = ledger(&other);
    restore(&backup, "[]");
    let broken = json!({ "n": 1, "at": "2026-12-28T00:00:00Z", "owner": person.id, "what": "step",
        "detail": { "generation": 9, "kind": "clear", "step_id": "no name", "proof": "x" } });
    let both = kept.replacen('[', &format!("[{broken},"), 1);
    let said: Value =
        serde_json::from_str(&db(&format!("select vault_private.replay($k${both}$k$)"))).unwrap();
    assert_eq!(
        (&said["failed"], &said["revoked"]),
        (&json!([person.id]), &json!(1))
    );
    a.store().set_mood(day(1), Mood::A, 1).unwrap();
    assert!(a.sync().is_err());
    assert_eq!((a.days().len(), person.changes()), (1, 0));
    o.synced();
}

// ---- things tried after the first run
/// The same as above with the choice of moment made certain.
#[test]
fn a_page_that_arrives_after_a_withdrawal() {
    let (person, mut a, mut b, _r) = two();
    a.store().set_mood(day(1), Mood::A, 1).unwrap();
    a.store().set_note(day(1), "private words", 2).unwrap();
    a.synced();
    b.synced();
    let lost = Phone::recovered(&person, &_r);
    revoke(&mut a, &lost); // so that A writes the history out again, with its notes
    let mut c = At {
        cloud: &mut a.cloud,
        name: "vault_draft",
        before: Some(Box::new(|| {
            b.account.agree_to("", now()).unwrap();
            b.synced();
        })),
        lose_answer: false,
    };
    println!("A: {:?}", a.account.sync(&mut c, &mut a.ring));
    drop(c);
    a.synced();
    b.synced();
    let left = one(
        "select count(*)||' rows of '||coalesce(max(length(body)),0)||' letters' from vault_private.drafts where owner='$'",
        &person,
    );
    println!(
        "A terms {:?}, B terms {:?}, left on the server: {left}",
        a.account.terms().unwrap(),
        b.account.terms().unwrap()
    );
    assert!(left.starts_with("0 rows"));
}
/// The operator keeps the sealed words of a clear it did not answer, and uses them for the next one.
#[test]
fn the_server_alone_cannot_turn_notes_back_on() {
    struct Keeps<'a>(&'a mut Http, Option<Value>);
    impl Cloud for Keeps<'_> {
        fn call(&mut self, f: &str, a: Value) -> Result<Value, CloudError> {
            if f == "vault_reset" {
                self.1 = Some(a["terms"].clone());
                return Err(CloudError::NoAnswer);
            }
            self.0.call(f, a)
        }
    }
    let (person, mut a, mut b, recovery) = two();
    a.synced();
    b.synced();
    a.store().clear_all().unwrap();
    let mut c = Keeps(&mut a.cloud, None);
    assert!(a.account.sync(&mut c, &mut a.ring).is_err());
    let kept = c.1.unwrap();
    a.account.agree_to("", now()).unwrap();
    a.synced();
    a.store().set_mood(day(2), Mood::B, 5).unwrap();
    a.store().set_note(day(2), "words after the no", 6).unwrap();
    a.synced();
    println!("before: A {:?}", a.account.terms().unwrap());
    let done = one(
        &format!(
            "update vault_private.accounts set terms='{}' where owner='$' returning 1",
            kept.as_str().unwrap()
        ),
        &person,
    );
    a.synced();
    let mut new = Phone::recovered(&person, &recovery);
    new.synced();
    println!(
        "{done}; after: A {:?}, server now gives a clean phone {:?}",
        a.account.terms().unwrap(),
        new.days()
    );
    assert_eq!(a.account.terms().unwrap(), "");
}
/// Two phones make a new key at once, at each request of the first; one is away through it all.
#[test]
fn two_new_keys_at_once() {
    for name in [
        "vault_pull",
        "vault_card",
        "vault_devices",
        "vault_draft",
        "vault_rewrite",
    ] {
        for lose_answer in [false, true] {
            let (person, mut a, mut b, recovery) = two();
            let mut away = Phone::recovered(&person, &recovery);
            for p in [&mut a, &mut b, &mut away] {
                p.synced();
            }
            for round in 0..3u32 {
                a.store()
                    .set_mood(day(1 + round), Mood::A, 10 * i64::from(round) + 1)
                    .unwrap();
                b.store()
                    .set_mood(day(11 + round), Mood::B, 10 * i64::from(round) + 2)
                    .unwrap();
                let lost = Phone::recovered(&person, &recovery);
                revoke(&mut a, &lost);
                let mut c = At {
                    cloud: &mut a.cloud,
                    name,
                    before: Some(Box::new(|| b.synced())),
                    lose_answer,
                };
                let r = a.account.sync(&mut c, &mut a.ring);
                drop(c);
                if !lose_answer {
                    assert!(r.is_ok(), "{name} {r:?}");
                }
                if round == 1 {
                    a.close_and_open();
                }
                a.synced();
                assert_ne!(a.key().id(), lost.key().id());
            }
            b.synced();
            away.synced();
            let mut new = Phone::recovered(&person, &recovery);
            new.synced();
            assert_eq!(new.days().len(), 6);
            for p in [&a, &b, &away] {
                assert_eq!((p.days(), p.key().id()), (new.days(), new.key().id()), "{name}");
            }
        }
    }
}
/// The key is in the keychain and the place is not moved; and a keychain that refuses.
#[test]
fn killed_between_the_key_and_the_place() {
    let (person, mut a, mut b, recovery) = two();
    a.store().set_mood(day(1), Mood::A, 1).unwrap();
    a.synced();
    b.synced();
    let lost = Phone::recovered(&person, &recovery);
    revoke(&mut a, &lost);
    let before = tempfile::TempDir::new().unwrap();
    copy(a.home.path(), before.path());
    a.synced();
    a.home = before;
    a.account = open(a.home.path(), &a.person);
    a.store().set_mood(day(2), Mood::B, 2).unwrap();
    a.synced();
    b.synced();
    assert_eq!((a.days(), a.days().len()), (b.days(), 2));
    // A keychain that says no, once.
    let (id, secret, key) = (a.ring.device.id.clone(), a.ring.device.to_keychain(), a.key());
    let mut no = true;
    a.ring = vault::Ring::new(
        vault::Device::from_keychain(&id, &secret).unwrap(),
        vec![key],
        Box::new(move |_| {
            if std::mem::take(&mut no) {
                Err("no".into())
            } else {
                Ok(())
            }
        }),
    );
    let lost = Phone::recovered(&person, &recovery);
    revoke(&mut a, &lost);
    println!("{:?}", a.sync().unwrap_err());
    a.synced();
    b.synced();
    assert_eq!(a.key().id(), b.key().id());
}
/// Keeping, asking and the day coming, at once.
#[test]
fn keeping_and_the_day_at_once() {
    for _ in 0..12 {
        let (person, mut a, _b, _r) = two();
        a.synced();
        person
            .sign_in()
            .cloud
            .call("vault_delete_account", json!({}))
            .unwrap();
        one(
            "update vault_private.accounts set delete_after = now() where owner='$'",
            &person,
        );
        let t = std::thread::spawn(|| db("select vault_private.delete_due()"));
        let kept = a.cloud.call("vault_keep_account", json!({}));
        t.join().unwrap();
        db("select vault_private.delete_due()");
        let there = one("select count(*) from auth.users where id='$'", &person);
        assert_eq!(kept.is_ok(), there == "1", "{kept:?} {there}");
    }
}
/// The way out for a phone that lost its place: a new device number, a new sign-in, and starting over.
#[test]
fn the_way_out_with_a_new_number() {
    let (person, mut a, mut b, recovery) = two();
    a.store().set_mood(day(1), Mood::A, 1).unwrap();
    a.synced();
    b.synced();
    b.ring = ring();
    println!("same sign-in: {:?}", b.recovers(&recovery));
    println!(
        "devices, proven of all: {}",
        one(
            "select count(*) filter (where proven)||' of '||count(*) from vault_private.devices where owner='$'",
            &person
        )
    );
    b.ring = ring();
    b.cloud = person.sign_in().cloud;
    println!("new sign-in: {:?}", b.recovers(&recovery));
    b.synced();
}
/// No request is lost here. A clear made before the phone heard of the withdrawal carries the old terms.
#[test]
fn a_waiting_clear_does_not_undo_a_withdrawal() {
    let (person, mut a, mut b, recovery) = two();
    a.store().set_mood(day(1), Mood::A, 1).unwrap();
    a.synced();
    b.synced();
    b.store().clear_all().unwrap(); // with no signal
    a.account.agree_to("", now()).unwrap();
    a.synced();
    b.synced();
    let mut between = Phone::recovered(&person, &recovery);
    between.synced();
    assert_eq!(
        between.account.terms().unwrap(),
        "",
        "from the clear on, not from A's next sync"
    );
    a.synced();
    a.store().set_mood(day(2), Mood::B, 5).unwrap();
    a.store().set_note(day(2), "words after the no", 6).unwrap();
    a.synced();
    let mut new = Phone::recovered(&person, &recovery);
    new.synced();
    println!(
        "terms on A {:?}; a clean phone reads {:?}",
        a.account.terms().unwrap(),
        new.days()
    );
    assert_eq!(new.days(), [row(2, "B", "")]);
}
/// With notes kept off the server, a note written after another phone removed its day stays where it was
/// written, and the other phone is not told: telling it would say that there is a note.
#[test]
fn a_note_that_stays_home_outlives_a_removal_made_elsewhere() {
    let (person, mut a, mut b, _r) = two();
    a.account.agree_to("", now()).unwrap();
    a.store().set_mood(day(1), Mood::A, 1).unwrap();
    a.synced();
    b.synced();
    b.store().delete_day(day(1), 5).unwrap();
    a.store().set_note(day(1), "later words", 10).unwrap();
    for _ in 0..2 {
        a.synced();
        b.synced();
    }
    assert_eq!(
        (a.days().len(), a.days()[0].2.as_str(), b.days()),
        (1, "later words", vec![])
    );
    let mut new = Phone::recovered(&person, &_r);
    new.synced();
    assert_eq!(new.days(), []);
}
/// After the new key.
#[test]
fn after_the_new_key_the_revoked_phone_and_a_password_open_nothing() {
    let (person, mut a, mut lost, _r) = two();
    a.store().set_mood(day(1), Mood::A, 1).unwrap();
    a.synced();
    lost.synced();
    revoke(&mut a, &lost);
    a.synced();
    let old = || {
        vault::Ring::new(
            vault::Device::make().unwrap(),
            vec![lost.key()],
            Box::new(|_| Ok(())),
        )
    };
    let mut again = Phone::with(&person, person.sign_in().cloud, old());
    println!(
        "join {:?} sync {:?}",
        again.joins().map(|_| ()),
        again.sync().map(|_| ())
    );
    assert!(again.sync().is_err() && again.days().is_empty());
    // Under A's own number, which a phone that was trusted has seen in the list.
    let mut c = person.sign_in().cloud;
    let j = c.call(
        "vault_join",
        json!({ "device_id": a.ring.device.id, "public_key": a.ring.device.public_key(), "word": "x" }),
    );
    println!(
        "takes A's number: {}; reads: {:?}",
        j.is_ok(),
        c.call(
            "vault_pull",
            json!({"generation": null, "step": "", "after": 0, "most": 10})
        )
        .map(|_| ())
    );
    println!("A: {:?}", a.sync().map(|_| ()));
    println!("A signs in again: {:?}", a.joins().map(|_| ()));
    a.synced();
}
/// Under A's number while the key is being changed: A is left without the new one.
#[test]
fn nobody_with_a_password_can_leave_a_trusted_phone_without_the_new_key() {
    let (person, mut a, mut b, _r) = two();
    let lost = Phone::recovered(&person, &_r);
    a.synced();
    b.synced();
    let (id, public) = (b.ring.device.id.clone(), b.ring.device.public_key());
    revoke(&mut a, &lost);
    let j = person.sign_in().cloud.call(
        "vault_join",
        json!({ "device_id": id, "public_key": public, "word": "x" }),
    );
    println!("the lost phone's holder takes B's number: {}", j.is_ok());
    a.synced();
    println!(
        "B: sync {:?}; signs in again {:?}",
        b.sync().map(|_| ()),
        b.joins().map(|_| ())
    );
    assert!(b.joins().is_ok());
}

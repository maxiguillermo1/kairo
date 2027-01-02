//! The fourth independent review, of 4e80ea3: 14 of these 16 broke it. Made-up people only.
#![allow(clippy::unwrap_used, clippy::expect_used, clippy::panic, dead_code)]

mod people;

use kairo_cloud::NOTES;
use kairo_core::{Mood, Store};
use people::*;
use serde_json::{Value, json};
use vault::{Cloud, CloudError, Http, Joined, approve, open_older};

fn two() -> (Person, Phone, Phone, String) {
    let (person, session) = Person::new();
    let (a, paper) = Phone::first(&person, session);
    let b = Phone::recovered(&person, &paper);
    (person, a, b, paper)
}
fn one(sql: &str, p: &Person) -> String {
    db(&sql.replace('$', &p.id))
}
const TABLES: [&str; 8] = [
    "accounts",
    "devices",
    "keys",
    "changes",
    "steps",
    "step_keys",
    "olds",
    "old_changes",
];
type Backup = Vec<(&'static str, String)>;
fn back_up(p: &Person) -> Backup {
    TABLES
        .map(|t| {
            let sql = format!("select coalesce(json_agg(t),'[]') from vault_private.{t} t where owner='$'");
            (t, one(&sql, p))
        })
        .to_vec()
}
/// Puts the backup back with the ledger laid over, less its `missing` last rows.
fn restore(p: &Person, backup: &Backup, missing: usize) -> Value {
    let kept = one(
        "select coalesce(jsonb_agg(l order by n),'[]') from vault_private.ledger l where owner='$'",
        p,
    );
    let mut kept: Vec<Value> = serde_json::from_str(&kept).unwrap();
    kept.truncate(kept.len() - missing);
    restore_with(p, backup, &json!(kept).to_string())
}
fn restore_with(p: &Person, backup: &Backup, kept: &str) -> Value {
    let mut sql = format!(
        "begin; delete from vault_private.accounts where owner='{0}'; delete from vault_private.ledger where owner='{0}';",
        p.id
    );
    for (t, rows) in backup {
        sql += &format!(
            "insert into vault_private.{t} select r.* from json_populate_recordset(null::vault_private.{t}, $r${rows}$r$) r;"
        );
    }
    serde_json::from_str(&db(
        &(sql + &format!("select vault_private.replay($k${kept}$k$); commit;"))
    ))
    .unwrap()
}
fn held(p: &Phone) -> String {
    p.account
        .held()
        .unwrap()
        .iter()
        .flat_map(|h| h.contents.iter().map(|c| String::from_utf8_lossy(c).into_owned()))
        .collect::<Vec<_>>()
        .join(" ")
}
fn revoke(by: &mut Phone, who: &Phone) {
    let said = by
        .cloud
        .call("vault_revoke", json!({ "device_id": who.ring.device.id }))
        .unwrap();
    assert_eq!(said["revoked"], true);
}
/// Lets calls through until `n` of `at` were answered. The next call of any kind gets no answer.
struct CutAfter<'a> {
    c: &'a mut Http,
    at: &'static str,
    n: usize,
}
impl Cloud for CutAfter<'_> {
    fn call(&mut self, f: &str, a: Value) -> Result<Value, CloudError> {
        if self.n == 0 {
            return Err(CloudError::NoAnswer);
        }
        let said = self.c.call(f, a);
        self.n -= usize::from(f == self.at);
        said
    }
}
struct During<'a> {
    c: &'a mut Http,
    at: &'static str,
    act: Option<Box<dyn FnOnce()>>,
}
impl Cloud for During<'_> {
    fn call(&mut self, f: &str, a: Value) -> Result<Value, CloudError> {
        let said = self.c.call(f, a);
        if f == self.at
            && let Some(act) = self.act.take()
        {
            act();
        }
        said
    }
}
fn store_file(p: &Phone) -> std::path::PathBuf {
    let dir = std::fs::read_dir(p.home.path())
        .unwrap()
        .next()
        .unwrap()
        .unwrap()
        .path();
    dir.join("history-1/kairo.db")
}

/// The person taps Clear while what a backup held is being read.
#[test]
fn a_clear_while_a_backup_is_taken_in_stays_cleared() {
    let (person, mut a, mut b, _r) = two();
    a.store().set_mood(day(1), Mood::A, 1).unwrap();
    a.synced();
    b.synced();
    let backup = back_up(&person);
    a.account.agree_to("").unwrap();
    a.synced();
    restore(&person, &backup, 0);
    let file = store_file(&a);
    let mut c = During {
        c: &mut a.cloud,
        at: "vault_old",
        act: Some(Box::new(move || Store::open(&file).unwrap().clear_all().unwrap())),
    };
    let r = a.account.sync(&mut c, &mut a.ring);
    assert!(c.act.is_none());
    println!("{r:?} A {:?}", a.days());
    a.synced();
    b.synced();
    a.synced();
    println!(
        "A {:?} held {} B {:?} held {} server {}",
        a.days(),
        held(&a),
        b.days(),
        held(&b),
        person.changes()
    );
    assert!(
        a.days().is_empty() && b.days().is_empty(),
        "cleared days are back"
    );
}

/// DESIGN 11: if it knows of a clear the server does not, what it reads does not go back in.
#[test]
fn a_clear_the_ledger_lost_is_not_undone_by_what_is_beside_the_history() {
    let (person, mut a, mut b, _r) = two();
    a.store().set_mood(day(1), Mood::A, 1).unwrap();
    a.synced();
    b.synced();
    let backup = back_up(&person);
    a.account.agree_to("").unwrap();
    a.synced();
    b.synced();
    a.store().clear_all().unwrap();
    a.synced();
    b.synced();
    assert!(a.days().is_empty() && b.days().is_empty());
    // The copy of the ledger lacks its last row.
    println!("{}", restore(&person, &backup, 1));
    let r = a.sync();
    println!("{r:?} A {:?} held {}", a.days(), held(&a));
    b.sync().unwrap();
    println!("B {:?} held {} server {}", b.days(), held(&b), person.changes());
    assert!(
        a.days().is_empty() && b.days().is_empty(),
        "cleared days are back by themselves"
    );
}

/// DESIGN 4: days another phone saved meanwhile are put aside on the phone that cleared.
#[test]
fn two_clears_with_no_signal_and_one_lost_answer_lose_nobodys_day() {
    let (person, mut a, mut b, _r) = two();
    a.store().set_mood(day(1), Mood::A, 1).unwrap();
    a.synced();
    b.synced();
    a.store().clear_all().unwrap();
    a.store().set_mood(day(2), Mood::A, 2).unwrap();
    a.store().clear_all().unwrap();
    b.store().set_mood(day(7), Mood::C, 7).unwrap();
    b.synced();
    let mut cut = CutAfter {
        c: &mut a.cloud,
        at: "vault_reset",
        n: 1,
    };
    println!(
        "{:?}; held {}",
        a.account.sync(&mut cut, &mut a.ring).map(|_| ()),
        held(&a)
    );
    println!("{:?}", a.sync());
    b.synced();
    a.synced();
    println!(
        "A {:?} held {:?} B {:?} held {:?} server {}",
        a.days(),
        held(&a),
        b.days(),
        held(&b),
        person.changes()
    );
    assert!(
        held(&a).contains("2026-05-07") || held(&b).contains("2026-05-07"),
        "day 7 is nowhere"
    );
}

/// The same when the phone that cleared was ahead of a restored server, and one answer is lost.
#[test]
fn a_phone_ahead_that_clears_and_loses_one_answer_keeps_others_days_aside() {
    let (person, mut a, mut c, _r) = two();
    a.synced();
    c.synced();
    let backup = back_up(&person);
    a.account.agree_to("").unwrap();
    a.synced();
    restore(&person, &backup, 1);
    c.store().set_mood(day(7), Mood::C, 7).unwrap();
    c.synced();
    a.store().clear_all().unwrap();
    let mut cut = CutAfter {
        c: &mut a.cloud,
        at: "vault_rewrite",
        n: 1,
    };
    println!(
        "{:?}; held {}",
        a.account.sync(&mut cut, &mut a.ring).map(|_| ()),
        held(&a)
    );
    println!("{:?}; held {}", a.sync(), held(&a));
    println!("C {:?} {:?} held {}", c.sync().map(|_| ()), c.days(), held(&c));
    assert!(
        held(&a).contains("2026-05-07"),
        "A cleared without having seen day 7, and does not offer it"
    );
}

/// A clear with no signal, on a phone that has to be let in again before it can tell of it.
#[test]
fn a_clear_waits_through_being_let_in_again() {
    let (person, mut a, lost, paper) = two();
    a.synced();
    let backup = back_up(&person);
    let mut n = Phone::recovered(&person, &paper);
    n.store().set_mood(day(1), Mood::A, 1).unwrap();
    n.synced();
    a.synced();
    restore(&person, &backup, 0);
    a.synced();
    revoke(&mut a, &lost);
    a.synced();
    // The key changes twice while N is away, so the paper key gives it the last one and not the one between.
    let second = Phone::recovered(&person, &paper);
    revoke(&mut a, &second);
    a.synced();
    println!(
        "before: A {:?} N {:?} server {} keys {} steps {}",
        a.days(),
        n.days(),
        person.changes(),
        one("select key_id from vault_private.keys where owner='$'", &person),
        one(
            "select json_agg(t) from vault_private.step_keys t where owner='$'",
            &person
        )
    );
    println!("N has {:?}, is {}", n.ring.key(), n.ring.device.id);
    n.store().clear_all().unwrap();
    println!("{:?}", n.sync().map(|_| ()));
    n.recovers(&paper).unwrap();
    println!("{:?} waiting {:?}", n.sync(), n.account.waiting());
    a.synced();
    println!("N {:?} held {} A {:?}", n.days(), held(&n), a.days());
    assert!(
        n.days().is_empty(),
        "Clear All Data was dropped and the day is back"
    );
}

/// A phone that was only let in has no older key. The person is told, and has two ways to have them gone.
#[test]
fn notes_in_a_backup_this_phone_cannot_open_leave_at_a_withdrawal() {
    for with_paper in [true, false] {
        let (person, mut a, lost, paper) = two();
        a.store().set_mood(day(1), Mood::A, 1).unwrap();
        a.store().set_note(day(1), "words", 2).unwrap();
        a.synced();
        let backup = back_up(&person);
        revoke(&mut a, &lost);
        a.synced();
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
        let Joined::Offered(offer) = new.joins().unwrap() else {
            panic!()
        };
        offer.accept(&mut new.cloud, &mut new.ring, &code).unwrap();
        new.synced();
        drop(a);
        restore(&person, &backup, 0);
        println!("{:?}", new.joins().map(|j| format!("{j:?}")));
        new.account.agree_to("").unwrap();
        new.store().set_mood(day(2), Mood::B, 9).unwrap();
        let beside = "select count(*) from vault_private.old_changes where owner='$'";
        // It cannot open them, says so for as long as they are there, and goes on meanwhile.
        for _ in 0..2 {
            let said = new.sync().unwrap();
            assert!(said.older && !said.everything());
        }
        assert_eq!(one(beside, &person), "1");
        if with_paper {
            assert_eq!(
                open_older(&mut new.cloud, &new.person, &mut new.ring, &paper).unwrap(),
                1
            );
            assert_eq!(new.key().id(), key.id(), "an older key is not the account's");
            new.synced();
            assert_eq!(
                Phone::recovered(&person, &paper)
                    .sync()
                    .map(|d| d.received)
                    .unwrap(),
                2
            );
        } else {
            assert_eq!(new.account.let_go_of_older(&mut new.cloud, &new.ring).unwrap(), 1);
            new.synced();
        }
        assert_eq!(one(beside, &person), "0");
    }
}

/// Numbers of what a newer app wrote are of the log they were read in, not of one put in its place.
#[test]
fn a_clear_keeps_no_day_of_this_app_beside_the_history() {
    let (person, mut a, mut b, _r) = two();
    for d in 1..=3 {
        a.store().set_mood(day(d), Mood::A, i64::from(d)).unwrap();
    }
    a.synced();
    let backup = back_up(&person);
    one(
        "update vault_private.changes set body = '2:00' where owner='$' and seq = 2",
        &person,
    );
    // B reads the log with a change of a newer app, then the server is put back from before.
    println!("{:?}", b.sync());
    restore(&person, &backup, 0);
    // Another history of the same length of names: the last was written over since.
    a.store().set_mood(day(4), Mood::B, 9).unwrap();
    a.synced();
    b.store().set_mood(day(5), Mood::B, 9).unwrap();
    one(
        "update vault_private.changes set link = repeat('f', 64) where owner='$' and seq = 3",
        &person,
    );
    b.store().clear_all().unwrap();
    println!("{:?}", b.sync());
    let left = one(
        "select count(*) from vault_private.old_changes where owner='$'",
        &person,
    );
    assert_eq!(left, "0", "a cleared day is still on the server");
}

/// An account that is closed is nobody's to touch until a person looked: its day to be deleted may be undone.
#[test]
fn a_kept_account_that_a_replay_closed_is_not_deleted() {
    let (person, mut a, _b, _r) = two();
    a.store().set_mood(day(1), Mood::A, 1).unwrap();
    a.synced();
    let mut thief = Phone::locked(&person);
    thief.cloud.call("vault_delete_account", json!({})).unwrap();
    let backup = back_up(&person);
    a.cloud.call("vault_keep_account", json!({})).unwrap();
    for to in ["", NOTES] {
        a.account.agree_to(to).unwrap();
        a.synced();
    }
    // One row in the middle did not reach the copy.
    let kept = one(
        "select coalesce(jsonb_agg(l order by n),'[]') from vault_private.ledger l where owner='$'",
        &person,
    );
    let mut kept: Vec<Value> = serde_json::from_str(&kept).unwrap();
    let at = kept.iter().position(|k| k["what"] == "step").unwrap();
    kept.remove(at);
    let said = restore_with(&person, &backup, &json!(kept).to_string());
    println!("{said}");
    one(
        "update vault_private.accounts set delete_after = now() - interval '1 minute' where owner='$' and delete_after is not null",
        &person,
    );
    db("select vault_private.delete_due()");
    assert_eq!(
        one("select count(*) from auth.users where id='$'", &person),
        "1",
        "deleted, though it was kept"
    );
}

/// DESIGN: history must not grow without bound; the account's most is 50 MB.
#[test]
fn one_signed_in_person_cannot_fill_the_ledger() {
    let (person, mut a, _b, _r) = two();
    a.synced();
    let words: String = uuid_like().chars().take(16_000).collect();
    let mut end = None;
    for n in 1..=500i64 {
        let asked = json!({ "generation": n, "reset_id": format!("{n:064}"), "seen": 0, "proof": "0".repeat(64), "terms": words });
        if let Err(e) = a.cloud.call("vault_reset", asked) {
            end = Some(e);
            break;
        }
    }
    assert_eq!(end, Some(CloudError::TooOften));
    let size = one(
        "select sum(octet_length(detail::text)) from vault_private.ledger where owner='$'",
        &person,
    );
    assert!(size.parse::<i64>().unwrap() < 5_100_000, "{size}");
}
fn uuid_like() -> String {
    db("select string_agg(md5(random()::text), '') from generate_series(1, 7000)")
}

/// A lost phone spends the day's steps, all of them good ones, and is then put out.
#[test]
fn a_lost_phone_cannot_hold_off_the_new_key_for_a_day() {
    let (person, mut a, mut lost, paper) = two();
    a.synced();
    lost.synced();
    a.store().set_mood(day(1), Mood::A, 1).unwrap();
    let mut n = 0;
    let end = loop {
        lost.store().clear_all().unwrap();
        if let Err(e) = lost.sync() {
            break e;
        }
        n += 1;
    };
    assert!(matches!(end, vault::SyncError::Cloud(CloudError::TooOften)));
    println!("{n} steps, then {end:?}");
    revoke(&mut a, &lost);
    println!("sync {:?}", a.sync());
    println!(
        "server has {} changes, waiting {:?}",
        person.changes(),
        a.account.waiting()
    );
    a.store().set_mood(day(2), Mood::A, 9).unwrap();
    a.synced();
    assert_eq!(person.changes(), 1);
    let mut new = Phone::recovered(&person, &paper);
    println!("a clean phone {:?}", new.sync());
    a.store().clear_all().unwrap();
    println!("clear {:?}", a.sync());
    assert!(a.sync().is_ok());
}

/// One made-up step by a phone that is then revoked: everyone else has a way on.
#[test]
fn one_bad_step_does_not_shut_an_account_for_ever() {
    let (person, mut a, mut lost, paper) = two();
    a.store().set_mood(day(1), Mood::A, 1).unwrap();
    a.synced();
    lost.synced();
    let bad = json!({ "generation": 1, "reset_id": "1".repeat(64), "seen": 1, "proof": "0".repeat(64), "terms": "00" });
    lost.cloud.call("vault_reset", bad).unwrap();
    revoke(&mut a, &lost);
    println!("sync {:?}", a.sync().map(|_| ()));
    println!(
        "start over {:?}, sync {:?}",
        a.account.start_over(),
        a.sync().map(|_| ())
    );
    println!(
        "signs in again {:?}, sync {:?}",
        a.joins().map(|j| format!("{j:?}")),
        a.sync().map(|_| ())
    );
    let mut new = Phone::recovered(&person, &paper);
    println!("a clean phone {:?}", new.sync().map(|_| ()));
    assert!(
        a.sync().is_ok() || new.sync().is_ok(),
        "nobody can use this account again"
    );
}

/// A yes takes the place of every no its phone knew of (DESIGN 15), and an old no does not come back.
#[test]
fn a_yes_holds_after_very_many_choices() {
    let (_p, mut a, mut b, _r) = two();
    a.account.agree_to("").unwrap();
    a.synced();
    b.synced();
    a.account.agree_to(NOTES).unwrap();
    while a.account.agree_to("").is_ok() && a.account.agree_to(NOTES).is_ok() {}
    assert_eq!(
        a.account.terms().unwrap(),
        "",
        "past the last one only a no is taken"
    );
    for _ in 0..2 {
        a.synced();
        b.synced();
    }
    assert_eq!(b.account.terms().unwrap(), "");

    let (_p, mut a, mut b, _r) = two();
    a.account.agree_to("").unwrap();
    a.synced();
    b.synced();
    for _ in 0..40 {
        a.account.agree_to(NOTES).unwrap();
        a.account.agree_to("").unwrap();
    }
    a.account.agree_to(NOTES).unwrap();
    for _ in 0..2 {
        a.synced();
        b.synced();
    }
    assert_eq!(
        (a.account.terms().unwrap(), b.account.terms().unwrap()),
        (NOTES.into(), NOTES.into())
    );
}

/// The ledger's copy lacks its last rows, a revoke among them, and a phone that knows better comes back.
#[test]
fn a_phone_whose_revoke_the_ledger_lost_is_put_out_again() {
    let (person, mut a, mut lost, _r) = two();
    a.store().set_mood(day(1), Mood::A, 1).unwrap();
    a.synced();
    lost.synced();
    let backup = back_up(&person);
    revoke(&mut a, &lost);
    a.synced();
    restore(&person, &backup, 2);
    a.synced();
    // DESIGN, "Limits that stay": it is on the account again, and has to be put out again. It reads nothing.
    a.store().set_mood(day(2), Mood::B, 5).unwrap();
    a.synced();
    assert!(!lost.sync().is_ok_and(|d| d.everything()) && lost.days().len() <= 1);
    revoke(&mut a, &lost);
    a.synced();
    assert!(lost.sync().is_err());
}

/// What is beside the history is large: a clear still goes through.
#[test]
fn a_clear_goes_through_when_much_is_beside_the_history() {
    struct Small;
    impl Drop for Small {
        fn drop(&mut self) {
            db("update vault_private.settings set max_bytes = 50 * 1024 * 1024");
        }
    }
    let (person, mut a, _b, _r) = two();
    for d in 1..=9 {
        a.store().set_mood(day(d), Mood::A, i64::from(d)).unwrap();
    }
    a.synced();
    one(
        "update vault_private.changes set body = '2:' || repeat('0', 1000) where owner='$'",
        &person,
    );
    let backup = back_up(&person);
    a.account.agree_to("").unwrap();
    a.sync().unwrap();
    restore(&person, &backup, 0);
    one(
        "insert into vault_private.changes select '$', 1, repeat('a',64), encode(sha256(convert_to(repeat('a',64),'UTF8')),'hex'), true, '2:'||repeat('0',1000)",
        &person,
    );
    one(
        "update vault_private.accounts set head = 1, bytes = 1002, link = encode(sha256(convert_to(repeat('a',64),'UTF8')),'hex') where owner='$'",
        &person,
    );
    let _small = Small;
    db("update vault_private.settings set max_bytes = 9500");
    a.store().clear_all().unwrap();
    println!("{:?}", a.sync());
    println!("{:?}", a.sync());
    assert_eq!(a.account.waiting().unwrap(), 0, "the clear does not go through");
}

/// Another phone syncs, or clears, between any two requests of one that takes a backup in.
struct Between<'a> {
    c: &'a mut Http,
    left: usize,
    act: Option<&'a mut dyn FnMut()>,
}
impl Cloud for Between<'_> {
    fn call(&mut self, f: &str, a: Value) -> Result<Value, CloudError> {
        if self.left == 0
            && let Some(act) = self.act.take()
        {
            act();
        }
        self.left = self.left.saturating_sub(1);
        self.c.call(f, a)
    }
}
#[test]
fn two_phones_take_one_backup_in() {
    let mut wrong = Vec::new();
    for clears in [false, true] {
        for at in 0..12 {
            let (person, mut a, mut b, paper) = two();
            for d in 1..=3 {
                a.store().set_mood(day(d), Mood::A, i64::from(d)).unwrap();
                a.store().set_note(day(d), "words", 5).unwrap();
            }
            a.synced();
            b.synced();
            let backup = back_up(&person);
            a.account.agree_to("").unwrap();
            a.synced();
            b.synced();
            restore(&person, &backup, 0);
            let mut new = Phone::recovered(&person, &paper);
            let mut act = || {
                if clears {
                    b.store().clear_all().unwrap();
                }
                b.sync().unwrap();
            };
            let mut c = Between {
                c: &mut new.cloud,
                left: at,
                act: Some(&mut act),
            };
            let r = new.account.sync(&mut c, &mut new.ring).map(|_| ());
            let acted = c.act.is_none();
            for _ in 0..2 {
                new.synced();
                b.synced();
                a.synced();
            }
            let want = if clears && acted { 0 } else { 3 };
            let notes = one("select count(*) from vault_private.olds where owner='$'", &person);
            if [a.days().len(), b.days().len(), new.days().len()] != [want; 3]
                || notes != "0"
                || new.days().iter().any(|d| !d.2.is_empty())
            {
                wrong.push(format!(
                    "clears {clears} at {at}: {r:?} a {:?} b {:?} new {:?} olds {notes} held {}",
                    a.days(),
                    b.days(),
                    new.days(),
                    held(&new)
                ));
            }
        }
    }
    assert!(wrong.is_empty(), "{}", wrong.join("\n"));
}

/// What an app is told when the service refuses, on any server that speaks as Supabase's does.
#[test]
fn a_refusal_is_not_taken_for_a_lost_answer() {
    let (person, mut a, _b, _r) = two();
    a.synced();
    one(
        "update vault_private.accounts set closed = true where owner='$'",
        &person,
    );
    assert!(matches!(
        a.sync(),
        Err(vault::SyncError::Cloud(CloudError::Closed))
    ));
}

/// A newer app's change that was there at a clear made elsewhere is put aside, never back by itself.
#[test]
fn what_was_beside_the_history_at_a_clear_goes_to_the_person() {
    let (person, mut a, mut b, _r) = two();
    b.store().set_mood(day(3), Mood::B, 3).unwrap();
    b.synced();
    a.synced();
    one(
        "update vault_private.changes set body = '2:'||substr(body,3) where owner='$'",
        &person,
    );
    let backup = back_up(&person);
    a.account.agree_to("").unwrap();
    a.synced();
    restore(&person, &backup, 0);
    // It is beside the history now. Another phone that cannot read it clears.
    let mut c = Phone::recovered(&person, &_r);
    assert!(!c.sync().unwrap().everything());
    c.store().clear_all().unwrap();
    assert!(!c.sync().unwrap().everything());
    one(
        "update vault_private.old_changes set body = '1:'||substr(body,3) where owner='$'",
        &person,
    );
    c.synced();
    assert!(c.days().is_empty() && held(&c).contains("2026-05-03"));
}

/// A day beside the history that the person who clears has not seen is put aside on that phone.
#[test]
fn a_clear_puts_aside_what_is_beside_the_history_and_was_not_seen() {
    let (person, mut a, b, _r) = two();
    a.synced();
    let mut b = b;
    b.store().set_mood(day(7), Mood::C, 7).unwrap();
    b.synced();
    let backup = back_up(&person);
    b.account.agree_to("").unwrap();
    b.synced();
    drop(b);
    restore(&person, &backup, 0);
    a.store().clear_all().unwrap();
    a.synced();
    assert!(a.days().is_empty() && held(&a).contains("2026-05-07"));
    assert_eq!(
        one("select count(*) from vault_private.olds where owner='$'", &person),
        "0"
    );
}

/// Starting over while a clear waits: what the person had seen when they cleared is not offered back.
#[test]
fn starting_over_offers_back_nothing_that_was_cleared_on_purpose() {
    let (_p, mut a, _b, _r) = two();
    a.store().set_mood(day(1), Mood::A, 1).unwrap();
    a.synced();
    a.store().clear_all().unwrap();
    a.account.start_over().unwrap();
    a.synced();
    assert_eq!((a.days().len(), held(&a).as_str()), (0, ""));
}

/// A phone ahead of a restored server keeps what a newer app wrote there meanwhile.
#[test]
fn bringing_a_server_forward_keeps_what_a_newer_app_wrote() {
    let (person, mut a, mut b, _r) = two();
    a.synced();
    b.synced();
    let backup = back_up(&person);
    a.account.agree_to("").unwrap();
    a.synced();
    restore(&person, &backup, 1);
    b.store().set_mood(day(4), Mood::C, 4).unwrap();
    b.synced();
    one(
        "update vault_private.changes set body = '2:'||substr(body,3) where owner='$'",
        &person,
    );
    assert!(!a.sync().unwrap().everything());
    one(
        "update vault_private.old_changes set body = '1:'||substr(body,3) where owner='$'",
        &person,
    );
    a.synced();
    assert_eq!(a.days(), [row(4, "C", "")]);
}

/// A new key put out the devices it was not given to. A replay does too.
#[test]
fn a_device_a_new_key_was_not_given_to_is_not_trusted_after_a_replay() {
    let (person, mut a, b, _r) = two();
    a.synced();
    let other = Phone::recovered(&person, &_r);
    // The server put its own public key in place of this one's, so it gets no new key.
    one(
        &format!(
            "update vault_private.devices set public_key = repeat('a', 64) where owner='$' and device_id = '{}'",
            other.ring.device.id
        ),
        &person,
    );
    let backup = back_up(&person);
    revoke(&mut a, &b);
    a.synced();
    let trusted = "select count(*) from vault_private.devices where owner='$' and proven";
    assert_eq!(one(trusted, &person), "1");
    restore(&person, &backup, 0);
    assert_eq!(one(trusted, &person), "1");
}

/// Knowing its number does not let another person's device touch what is beside a history.
#[test]
fn nobody_else_takes_away_what_is_beside_a_history() {
    let (person, mut a, _b, _r) = two();
    a.store().set_mood(day(1), Mood::A, 1).unwrap();
    a.synced();
    let backup = back_up(&person);
    a.account.agree_to("").unwrap();
    a.synced();
    restore(&person, &backup, 0);
    let old = one("select old_id from vault_private.olds where owner='$'", &person);
    let (_other, mut stranger, _x, _y) = two();
    stranger
        .cloud
        .call("vault_old_done", json!({ "old_id": old }))
        .unwrap();
    let said = stranger
        .cloud
        .call("vault_old", json!({ "old_id": old, "after": 0, "most": 9 }))
        .unwrap();
    assert_eq!(
        (
            said["changes"].clone(),
            one("select count(*) from vault_private.olds where owner='$'", &person).as_str()
        ),
        (json!([]), "1")
    );
    let mut locked = Phone::locked(&person);
    for f in ["vault_olds", "vault_old_done", "vault_old"] {
        let a = match f {
            "vault_olds" => json!({}),
            "vault_old" => json!({ "old_id": old, "after": 0, "most": 9 }),
            _ => json!({ "old_id": old }),
        };
        assert_eq!(locked.cloud.call(f, a).unwrap_err(), CloudError::NotAllowed);
    }
}

/// The person knew a day with its words. The same day without them is not news to put aside.
#[test]
fn a_day_that_was_known_whole_is_not_put_aside_for_lack_of_its_note() {
    let (_p, mut a, mut b, _r) = two();
    a.store().set_mood(day(1), Mood::A, 1).unwrap();
    a.store().set_note(day(1), "words", 2).unwrap();
    a.synced();
    b.synced();
    b.account.agree_to("").unwrap();
    b.synced();
    a.store().clear_all().unwrap();
    a.synced();
    assert_eq!((a.days().len(), held(&a).as_str()), (0, ""));
}

/// What another phone sent to a restored server is read before a phone that is ahead writes it out.
#[test]
fn a_restored_server_is_read_before_it_is_written() {
    let (person, mut a, mut b, _r) = two();
    a.synced();
    b.synced();
    let backup = back_up(&person);
    a.account.agree_to("").unwrap();
    a.synced();
    restore(&person, &backup, 1);
    b.store().set_mood(day(7), Mood::C, 7).unwrap();
    b.synced();
    drop(b);
    a.synced();
    assert_eq!((a.days(), person.changes()), (vec![row(7, "C", "")], 1));
}

/// What is kept beside the history counts towards the account's size, except when the person clears.
#[test]
fn what_is_beside_the_history_has_a_limit() {
    let (person, mut a, mut b, _r) = two();
    a.store().set_mood(day(1), Mood::A, 1).unwrap();
    a.synced();
    one(
        "update vault_private.changes set body = '2:' || repeat('0', 3000) where owner='$'",
        &person,
    );
    db("update vault_private.settings set max_bytes = 2000");
    b.account.agree_to("").unwrap();
    let end = b.sync();
    db("update vault_private.settings set max_bytes = 50 * 1024 * 1024");
    assert!(
        matches!(end, Err(vault::SyncError::Cloud(CloudError::Full))),
        "{end:?}"
    );
}

/// Steps from long ago go, and a phone that was away all that time has a way on.
#[test]
fn only_the_last_thousand_steps_are_kept() {
    let (person, mut a, mut away, _r) = two();
    a.synced();
    away.synced();
    one(
        "insert into vault_private.steps (owner, generation, step_id, kind, key_id, proof, parent) select '$', g, lpad(g::text, 64, '0'), 'rewrite', (select key_id from vault_private.keys where owner='$'), repeat('0', 64), '' from generate_series(2, 1500) g",
        &person,
    );
    one(
        "update vault_private.accounts set generation = 1500 where owner='$'",
        &person,
    );
    a.account.start_over().unwrap();
    a.store().set_mood(day(1), Mood::A, 1).unwrap();
    a.synced();
    a.account.agree_to("").unwrap();
    a.synced();
    let n = one(
        "select count(*) from vault_private.steps where owner='$'",
        &person,
    );
    assert!((999..=1_001).contains(&n.parse::<i64>().unwrap()), "{n}");
    away.store().set_mood(day(2), Mood::B, 2).unwrap();
    assert!(away.sync().is_err());
    assert_eq!(away.account.start_over().unwrap(), 1);
    away.synced();
    assert_eq!(away.days(), [row(1, "A", "")]);
}

/// Notes are off. One phone says yes with no signal. Then the person says no again on the other.
#[test]
fn a_no_said_again_holds_over_a_yes_it_had_not_heard_of() {
    let (_p, mut a, mut b, _r) = two();
    a.synced();
    a.account.agree_to("").unwrap();
    a.synced();
    b.synced();
    b.account.agree_to(NOTES).unwrap();
    a.account.agree_to("").unwrap();
    for _ in 0..2 {
        a.synced();
        b.synced();
    }
    assert_eq!(
        (a.account.terms().unwrap(), b.account.terms().unwrap()),
        (String::new(), String::new())
    );
}

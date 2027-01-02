//! The third independent review, of 6a4d992. What is still broken is here as ignored tests, each a run that
//! fails: `LAB_OPEN_FAULTS=1 bash cloud/lab.sh -p kairo-cloud --test review3 --test review3_kinds` shows them.
#![allow(clippy::unwrap_used, clippy::expect_used, clippy::panic, dead_code)]
mod people;
use kairo_cloud::NOTES;
use kairo_core::Mood;
use people::*;
use serde_json::{Value, json};
use vault::{Cloud, CloudError, Http, Joined, join};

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
    for table in [
        "accounts",
        "devices",
        "keys",
        "changes",
        "steps",
        "step_keys",
        "olds",
        "old_changes",
    ] {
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

fn text(p: &Phone) -> String {
    p.account
        .held()
        .unwrap()
        .iter()
        .flat_map(|h| h.contents.iter().map(|c| String::from_utf8_lossy(c).into_owned()))
        .collect::<Vec<_>>()
        .join("|")
}
fn put_all_back(p: &mut Phone) {
    for h in p.account.held().unwrap() {
        p.account.put_back(&h).unwrap();
    }
}
/// DESIGN 4, 11, 13: a phone that is ahead of a restored server clears.
#[test]
fn a_clear_by_the_phone_that_is_ahead_of_a_restored_server_stays() {
    let (person, mut a, mut c, _r) = two();
    a.store().set_mood(day(1), Mood::A, 1).unwrap();
    a.synced();
    c.synced();
    let backup = back_up(&person);
    a.account.agree_to("").unwrap();
    a.synced();
    println!("replay {}", restore(&backup, &ledger(&person)));
    a.store().clear_all().unwrap();
    assert!(a.days().is_empty());
    let r = a.sync();
    println!(
        "{r:?} A after its clear {:?} held {} server {}",
        a.days(),
        text(&a),
        person.changes()
    );
    c.synced();
    a.synced();
    println!(
        "later A {:?} C {:?} server {}",
        a.days(),
        c.days(),
        person.changes()
    );
    assert_eq!((a.days(), c.days(), person.changes()), (vec![], vec![], 0));
}
/// The person's only phone joined after a rewrite; the backup is older than that.
#[test]
fn a_phone_that_joined_after_a_rewrite_keeps_its_days_after_a_restore() {
    let (person, mut a, _b, recovery) = two();
    a.store().set_mood(day(1), Mood::A, 1).unwrap();
    a.synced();
    let backup = back_up(&person);
    a.account.agree_to("").unwrap();
    a.synced();
    let mut n = Phone::recovered(&person, &recovery);
    n.synced();
    n.store().set_mood(day(9), Mood::B, 9).unwrap();
    n.synced();
    drop(a); // lost
    println!("replay {}", restore(&backup, &ledger(&person)));
    println!("sync {:?}", n.sync());
    println!("join {:?}", n.joins());
    let Joined::Locked { .. } = n.joins().unwrap_or(Joined::Unlocked) else {
        let r = n.sync();
        println!("after join: sync {r:?}");
        if r.is_err() {
            println!("start_over sets aside {:?}", n.account.start_over());
            println!(
                "then sync {:?}: days {:?} held {:?} terms {:?}",
                n.sync(),
                n.days(),
                text(&n),
                n.account.terms()
            );
        }
        assert!(
            n.days().contains(&row(9, "B", "")) || text(&n).contains("2026-05-09"),
            "day 9 is gone"
        );
        assert!(r.is_ok());
        return;
    };
    panic!("locked");
}
/// Backed up between the sign-up and the first key.
#[test]
fn a_backup_from_before_the_key_loses_no_day() {
    let (person, session) = Person::new();
    let mut s = session;
    let mut rg = ring();
    join(&mut s.cloud, &person.scope(), &mut rg).unwrap();
    let backup = back_up(&person);
    let new = vault::NewKeys::make(person.scope()).unwrap();
    let paper = new.recovery_key().to_owned();
    new.set_up(&mut s.cloud, &mut rg, &paper, NOTES).unwrap();
    let mut a = Phone::with(&person, s.cloud, rg);
    a.store().set_mood(day(1), Mood::A, 1).unwrap();
    a.synced();
    println!("replay {}", restore(&backup, &ledger(&person)));
    println!("sync {:?}; join {:?}", a.sync(), a.joins());
    // The only thing left: this device as a new one, with new keys.
    a.ring = ring();
    a.cloud = person.sign_in().cloud;
    let j = a.joins();
    println!("as a new device {j:?}");
    let new = vault::NewKeys::make(person.scope()).unwrap();
    let paper = new.recovery_key().to_owned();
    println!(
        "set up {:?}",
        new.set_up(&mut a.cloud, &mut a.ring, &paper, NOTES)
    );
    println!("sync {:?}", a.sync());
    println!("start_over {:?}", a.account.start_over());
    println!("sync {:?} days {:?} held {:?}", a.sync(), a.days(), text(&a));
    assert!(
        a.days().contains(&row(1, "A", "")) || text(&a).contains("2026-05-01"),
        "day 1 is gone"
    );
}
/// Two restores of one backup, honest phones, one clear in the end.
#[test]
fn two_restores_do_not_close_an_account() {
    let (person, mut a, mut c, _r) = two();
    a.store().set_mood(day(1), Mood::A, 1).unwrap();
    a.synced();
    c.synced();
    let backup = back_up(&person);
    a.account.agree_to("").unwrap();
    a.synced();
    println!("first {}", restore(&backup, &ledger(&person)));
    c.account.agree_to("").unwrap(); // C is first to arrive and makes its own step
    c.synced();
    a.synced();
    a.store().clear_all().unwrap();
    a.synced();
    c.synced();
    println!(
        "steps in the ledger: {}",
        one(
            "select string_agg(detail->>'generation'||' '||(detail->>'kind'), ', ' order by n) from vault_private.ledger where owner='$'",
            &person
        )
    );
    println!("second {}", restore(&backup, &ledger(&person)));
    println!("A {:?} C {:?}", a.sync(), c.sync());
    println!(
        "A joins {:?}; keep {:?}",
        a.joins().map(|_| ()),
        a.cloud.call("vault_keep_account", json!({}))
    );
    println!(
        "closed: {}",
        one(
            "select closed from vault_private.accounts where owner='$'",
            &person
        )
    );
    assert!(a.sync().is_ok());
}
fn newer(person: &Person) {
    // What a newer app would write: the same change, its form said to be 2.
    one(
        "update vault_private.changes set body = '2:'||substr(body,3) where owner='$' and seq = (select max(seq) from vault_private.changes where owner='$')",
        person,
    );
}
/// The newer app's change is there beside the history, and this phone gets the app that reads it.
fn can_read_it_now(person: &Person) {
    assert_eq!(
        one(
            "select count(*) from vault_private.old_changes where owner='$' and body like '2:%'",
            person
        ),
        "1"
    );
    one(
        "update vault_private.old_changes set body = '1:'||substr(body,3) where owner='$'",
        person,
    );
}
/// DESIGN 18: a newer app's change, then an older phone withdraws notes. The newer phone is then lost.
#[test]
fn a_rewrite_does_not_drop_what_a_newer_app_wrote() {
    let (person, mut old, mut new, recovery) = two();
    old.synced();
    new.synced();
    new.store().set_mood(day(4), Mood::C, 4).unwrap();
    new.synced();
    newer(&person);
    let said = old.sync().unwrap();
    println!("before {said:?}, server {}", person.changes());
    old.account.agree_to("").unwrap();
    let said = old.sync().unwrap();
    println!(
        "after {said:?}, server {}, old {:?}",
        person.changes(),
        old.days()
    );
    drop(new); // lost, after it said Synced
    let mut next = Phone::recovered(&person, &recovery);
    println!("a clean phone {:?} {:?}", next.sync(), next.days());
    assert!(!old.sync().unwrap().everything());
    can_read_it_now(&person);
    next.synced();
    assert_eq!((next.days(), person.changes()), (vec![row(4, "C", "")], 1));
    old.synced();
    assert_eq!(old.days(), next.days());
}
#[test]
fn a_clear_says_that_it_took_what_a_newer_app_wrote() {
    let (person, mut old, mut new, _r) = two();
    old.synced();
    new.synced();
    new.store().set_mood(day(4), Mood::C, 4).unwrap();
    new.synced();
    newer(&person);
    old.store().clear_all().unwrap(); // has not seen day 4
    let said = old.sync().unwrap();
    println!("{said:?} held {:?} server {}", text(&old), person.changes());
    assert!(!said.everything());
    can_read_it_now(&person);
    old.synced();
    // With the person, to decide on, and not back in the history by itself.
    assert!(old.days().is_empty() && text(&old).contains("2026-05-04"));
    assert_eq!(
        one("select count(*) from vault_private.olds where owner='$'", &person),
        "0"
    );
}
/// Blocker 3 and 4: withdrawn notes and a restore.
#[test]
fn withdrawn_notes_do_not_come_back_with_a_backup() {
    let (person, mut a, _b, recovery) = two();
    a.store().set_mood(day(1), Mood::A, 1).unwrap();
    a.store().set_note(day(1), "private words", 2).unwrap();
    a.synced();
    let backup = back_up(&person);
    a.account.agree_to("").unwrap();
    a.synced();
    drop(a); // the only phone that knew
    println!("replay {}", restore(&backup, &ledger(&person)));
    let mut n = Phone::recovered(&person, &recovery);
    n.synced();
    n.store().set_mood(day(2), Mood::A, 11).unwrap();
    n.store().set_note(day(2), "words after the no", 12).unwrap();
    n.synced();
    let mut m = Phone::recovered(&person, &recovery);
    m.synced();
    println!(
        "terms {:?}; a clean phone reads {:?}",
        m.account.terms(),
        m.days()
    );
    // The mood was only in the backup, and is back. The words are nowhere on the account.
    assert_eq!(m.days(), [row(1, "A", ""), row(2, "A", "")]);
    assert_eq!(
        one("select count(*) from vault_private.olds where owner='$'", &person),
        "0"
    );
}
/// DESIGN 15. One phone's clock is a year ahead when it says yes; another then says no.
#[test]
fn a_no_said_after_a_yes_from_a_fast_clock_holds() {
    let (person, mut a, mut b, recovery) = two();
    let real = 1_798_000_000_000i64;
    a.store().set_mood(day(1), Mood::A, real).unwrap();
    a.store().set_note(day(1), "private words", real + 1).unwrap();
    a.synced();
    b.synced();
    a.account.agree_to(NOTES).unwrap(); // its clock is wrong
    a.synced();
    b.account.agree_to("").unwrap(); // a minute later, truly; it has not synced yet
    let r = b.sync().unwrap();
    println!(
        "B {r:?} everything {} waiting {} terms {:?}",
        r.everything(),
        b.account.waiting().unwrap(),
        b.account.terms()
    );
    let mut n = Phone::recovered(&person, &recovery);
    n.synced();
    println!("a clean phone reads {:?}", n.days());
    assert_eq!(n.days(), [row(1, "A", "")]);
}
#[test]
fn a_choice_at_the_end_of_time_does_not_stop_the_next() {
    let (_p, mut a, _b, _r) = two();
    a.synced();
    a.account.agree_to(NOTES).unwrap();
    println!("{:?}", a.sync().map(|_| ()));
    a.account.agree_to("").unwrap();
    println!("{:?} {:?}", a.sync(), a.account.terms());
    assert_eq!(a.account.terms().unwrap(), "");
    a.synced();
}
/// Blocker 5 with one unreadable change in the log.
#[test]
fn a_history_with_one_damaged_change_still_gets_short() {
    let (person, mut a, mut b, _r) = two();
    a.store().set_mood(day(1), Mood::A, 1).unwrap();
    a.synced();
    one(
        "update vault_private.changes set body = '1:00' where owner='$'",
        &person,
    );
    b.sync().unwrap();
    for n in 0..620i64 {
        b.store()
            .set_mood(day(2), [Mood::A, Mood::B][(n % 2) as usize], n + 2)
            .unwrap();
        b.sync().unwrap();
    }
    println!("{} changes for 2 days; {:?}", person.changes(), b.sync());
    assert!(person.changes() < 510);
}
/// The same ledger laid over twice, and the person kept the account in between.
#[test]
fn a_ledger_laid_twice_does_not_undo_what_came_between() {
    let (person, mut a, _b, _r) = two();
    a.synced();
    person
        .sign_in()
        .cloud
        .call("vault_delete_account", json!({}))
        .unwrap();
    let kept = ledger(&person);
    let backup = back_up(&person);
    restore(&backup, &kept);
    a.cloud.call("vault_keep_account", json!({})).unwrap();
    println!("{}", db(&format!("select vault_private.replay($k${kept}$k$)")));
    let d = one(
        "select coalesce(delete_after::text,'none') from vault_private.accounts where owner='$'",
        &person,
    );
    println!("delete_after {d}");
    assert_eq!(d, "none");
}
/// A clear not told yet, when the person starts over.
#[test]
fn starting_over_does_not_undo_a_clear() {
    let (person, mut a, _b, _r) = two();
    a.store().set_mood(day(1), Mood::A, 1).unwrap();
    a.synced();
    a.store().clear_all().unwrap();
    println!("waiting {}", a.account.waiting().unwrap());
    println!("start_over {:?}", a.account.start_over());
    a.synced();
    println!("days {:?} server {}", a.days(), person.changes());
    assert!(a.days().is_empty());
}
/// A plain use of start_over on a phone whose confirmed days the restored server no longer has.
#[test]
fn starting_over_after_a_restore_keeps_confirmed_days() {
    let (person, mut a, _b, _r) = two();
    a.synced();
    let backup = back_up(&person);
    a.store().set_mood(day(1), Mood::A, 1).unwrap();
    a.synced();
    restore(&backup, &ledger(&person));
    let n = a.account.start_over().unwrap();
    a.synced();
    println!("aside {n} days {:?} held {:?}", a.days(), text(&a));
    assert!(n > 0 || !a.days().is_empty());
}
/// Two restores that forgot a clear: what the first put aside is still there after the second.
#[test]
fn what_a_restore_put_aside_is_not_written_over() {
    let (person, mut a, mut c, _r) = two();
    a.synced();
    c.synced();
    let backup = back_up(&person);
    a.store().clear_all().unwrap();
    a.synced();
    for d in [7, 8] {
        restore(&backup, "[]");
        let mut x = Phone::recovered(&person, &_r);
        x.store().set_mood(day(d), Mood::C, d as i64).unwrap();
        x.synced();
        a.synced();
        println!("held {:?}", text(&a));
    }
    assert!(text(&a).contains("2026-05-07") && text(&a).contains("2026-05-08"));
}
/// A clear waiting on a phone that is ahead, with others' days on the restored server.
#[test]
fn others_days_are_put_aside_when_a_phone_ahead_clears() {
    let (person, mut a, mut c, _r) = two();
    a.synced();
    c.synced();
    let backup = back_up(&person);
    a.account.agree_to("").unwrap();
    a.synced();
    restore(&backup, &ledger(&person));
    c.store().set_mood(day(7), Mood::C, 7).unwrap();
    c.synced();
    a.store().clear_all().unwrap();
    let r = a.sync();
    c.synced();
    a.synced();
    println!(
        "{r:?} A {:?} held {:?}; C {:?} held {:?}; server {}",
        a.days(),
        text(&a),
        c.days(),
        text(&c),
        person.changes()
    );
    assert!(
        text(&a).contains("2026-05-07"),
        "A had not seen day 7 when it cleared"
    );
}
/// The step's own device word: another session of the same person cannot use a proven place by its number.
#[test]
fn a_revoked_phone_cannot_come_back_after_a_restore_by_its_old_session() {
    let (person, mut a, mut lost, recovery) = two();
    a.synced();
    lost.synced();
    let backup = back_up(&person);
    revoke(&mut a, &lost);
    restore(&backup, &ledger(&person));
    let j = lost.joins();
    let mut again = Phone::with(
        &person,
        person.sign_in().cloud,
        vault::Ring::new(
            vault::Device::make().unwrap(),
            vec![lost.key()],
            Box::new(|_| Ok(())),
        ),
    );
    let k = again.joins();
    println!("{j:?} {k:?}");
    assert!(!matches!(k, Ok(Joined::Unlocked)) && j.is_err());
    assert!(again.sync().is_err());
    a.synced();
    let _ = recovery;
    assert_ne!(a.key().id(), lost.key().id());
}
/// Full by old versions of one day: the way out is a rewrite, and it has to be reached.
#[test]
fn a_log_full_of_old_versions_gets_short_instead_of_stopping() {
    let (person, mut a, _b, _r) = two();
    a.synced();
    db("update vault_private.settings set max_bytes = 100000");
    let mut last = Ok(());
    for n in 0..200i64 {
        a.store()
            .set_mood(day(2), [Mood::A, Mood::B][(n % 2) as usize], n + 2)
            .unwrap();
        last = a.sync().map(|_| ());
        if last.is_err() {
            println!("stopped at {n}: {last:?}");
            break;
        }
    }
    println!(
        "again {:?}, {} changes, {} item",
        a.sync().map(|_| ()),
        person.changes(),
        a.days().len()
    );
    db("update vault_private.settings set max_bytes = 52428800");
    assert!(last.is_ok());
}
/// DESIGN 5: "The server's word is not enough to empty a phone." The phone has had two keys; the server
/// answers one pull by itself, with a key id the phone knew and a step nobody signed.
#[test]
fn the_server_alone_cannot_empty_a_phone() {
    struct Lies<'a>(&'a mut Http, String, bool);
    impl Cloud for Lies<'_> {
        fn call(&mut self, f: &str, a: Value) -> Result<Value, CloudError> {
            if !self.2 {
                return Err(CloudError::NoAnswer);
            } // and then nothing more
            let mut said = self.0.call(f, a)?;
            if f == "vault_pull" && self.2 {
                said["stale"] = json!(true);
                said["generation"] = json!(9);
                said["step"] = json!("made up");
                said["key_id"] = json!(self.1);
                said["steps"] =
                    json!([{ "generation": 1, "step_id": "made up", "kind": "clear", "proof": "" }]);
                self.2 = false;
            }
            Ok(said)
        }
    }
    let (person, mut a, _b, recovery) = two();
    a.store().set_mood(day(1), Mood::A, 1).unwrap();
    a.synced();
    let old = a.key().id();
    let lost = Phone::recovered(&person, &recovery);
    revoke(&mut a, &lost);
    a.synced();
    assert_ne!(a.key().id(), old);
    let mut c = Lies(&mut a.cloud, old, true);
    let r = a.account.sync(&mut c, &mut a.ring);
    println!(
        "{r:?} days {:?} held {:?} place {:?}",
        a.days(),
        text(&a),
        a.account.last_confirmed()
    );
    assert_eq!(a.days(), [row(1, "A", "")]);
}
/// The storage limit and "history must not grow without bound": what is not counted.
#[test]
fn steps_and_ledger_rows_count_towards_the_limit() {
    let (person, mut a, _b, _r) = two();
    a.synced();
    let mut stopped = None;
    for call in 0..5 {
        let from = 1 + call * 1_000;
        let lost: Vec<Value> = (from + 1..from + 1_000).map(|g| json!({ "generation": g, "step_id": format!("{g:064}"), "kind": "rewrite", "key_id": "0".repeat(32), "proof": "0".repeat(64) })).collect();
        let asked = json!({ "generation": from, "seen": 0, "next": from + 1_000, "step_id": format!("{:064}", from + 1_000),
            "draft_id": "00000000-0000-4000-8000-000000000000", "many": 0, "proof": "0".repeat(64), "terms": "00", "key": null, "lost": lost });
        if let Err(e) = a.cloud.call("vault_rewrite", asked) {
            stopped = Some(e);
            break;
        }
    }
    assert!(format!("{stopped:?}").contains("too_often"), "{stopped:?}");
    let n: i64 = one(
        "select count(*) from vault_private.steps where owner='$'",
        &person,
    )
    .parse()
    .unwrap();
    println!(
        "{n} steps kept, bytes counted {}",
        one(
            "select bytes from vault_private.accounts where owner='$'",
            &person
        )
    );
    assert!(n <= 1_000);
}
#[test]
fn why_a_second_replay_fails() {
    let (person, mut a, mut c, _r) = two();
    a.synced();
    c.synced();
    let backup = back_up(&person);
    a.account.agree_to("").unwrap();
    a.synced();
    restore(&backup, &ledger(&person));
    c.store().clear_all().unwrap(); // the shorter way: one rewrite lost, one clear since
    c.synced();
    let kept = ledger(&person);
    restore(&backup, "[]");
    let out = std::process::Command::new("psql")
        .args([
            &env("LAB_DB_URL"),
            "-XAtq",
            "-c",
            &format!("select vault_private.replay_one('{}', $k${kept}$k$)", person.id),
        ])
        .output()
        .unwrap();
    let e = String::from_utf8_lossy(&out.stderr).into_owned();
    println!("{e}");
    assert!(out.status.success());
}

/// The same lie over an older copy of the account: the phone goes back to a key a revoked phone knows.
#[test]
fn the_server_alone_cannot_take_a_phone_back_to_an_old_key() {
    struct Lies<'a>(&'a mut Http, bool);
    impl Cloud for Lies<'_> {
        fn call(&mut self, f: &str, a: Value) -> Result<Value, CloudError> {
            let mut said = self.0.call(f, a)?;
            if f == "vault_pull" && self.1 && said["stale"] == true {
                said["steps"] =
                    json!([{ "generation": 1, "step_id": "made up", "kind": "clear", "proof": "" }]);
                self.1 = false;
            }
            Ok(said)
        }
    }
    let (person, mut a, mut lost, _r) = two();
    a.synced();
    lost.synced();
    let backup = back_up(&person);
    revoke(&mut a, &lost);
    a.synced();
    let new = a.key().id();
    restore(&backup, "[]"); // what the server chooses to do
    a.store().set_mood(day(2), Mood::B, 2).unwrap();
    let mut c = Lies(&mut a.cloud, true);
    let r = a.account.sync(&mut c, &mut a.ring);
    println!("{r:?} days {:?} held {}", a.days(), text(&a));
    a.store().set_mood(day(3), Mood::C, 30).unwrap();
    println!("{:?}", a.sync());
    println!(
        "sealed now with the old key: {}; new was {new}",
        one("select key_id from vault_private.keys where owner='$'", &person) == lost.key().id()
    );
    println!(
        "the revoked phone reads {:?} {:?}",
        lost.sync().map(|_| ()),
        lost.days()
    );
    assert!(
        lost.days().iter().all(|d| d.0 != "2026-05-03"),
        "written after the revoke, sealed with the revoked phone's key"
    );
}
/// The person's only phone joined after the backup, and another was revoked: DESIGN 9 says the recovery key
/// lets a device in then.
#[test]
fn the_recovery_key_lets_a_phone_in_that_a_restore_forgot() {
    let (person, a, lost, recovery) = two();
    let mut a = a;
    a.synced();
    let backup = back_up(&person);
    let mut n = Phone::recovered(&person, &recovery);
    n.synced();
    revoke(&mut n, &a);
    drop(a);
    let _ = lost;
    // Backed up before N came and before the revoke, and restored before N answered it with a new key.
    println!("{}", restore(&backup, &ledger(&person)));
    n.store().set_mood(day(3), Mood::C, 30).unwrap();
    println!("sync {:?}; join {:?}; join {:?}", n.sync(), n.joins(), n.joins());
    let r = n.joins();
    assert!(
        matches!(r, Ok(Joined::Locked { .. } | Joined::Unlocked)),
        "no answer from which the recovery key can be used: {r:?}"
    );
}

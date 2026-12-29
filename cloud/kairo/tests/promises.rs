//! What a person is promised beyond coming back: that a lost phone's key is of no more use, that what
//! they no longer agree to is gone from the server, that a password alone cannot delete them, that a
//! history does not grow for ever, and that a server put back from a backup undoes none of it.
#![allow(clippy::unwrap_used, clippy::expect_used, clippy::panic)]

mod people;

use kairo_cloud::NOTES;
use kairo_core::Mood;
use people::*;
use serde_json::{Value, json};
use vault::{AccountKey, Cloud, CloudError, Http, Joined, KeyError, SyncError};

fn two() -> (Person, Phone, Phone, String) {
    let (person, session) = Person::new();
    let (a, recovery) = Phone::first(&person, session);
    let b = Phone::recovered(&person, &recovery);
    (person, a, b, recovery)
}

fn one(sql: &str, person: &Person) -> String {
    db(&sql.replace('$', &person.id))
}

const LOG: &str =
    "select coalesce(string_agg(body, ' ' order by seq), '') from vault_private.changes where owner = '$'";

#[test]
fn a_key_a_lost_phone_knew_opens_nothing_written_since() {
    let (person, mut a, mut lost, recovery) = two();
    let mut b = Phone::recovered(&person, &recovery);
    let mut away = Phone::recovered(&person, &recovery);
    a.store().set_mood(day(1), Mood::A, 1).unwrap();
    for phone in [&mut a, &mut lost, &mut b, &mut away] {
        phone.synced();
    }
    let old = lost.key();
    let before = one(LOG, &person);
    a.cloud
        .call("vault_revoke", json!({ "device_id": lost.ring.device.id }))
        .unwrap();
    // The person carries on. Whichever trusted phone syncs next makes the new key, before it sends.
    b.store().set_mood(day(2), Mood::B, 2).unwrap();
    b.synced();
    assert_ne!(b.key().id(), old.id());
    assert!(!one(LOG, &person).contains(&before), "the old log is still there");
    a.synced();
    assert_eq!((a.key().id(), a.days()), (b.key().id(), b.days()));

    // What the lost phone could get from someone inside the server: the whole log and every sealed key.
    let everything = db(&format!(
        "select jsonb_build_object('person', '{0}', 'generation', a.generation, 'step', (select step_id from vault_private.steps s where s.owner = a.owner and s.generation = a.generation), 'stale', false, 'head', a.head, 'at', '', 'terms', a.terms, 'rotate', false,
            'key_id', k.key_id, 'changes', (select jsonb_agg(jsonb_build_object('seq', seq, 'id', change_id, 'sealed', sealed, 'body', body) order by seq) from vault_private.changes where owner = '{0}'))
         from vault_private.accounts a join vault_private.keys k using (owner) where a.owner = '{0}'", person.id));
    let mut said: Value = serde_json::from_str(&everything).unwrap();
    struct Says(Value);
    impl Cloud for Says {
        fn call(&mut self, _: &str, _: Value) -> Result<Value, CloudError> {
            Ok(self.0.clone())
        }
    }
    said["key_id"] = json!(old.id());
    let mut thief = open(lost.home.path().join("elsewhere").as_path(), &person.scope());
    let read = thief.sync(&mut Says(said), &mut lost.ring);
    assert!(
        matches!(read, Err(SyncError::Key(KeyError::CannotOpen))),
        "{read:?}"
    );
    assert_eq!(thief.product.store.count().unwrap(), 0);
    let given = one(
        "select count(*) from vault_private.step_keys where owner = '$'",
        &person,
    );
    assert_eq!(given, "3", "a, b and the phone that is away; not the lost one");

    // A phone that was away the whole time follows, and so does the paper key from the first day.
    away.store().set_mood(day(3), Mood::C, 3).unwrap();
    away.synced();
    let mut new = Phone::recovered(&person, &recovery);
    new.synced();
    assert_eq!((new.days().len(), new.days()), (3, away.days()));
    assert_eq!(new.key().id(), b.key().id());
}

#[test]
fn a_phone_that_signed_in_again_while_away_finds_its_way_through_two_new_keys() {
    let (person, mut a, mut away, recovery) = two();
    a.store().set_mood(day(1), Mood::A, 1).unwrap();
    a.synced();
    away.synced();
    for n in 2..=3 {
        let lost = Phone::recovered(&person, &recovery);
        a.cloud
            .call("vault_revoke", json!({ "device_id": lost.ring.device.id }))
            .unwrap();
        a.store().set_mood(day(n), Mood::B, i64::from(n)).unwrap();
        a.synced();
    }
    away.cloud = person.sign_in().cloud;
    assert!(matches!(away.joins().unwrap(), Joined::Unlocked));
    away.synced();
    assert_eq!((away.days(), away.key().id()), (a.days(), a.key().id()));
}

/// A server with a device of its own on the list gets no key for it.
#[test]
fn a_device_the_server_added_gets_no_new_key() {
    let (person, mut a, lost, _r) = two();
    let spy = vault::Device::make().unwrap();
    a.synced();
    db(&format!(
        "insert into vault_private.devices (owner, device_id, session_id, public_key, word_hash, proven, member) values ('{}', '{}', gen_random_uuid(), '{}', repeat('0', 64), true, repeat('0', 64))",
        person.id,
        spy.id,
        spy.public_key()
    ));
    a.cloud
        .call("vault_revoke", json!({ "device_id": lost.ring.device.id }))
        .unwrap();
    a.synced();
    let given = db(&format!(
        "select count(*) from vault_private.step_keys where device_id = '{}'",
        spy.id
    ));
    let all = one(
        "select count(*) from vault_private.step_keys where owner = '$'",
        &person,
    );
    assert_eq!((given.as_str(), all.as_str()), ("0", "1"));
}

/// Nor does one whose public key the server swapped for its own.
#[test]
fn a_trusted_device_with_another_public_key_gets_no_new_key() {
    let (person, mut a, lost, recovery) = two();
    let mut b = Phone::recovered(&person, &recovery);
    a.synced();
    b.synced();
    db(&format!(
        "update vault_private.devices set public_key = '{}' where device_id = '{}'",
        vault::Device::make().unwrap().public_key(),
        b.ring.device.id
    ));
    a.cloud
        .call("vault_revoke", json!({ "device_id": lost.ring.device.id }))
        .unwrap();
    a.synced();
    let given = db(&format!(
        "select count(*) from vault_private.step_keys where device_id = '{}'",
        b.ring.device.id
    ));
    assert_eq!(given, "0");
}

/// A rewrite that names a device which was put out does not bring it back.
#[test]
fn a_new_key_is_not_given_to_a_device_that_is_out() {
    struct Names<'a>(&'a mut Http, String);
    impl Cloud for Names<'_> {
        fn call(&mut self, f: &str, mut a: Value) -> Result<Value, CloudError> {
            if f == "vault_rewrite" {
                a["key"]["devices"][&self.1] = json!({ "sealed": "00", "member": "0".repeat(64) });
            }
            self.0.call(f, a)
        }
    }
    let (person, mut a, mut lost, _r) = two();
    a.synced();
    let id = lost.ring.device.id.clone();
    a.cloud.call("vault_revoke", json!({ "device_id": id })).unwrap();
    let mut cloud = Names(&mut a.cloud, id.clone());
    a.account.sync(&mut cloud, &mut a.ring).unwrap();
    let there = db(&format!(
        "select (select proven from vault_private.devices where device_id = '{id}') or exists (select 1 from vault_private.step_keys where device_id = '{id}')"
    ));
    assert_eq!(there, "f", "{}", person.id);
    assert!(lost.sync().is_err());
}

#[test]
fn a_new_key_that_was_cut_off_halfway_is_made_again() {
    struct Cuts<'a>(&'a mut Http, &'static str, bool);
    impl Cloud for Cuts<'_> {
        fn call(&mut self, f: &str, a: Value) -> Result<Value, CloudError> {
            if f != self.1 {
                return self.0.call(f, a);
            }
            if self.2 {
                self.0.call(f, a)?;
            }
            Err(CloudError::NoAnswer)
        }
    }
    for (at, after) in [
        ("vault_devices", false),
        ("vault_draft", true),
        ("vault_rewrite", false),
        ("vault_rewrite", true),
    ] {
        let (person, mut a, lost, recovery) = two();
        a.store().set_mood(day(1), Mood::A, 1).unwrap();
        a.synced();
        a.cloud
            .call("vault_revoke", json!({ "device_id": lost.ring.device.id }))
            .unwrap();
        a.store().set_mood(day(2), Mood::B, 2).unwrap();
        let cut = a.account.sync(&mut Cuts(&mut a.cloud, at, after), &mut a.ring);
        assert!(cut.is_err(), "{at} {after}");
        assert!(a.account.waiting().unwrap() > 0);
        a.close_and_open();
        a.synced();
        assert_ne!(a.key().id(), lost.key().id());
        let mut new = Phone::recovered(&person, &recovery);
        new.synced();
        assert_eq!((new.days().len(), new.days()), (2, a.days()), "{at} {after}");
    }
}

#[test]
fn notes_leave_the_server_when_the_person_no_longer_agrees() {
    let (person, mut a, mut b, recovery) = two();
    a.store().set_mood(day(1), Mood::A, 1).unwrap();
    a.store().set_note(day(1), "private words", 2).unwrap();
    a.synced();
    b.synced();
    let old_log = one(LOG, &person);
    // Written on a phone that has not heard yet and still means to send it.
    b.store().set_mood(day(2), Mood::B, 3).unwrap();
    b.store().set_note(day(2), "late words", 4).unwrap();

    a.account.agree_to("", 1).unwrap();
    assert_eq!(
        a.account.waiting().unwrap(),
        2,
        "the choice, and the day as it is without its note"
    );
    a.close_and_open();
    assert_eq!(
        a.account.terms().unwrap(),
        "",
        "a choice made with no signal is kept"
    );
    a.synced();
    b.synced();
    assert_eq!(b.account.terms().unwrap(), "");
    a.synced();
    for body in old_log.split(' ') {
        assert!(
            !one(LOG, &person).contains(body),
            "an old change is still on the server"
        );
    }
    // Each phone keeps the notes it has, and a new phone gets the days without them.
    assert_eq!(a.days(), [row(1, "A", "private words"), row(2, "B", "")]);
    assert_eq!(
        b.days(),
        [row(1, "A", "private words"), row(2, "B", "late words")]
    );
    let mut new = Phone::recovered(&person, &recovery);
    new.synced();
    assert_eq!(new.days(), [row(1, "A", ""), row(2, "B", "")]);

    // And back again, when they change their mind.
    a.account.agree_to(NOTES, 1).unwrap();
    a.synced();
    b.synced();
    new.synced();
    assert_eq!(
        new.days(),
        [row(1, "A", "private words"), row(2, "B", "late words")]
    );
}

#[test]
fn a_long_history_gets_short_and_says_the_same() {
    let (person, mut a, mut b, recovery) = two();
    b.synced();
    for n in 0..505i64 {
        a.store()
            .set_mood(day(1), [Mood::A, Mood::B][(n % 2) as usize], n + 1)
            .unwrap();
        a.synced();
    }
    let long = person.changes();
    b.store().set_mood(day(2), Mood::C, 9_000).unwrap();
    b.synced();
    a.synced();
    assert!(
        person.changes() < 10,
        "{long} changes became {}",
        person.changes()
    );
    assert_eq!((a.days().len(), a.days()), (2, b.days()));
    let mut new = Phone::recovered(&person, &recovery);
    new.synced();
    assert_eq!(new.days(), a.days());
}

#[test]
fn a_password_alone_sets_a_day_and_a_trusted_phone_can_stop_it() {
    let (person, mut a, _b, _r) = two();
    a.store().set_mood(day(1), Mood::A, 1).unwrap();
    a.synced();
    let mut thief = person.sign_in().cloud;
    let said = thief.call("vault_delete_account", json!({})).unwrap();
    assert_eq!(said["deleted"], false);
    let again = thief.call("vault_delete_account", json!({})).unwrap();
    assert_eq!(
        again["after"], said["after"],
        "asking again must not move the day"
    );
    assert_eq!(
        thief.call("vault_keep_account", json!({})).unwrap_err(),
        CloudError::NotAllowed
    );
    assert_eq!(db("select vault_private.delete_due()"), "0");
    assert_eq!(a.sync().unwrap().deleting.as_deref(), said["after"].as_str());
    a.cloud.call("vault_keep_account", json!({})).unwrap();
    assert_eq!(a.sync().unwrap().deleting, None);
    assert_eq!(person.changes(), 1);

    // Nobody stops it: a person who lost everything is not kept.
    thief.call("vault_delete_account", json!({})).unwrap();
    one(
        "update vault_private.accounts set delete_after = now() where owner = '$'",
        &person,
    );
    assert_eq!(db("select vault_private.delete_due()"), "1");
    assert_eq!(
        one("select count(*) from auth.users where id = '$'", &person),
        "0"
    );
    assert_eq!(a.days().len(), 1);
}

/// The tables of the service, taken out and put back as a backup does it. Everything in the lab is one
/// database, so only the rows of the people in the test are put back.
struct Backup(Vec<String>, Vec<(String, String)>);

fn back_up(people: &[&Person]) -> Backup {
    let ids: Vec<String> = people.iter().map(|p| format!("'{}'", p.id)).collect();
    let of = |table: &str, column: &str| {
        let rows = db(&format!(
            "select coalesce(json_agg(t), '[]') from {table} t where {column} in ({})",
            ids.join(",")
        ));
        (table.to_owned(), rows)
    };
    let mut tables = vec![of("vault_private.accounts", "owner")];
    for table in ["devices", "keys", "changes", "steps", "step_keys"] {
        tables.push(of(&format!("vault_private.{table}"), "owner"));
    }
    Backup(ids, tables)
}

/// Puts the rows back and then lays the ledger over them, as it is done before a restored service opens.
fn restore(backup: &Backup, ledger: &str) -> Value {
    let ids = backup.0.join(",");
    let mut sql = format!(
        "begin; delete from vault_private.accounts where owner in ({ids}); delete from vault_private.ledger where owner in ({ids});"
    );
    for (table, rows) in &backup.1 {
        // A user who was deleted since is in the backup too. The sign-in service's own tables are not in
        // this test, so an account whose user is gone stands for one the ledger must take out again.
        let live = "exists (select 1 from auth.users u where u.id = r.owner)";
        sql += &format!(
            "insert into {table} select r.* from json_populate_recordset(null::{table}, $rows${rows}$rows$) r where {live};"
        );
    }
    sql += &format!("select vault_private.replay($kept${ledger}$kept$); commit;");
    serde_json::from_str(&db(&sql)).unwrap()
}

fn ledger(people: &[&Person]) -> String {
    let ids: Vec<String> = people.iter().map(|p| format!("'{}'", p.id)).collect();
    db(&format!(
        "select coalesce(jsonb_agg(l order by n), '[]') from vault_private.ledger l where owner in ({})",
        ids.join(",")
    ))
}

#[test]
fn a_restored_backup_brings_back_no_revoked_phone_and_no_cleared_day() {
    let (person, mut a, mut lost, recovery) = two();
    let (quiet, mut q, _q2, quiet_recovery) = two();
    for phone in [&mut a, &mut q] {
        phone.store().set_mood(day(1), Mood::A, 1).unwrap();
        phone.synced();
    }
    lost.synced();
    let mut stale = Phone::recovered(&person, &recovery);
    stale.synced();
    let backup = back_up(&[&person, &quiet]);

    a.cloud
        .call("vault_revoke", json!({ "device_id": lost.ring.device.id }))
        .unwrap();
    a.synced();
    a.store().clear_all().unwrap();
    a.store().set_mood(day(5), Mood::B, 50).unwrap();
    a.synced();
    let kept = ledger(&[&person, &quiet]);
    assert!(!kept.contains("body"), "the ledger holds no content");

    let said = restore(&backup, &kept);
    assert_eq!(
        said,
        json!({ "deleted": 0, "revoked": 1, "cleared": 1, "failed": [] })
    );
    // The same ledger again changes nothing.
    let again = db(&format!("select vault_private.replay($kept${kept}$kept$)"));
    assert_eq!(
        serde_json::from_str::<Value>(&again).unwrap(),
        json!({ "deleted": 0, "revoked": 0, "cleared": 0, "failed": [] })
    );
    assert_eq!(
        person.changes(),
        0,
        "the cleared days are not on the restored server"
    );
    assert!(matches!(
        lost.sync(),
        Err(SyncError::Cloud(CloudError::NotAllowed))
    ));
    // A phone from before the clear, first to arrive, brings nothing back.
    stale.synced();
    assert_eq!(stale.days(), []);
    a.synced();
    stale.synced();
    assert_eq!(
        (a.days(), stale.days()),
        (vec![row(5, "B", "")], vec![row(5, "B", "")])
    );
    let mut new = Phone::recovered(&person, &recovery);
    new.synced();
    assert_eq!(new.days(), a.days());

    // Someone whose account had nothing of the kind, and who lost every phone, has what the backup had.
    let mut new = Phone::recovered(&quiet, &quiet_recovery);
    new.synced();
    assert_eq!(new.days(), [row(1, "A", "")]);
}

/// The backup is from before a new key and a rewrite. The first phone that has them brings the server
/// forward, and one that never followed them still can.
#[test]
fn a_phone_brings_a_restored_server_forward() {
    let (person, mut a, lost, recovery) = two();
    let mut away = Phone::recovered(&person, &recovery);
    a.store().set_mood(day(1), Mood::A, 1).unwrap();
    a.store().set_note(day(1), "words", 2).unwrap();
    a.synced();
    away.synced();
    let backup = back_up(&[&person]);
    a.account.agree_to("", 1).unwrap();
    a.synced();
    a.cloud
        .call("vault_revoke", json!({ "device_id": lost.ring.device.id }))
        .unwrap();
    a.store().set_mood(day(2), Mood::B, 3).unwrap();
    a.synced();
    let (generation, _) = a.account.last_confirmed().unwrap();
    let old_log = one(LOG, &person);
    let kept = ledger(&[&person]);
    let said = restore(&backup, &kept);
    assert_eq!(
        (said["revoked"].as_i64(), said["cleared"].as_i64()),
        (Some(1), Some(0))
    );

    a.synced();
    assert!(a.account.last_confirmed().unwrap().0 > generation);
    assert_ne!(one(LOG, &person), old_log);
    assert_eq!(
        a.account.terms().unwrap(),
        "",
        "the choice made after the backup holds"
    );
    let mut new = Phone::recovered(&person, &recovery);
    new.synced();
    assert_eq!(new.days(), [row(1, "A", ""), row(2, "B", "")]);
    // The steps it missed are there again, signed. The keys that came with them are not, since they were
    // only ever on the server, so it is let in once more with the recovery key.
    assert!(matches!(away.sync(), Err(SyncError::Locked)));
    away.store().set_mood(day(3), Mood::C, 9).unwrap();
    let mut again = Phone::with(&person, person.sign_in().cloud, ring());
    again.recovers(&recovery).unwrap();
    let key = AccountKey::from_keychain(&again.key().to_keychain(), person.scope()).unwrap();
    away.ring = vault::Ring::new(again.ring.device, vec![key], Box::new(|_| Ok(())));
    away.cloud = again.cloud;
    // Both of its days: the server's word that it had one is from before the restore.
    assert_eq!(away.account.start_over().unwrap(), 2);
    away.synced();
    let held = away.account.held().unwrap();
    away.account.put_back(&held[0]).unwrap();
    away.synced();
    a.synced();
    assert_eq!((a.days().len(), a.days()[2].0.as_str()), (3, "2026-05-03"));
}

#[test]
fn a_deleted_account_stays_deleted_after_a_restore() {
    let (person, mut a, lost, _r) = two();
    a.store().set_mood(day(1), Mood::A, 1).unwrap();
    a.synced();
    a.cloud
        .call("vault_revoke", json!({ "device_id": lost.ring.device.id }))
        .unwrap();
    a.synced();
    assert_eq!(
        a.cloud.call("vault_delete_account", json!({})).unwrap()["deleted"],
        true
    );
    let kept = ledger(&[&person]);
    assert_eq!(
        kept.matches("\"what\"").count(),
        1,
        "nothing is kept but that it was deleted: {kept}"
    );
    // The backup's own user row, as it would come back.
    let columns = db(
        "select string_agg(column_name, ',') from information_schema.columns where table_schema = 'auth' and table_name = 'users' and column_name = 'pass'",
    );
    let extra = if columns.is_empty() {
        ("", "")
    } else {
        (", pass", ", 'x'")
    };
    db(&format!(
        "insert into auth.users (id, email{}) values ('{}', '{}'{})",
        extra.0, person.id, person.email, extra.1
    ));
    db(&format!(
        "insert into vault_private.accounts (owner) values ('{}') on conflict do nothing",
        person.id
    ));
    let said = db(&format!("select vault_private.replay($kept${kept}$kept$)"));
    assert_eq!(serde_json::from_str::<Value>(&said).unwrap()["deleted"], 1);
    assert_eq!(
        one("select count(*) from auth.users where id = '$'", &person),
        "0"
    );
}

#[test]
fn a_clear_made_with_no_signal_stays_a_clear_after_the_key_changed() {
    let (person, mut a, mut b, recovery) = two();
    for n in 1..=3 {
        a.store().set_mood(day(n), Mood::A, i64::from(n)).unwrap();
    }
    a.synced();
    b.synced();
    a.store().clear_all().unwrap();
    let lost = Phone::recovered(&person, &recovery);
    b.cloud
        .call("vault_revoke", json!({ "device_id": lost.ring.device.id }))
        .unwrap();
    b.store().set_mood(day(9), Mood::B, 9).unwrap();
    b.synced();
    a.synced();
    b.synced();
    assert_eq!((a.days(), b.days(), person.changes()), (vec![], vec![], 0));
    // Only the day this phone had never seen is kept for the person to decide on.
    let held: Vec<Vec<u8>> = a
        .account
        .held()
        .unwrap()
        .into_iter()
        .flat_map(|h| h.contents)
        .collect();
    assert_eq!(held.len(), 1);
    assert!(String::from_utf8_lossy(&held[0]).contains("2026-05-09"));
}

#[test]
fn a_clear_on_a_phone_that_never_saw_the_account_is_of_that_phone() {
    let (person, mut a, mut b, _r) = two();
    a.store().set_mood(day(1), Mood::A, 1).unwrap();
    a.synced();
    b.store().set_mood(day(2), Mood::B, 2).unwrap();
    b.store().clear_all().unwrap();
    b.synced();
    a.synced();
    assert_eq!(
        (a.days(), b.days()),
        (vec![row(1, "A", "")], vec![row(1, "A", "")])
    );
    assert_eq!(
        one(
            "select count(*) from vault_private.steps where owner = '$'",
            &person
        ),
        "0"
    );
}

#[test]
fn a_clear_meets_a_new_key_made_at_the_same_moment() {
    /// Another phone makes a new key after this one read and before its clear arrives.
    struct Between<'a>(&'a mut Http, Option<Box<dyn FnOnce() + 'a>>);
    impl Cloud for Between<'_> {
        fn call(&mut self, function: &str, arguments: Value) -> Result<Value, CloudError> {
            if function == "vault_reset"
                && let Some(act) = self.1.take()
            {
                act();
            }
            self.0.call(function, arguments)
        }
    }
    let (person, mut a, mut b, recovery) = two();
    a.store().set_mood(day(1), Mood::A, 1).unwrap();
    a.synced();
    b.synced();
    let lost = Phone::recovered(&person, &recovery);
    a.store().clear_all().unwrap();
    let mut cloud = Between(
        &mut a.cloud,
        Some(Box::new(|| {
            b.cloud
                .call("vault_revoke", json!({ "device_id": lost.ring.device.id }))
                .unwrap();
            b.synced();
        })),
    );
    let done = a.account.sync(&mut cloud, &mut a.ring);
    drop(cloud);
    assert!(done.unwrap().everything());
    b.synced();
    assert_eq!(
        (a.days(), b.days(), a.account.held().unwrap().len()),
        (vec![], vec![], 0)
    );
}

/// What the server itself holds a rewrite to, asked without this client's care.
#[test]
fn the_server_takes_no_rewrite_that_is_cut_unread_or_under_a_key_that_is_out() {
    let (person, mut a, lost, _r) = two();
    a.store().set_mood(day(1), Mood::A, 1).unwrap();
    a.synced();
    let (log, draft) = (one(LOG, &person), a.ring.device.id.clone());
    let page = json!([{ "id": "a".repeat(64), "sealed": true, "body": "1:00" }]);
    let ask = |seen: i64, many: i64| {
        json!({ "generation": 1, "seen": seen, "next": 2, "step_id": "b".repeat(64), "draft_id": draft, "many": many,
            "proof": "c".repeat(64), "terms": "x", "key": null, "lost": null })
    };
    let drafted = json!({ "generation": 1, "draft_id": draft, "first": 1, "changes": page });
    db("update vault_private.settings set max_bytes = 3");
    let full = a.cloud.call("vault_draft", drafted.clone());
    db("update vault_private.settings set max_bytes = 52428800");
    assert_eq!(full.unwrap_err(), CloudError::Full);
    let open = json!({ "generation": 1, "draft_id": draft, "first": 1,
        "changes": [{ "id": "a".repeat(64), "sealed": false, "body": "1:a day" }] });
    assert!(matches!(
        a.cloud.call("vault_draft", open),
        Err(CloudError::Refused(_))
    ));
    assert_eq!(a.cloud.call("vault_draft", drafted).unwrap()["stale"], false);
    assert_eq!(a.cloud.call("vault_rewrite", ask(0, 1)).unwrap()["behind"], true);
    for many in [0, 2] {
        assert!(a.cloud.call("vault_rewrite", ask(1, many)).is_err());
    }
    a.cloud
        .call("vault_revoke", json!({ "device_id": lost.ring.device.id }))
        .unwrap();
    assert!(a.cloud.call("vault_rewrite", ask(1, 1)).is_err());
    assert_eq!(one(LOG, &person), log);
    a.synced();
}

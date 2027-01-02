//! Whole journeys, through the client's own requests, against a server running the real schema.
#![allow(clippy::unwrap_used, clippy::expect_used, clippy::panic)]

mod people;

use std::fs;

use kairo_cloud::items_of;
use kairo_core::{Day, Mood, Store};
use people::*;
use serde_json::{Value, json};
use tempfile::TempDir;
use vault::{
    Cloud, CloudError, Device, Http, Joined, KeyError, NewKeys, SyncError, approve, join, spoken_code,
};

#[test]
fn a_lost_phone() {
    let (person, session) = Person::new();
    let (mut old, recovery) = Phone::first(&person, session);
    old.store().set_mood(day(1), Mood::A, 1_000).unwrap();
    old.store()
        .set_note(day(1), "walked by the harbour", 1_001)
        .unwrap();
    old.store().set_mood(day(2), Mood::D, 2_000).unwrap();
    old.store().set_mood(day(3), Mood::C, 3_000).unwrap();
    old.store().delete_day(day(3), 3_500).unwrap();
    old.synced();
    // Written with no signal, minutes before the phone is lost. It says so.
    old.store().set_mood(day(4), Mood::F, 4_000).unwrap();
    assert_eq!(old.account.waiting().unwrap(), 1);
    drop(old);

    // Signed in and not unlocked: locked, and never an empty journal that looks like the real one.
    let mut new = Phone::locked(&person);
    assert!(matches!(new.sync(), Err(SyncError::Locked)));
    let made_up = NewKeys::make(person.scope()).unwrap();
    let said = made_up.recovery_key().to_owned();
    assert_eq!(
        made_up
            .set_up(&mut new.cloud, &mut new.ring, &said, "")
            .unwrap_err(),
        KeyError::AlreadySetUp
    );

    // The recovery key alone.
    let mut new = Phone::recovered(&person, &recovery);
    new.synced();
    assert_eq!(
        new.days(),
        [row(1, "A", "walked by the harbour"), row(2, "D", "")]
    );

    // Another key opens nothing.
    let wrong = NewKeys::make(person.scope()).unwrap();
    let mut other = Phone::locked(&person);
    assert_eq!(
        other.recovers(wrong.recovery_key()).unwrap_err(),
        KeyError::WrongRecoveryKey
    );
}

#[test]
fn a_trusted_device_lets_another_in() {
    let (person, session) = Person::new();
    let (mut first, _) = Phone::first(&person, session);
    first.store().set_mood(day(1), Mood::B, 1).unwrap();
    first.synced();
    let mut second = Phone::locked(&person);
    let seen = first.cloud.call("vault_devices", json!({})).unwrap();
    let asking = seen
        .as_array()
        .unwrap()
        .iter()
        .find(|d| d["waiting"] == true && d["device_id"] == second.ring.device.id)
        .unwrap();
    let shown = asking["public_key"].as_str().unwrap();
    assert_eq!(spoken_code(shown), spoken_code(&second.ring.device.public_key()));
    // A key swapped after the person looked is not approved.
    let swapped = Device::make().unwrap().public_key();
    let key = first.key();
    assert_eq!(
        approve(&mut first.cloud, &key, &second.ring.device.id, &swapped).unwrap(),
        None
    );
    let code = approve(&mut first.cloud, &key, &second.ring.device.id, shown)
        .unwrap()
        .unwrap();
    let mut offered = || match second.joins().unwrap() {
        Joined::Offered(offer) => offer,
        other => panic!("{other:?}"),
    };
    let (once, again) = (offered(), offered());
    let wrong = spoken_code(&swapped);
    let refused = once.accept(&mut second.cloud, &mut second.ring, &wrong);
    assert_eq!(refused.unwrap_err(), KeyError::WrongCode);
    again
        .accept(&mut second.cloud, &mut second.ring, &code.to_lowercase())
        .unwrap();
    second.synced();
    assert_eq!(second.days(), first.days());
    assert_eq!(second.days().len(), 1);
}

#[test]
fn the_server_holds_nothing_a_person_wrote() {
    let (person, session) = Person::new();
    let (mut phone, recovery) = Phone::first(&person, session);
    phone
        .store()
        .set_mood(day(9), Mood::APlus, 1_798_000_000_123)
        .unwrap();
    phone
        .store()
        .set_note(day(9), "the zebra sentence", 1_798_000_000_456)
        .unwrap();
    phone.synced();
    let held = db("select coalesce(string_agg(t, ' '), '') from (
        select row_to_json(c)::text t from vault_private.changes c union all select row_to_json(k)::text from vault_private.keys k
        union all select row_to_json(d)::text from vault_private.devices d union all select row_to_json(a)::text from vault_private.accounts a) x");
    assert!(held.contains(&person.id) && person.changes() == 1);
    let hex = |s: &str| s.bytes().map(|b| format!("{b:02x}")).collect::<String>();
    let secret = phone.key().to_keychain();
    let secret: String = secret.iter().map(|b| format!("{b:02x}")).collect();
    for private in [
        "zebra",
        "2026-05-09",
        "A+",
        "1798000000123",
        "1798000000456",
        recovery.as_str(),
        secret.as_str(),
    ] {
        // Two bytes of random sealed text match any two letters by chance, so those are looked for as text.
        let as_hex = private.len() > 4 && held.contains(&hex(private));
        assert!(
            !held.contains(private) && !as_hex,
            "the server can read {private}"
        );
    }
}

#[test]
fn edits_made_apart_all_stand_and_a_removed_day_stays_removed() {
    let (person, session) = Person::new();
    let (mut a, recovery) = Phone::first(&person, session);
    for n in 1..=3 {
        a.store().set_mood(day(n), Mood::B, 100 + i64::from(n)).unwrap();
    }
    a.synced();
    let mut b = Phone::recovered(&person, &recovery);
    b.synced();
    a.store().set_mood(day(1), Mood::F, 500).unwrap();
    b.store().set_note(day(1), "from the other phone", 400).unwrap();
    a.store().delete_day(day(2), 600).unwrap();
    b.store().set_mood(day(4), Mood::A, 450).unwrap();
    b.synced();
    a.synced();
    b.synced();
    let want = [
        row(1, "F", "from the other phone"),
        row(3, "B", ""),
        row(4, "A", ""),
    ];
    assert_eq!(a.days(), want);
    assert_eq!(b.days(), want);
}

/// Loses the nth request before it arrives, or its answer after the server did what was asked.
struct Loses<'a> {
    cloud: &'a mut Http,
    left: usize,
    after: bool,
}

impl Cloud for Loses<'_> {
    fn call(&mut self, function: &str, arguments: Value) -> Result<Value, CloudError> {
        if self.left != 0 {
            self.left -= 1;
            return self.cloud.call(function, arguments);
        }
        if self.after {
            self.cloud.call(function, arguments)?;
        }
        Err(CloudError::NoAnswer)
    }
}

#[test]
fn any_request_lost_on_the_way_there_or_back_changes_nothing_in_the_end() {
    let mut lost = 0;
    for after in [false, true] {
        for nth in 0.. {
            let (person, session) = Person::new();
            let (mut a, recovery) = Phone::first(&person, session);
            a.store().set_mood(day(1), Mood::B, 1).unwrap();
            a.synced();
            a.store().clear_all().unwrap();
            for n in 2..=4 {
                a.store().set_mood(day(n), Mood::A, 10).unwrap();
            }
            let mut cloud = Loses {
                cloud: &mut a.cloud,
                left: nth,
                after,
            };
            let cut = a.account.sync(&mut cloud, &mut a.ring);
            if cut.is_ok() {
                assert!(nth >= 3, "a clear, a read and a write are three requests");
                break;
            }
            lost += 1;
            // Nothing waits only when the server truly has all three, by its own count.
            let waits = a.account.waiting().unwrap();
            assert!(
                waits > 0 || person.changes() == 3,
                "nothing waits and the server lacks something"
            );
            // Written before trying again, which must not clear it.
            a.store().set_mood(day(5), Mood::C, 20).unwrap();
            a.close_and_open();
            a.synced();
            let want = [row(2, "A", ""), row(3, "A", ""), row(4, "A", ""), row(5, "C", "")];
            assert_eq!(a.days(), want);
            assert_eq!(person.changes(), 4, "request {nth} was counted twice");
            let mut b = Phone::recovered(&person, &recovery);
            b.synced();
            assert_eq!(b.days(), want);
        }
    }
    assert!(lost >= 6);
}

#[test]
fn a_cleared_account_stays_cleared_and_later_days_stay() {
    let (person, session) = Person::new();
    let (mut a, recovery) = Phone::first(&person, session);
    for n in 1..=3 {
        a.store().set_mood(day(n), Mood::D, i64::from(n)).unwrap();
    }
    a.synced();
    // A second phone that has all of it and then something nobody else saw, and a phone brought back
    // from a backup made before the clear.
    let mut stale = Phone::recovered(&person, &recovery);
    stale.synced();
    stale.store().set_mood(day(7), Mood::A, 50).unwrap();
    let mut backup = Phone::recovered(&person, &recovery);
    copy(a.home.path(), backup.home.path());

    a.store().clear_all().unwrap();
    assert_eq!(
        a.account.waiting().unwrap(),
        1,
        "a clear not told of yet is waiting"
    );
    let mut lossy = Loses {
        cloud: &mut a.cloud,
        left: 0,
        after: true,
    };
    assert!(a.account.sync(&mut lossy, &mut a.ring).is_err());
    a.store().set_mood(day(8), Mood::B, 60).unwrap();
    for _ in 0..2 {
        a.close_and_open();
        a.synced();
        assert_eq!(a.days(), [row(8, "B", "")]);
    }

    let done = stale.sync().unwrap();
    assert_eq!(done.set_aside, 1);
    assert_eq!(
        stale.days(),
        [row(8, "B", "")],
        "the cleared days must not come back"
    );
    let held = stale.account.held().unwrap();
    assert_eq!(held.len(), 1);
    backup.close_and_open();
    backup.synced();
    assert_eq!(backup.days(), [row(8, "B", "")]);
    a.synced();
    assert_eq!(a.days(), [row(8, "B", "")]);

    // An upload that was on its way since before the clear.
    let late =
        json!({ "generation": 1, "changes": [{ "id": "a".repeat(64), "sealed": true, "body": "1:00" }] });
    assert_eq!(stale.cloud.call("vault_push", late).unwrap()["stale"], true);
    assert_eq!(person.changes(), 1);

    // The one unsent day goes back only when the person says so.
    stale.account.put_back(&held[0]).unwrap();
    stale.synced();
    a.synced();
    assert_eq!(a.days(), [row(7, "A", ""), row(8, "B", "")]);
    assert_eq!(stale.account.held().unwrap(), []);
}

#[test]
fn two_people_on_one_phone_see_nothing_of_each_other() {
    let (anna, session) = Person::new();
    let (mut a, _) = Phone::first(&anna, session);
    a.store().set_mood(day(1), Mood::A, 1).unwrap();
    a.store().set_note(day(1), "anna only", 2).unwrap();
    a.synced();
    a.store().set_mood(day(2), Mood::A, 3).unwrap();

    let (ben, session) = Person::new();
    let (mut b, _) = Phone::first(&ben, session);
    // Ben on Anna's phone: his own folder, beside hers.
    b.account = open(a.home.path(), &ben.scope());
    assert_eq!(
        b.account.waiting().unwrap(),
        0,
        "Anna's unsent day is not Ben's to send"
    );
    b.synced();
    assert_eq!(b.days(), []);

    // Anna's sync, late, over Ben's sign in: her key is not on his account, and nothing of hers goes up.
    assert!(matches!(
        b.account.sync(&mut b.cloud, &mut a.ring),
        Err(SyncError::Key(KeyError::KeyChanged))
    ));
    let before = ben.changes();
    let own = a.key().id();
    let held = join(&mut b.cloud, &anna.scope(), &mut a.ring);
    assert!(matches!(held.unwrap(), Joined::Locked { .. }));
    assert_eq!(a.key().id(), own);
    assert_eq!(ben.changes(), before);

    a.synced();
    assert_eq!((anna.changes(), ben.changes()), (2, 0));
}

#[test]
fn every_door_is_shut_to_everyone_else() {
    let (anna, session) = Person::new();
    let (mut a, _) = Phone::first(&anna, session);
    a.store().set_mood(day(1), Mood::A, 1).unwrap();
    a.synced();
    let (ben, mut bens) = Person::new();
    let mut bens_ring = ring();
    let old = db(&format!(
        "insert into vault_private.olds (owner, generation, cleared) values ('{0}', 1, false) returning old_id",
        anna.id
    ));
    db(&format!(
        "insert into vault_private.old_changes values ('{}', '{old}', 1, 'x', true, 'x')",
        anna.id
    ));
    let whole = || {
        db(&format!(
            "select md5(coalesce(string_agg(t, '' order by t), '')) from (select row_to_json(c)::text t from vault_private.changes c where owner = '{0}'
             union all select row_to_json(c)::text from vault_private.accounts c where owner = '{0}'
             union all select row_to_json(c)::text from vault_private.keys c where owner = '{0}'
             union all select row_to_json(c)::text from vault_private.olds c where owner = '{0}'
             union all select row_to_json(c)::text from vault_private.old_changes c where owner = '{0}'
             union all select row_to_json(c)::text from vault_private.devices c where owner = '{0}') x",
            anna.id
        ))
    };
    let before = whole();

    let calls = |theirs: &str| {
        vec![
            (
                "vault_join",
                json!({ "device_id": theirs, "public_key": a.ring.device.public_key(), "word": "x" }),
            ),
            (
                "vault_set_keys",
                json!({ "key_id": "0".repeat(32), "recovery": "x", "card": "x", "proof_hash": "0".repeat(64), "paper_hash": "0".repeat(64), "terms": "x" }),
            ),
            (
                "vault_prove",
                json!({ "proof": "0".repeat(64), "member": "0".repeat(64), "paper": "x" }),
            ),
            ("vault_card", json!({})),
            ("vault_keep_account", json!({})),
            (
                "vault_draft",
                json!({ "generation": 1, "draft_id": theirs, "first": 1, "changes": [] }),
            ),
            (
                "vault_rewrite",
                json!({ "generation": 1, "seen": 0, "next": 2, "step_id": "1".repeat(64), "draft_id": theirs, "many": 0,
                    "proof": "0".repeat(64), "terms": "x", "key": null, "lost": null }),
            ),
            ("vault_devices", json!({})),
            (
                "vault_approve",
                json!({ "device_id": theirs, "public_key": a.ring.device.public_key(), "sealed_key": "x", "key_id": a.key().id() }),
            ),
            ("vault_revoke", json!({ "device_id": theirs })),
            (
                "vault_push",
                json!({ "generation": 1, "changes": [{ "id": "0".repeat(64), "sealed": true, "body": "1:00" }] }),
            ),
            (
                "vault_pull",
                json!({ "generation": 1, "step": "", "after": 0, "most": 10 }),
            ),
            (
                "vault_reset",
                json!({ "generation": 1, "reset_id": "0".repeat(64), "seen": 0, "proof": "0".repeat(64), "terms": "x" }),
            ),
            ("vault_olds", json!({})),
            ("vault_old", json!({ "old_id": old, "after": 0, "most": 10 })),
            ("vault_old_done", json!({ "old_id": old })),
            ("vault_delete_account", json!({})),
        ]
    };
    let served = db("select string_agg(proname, ',' order by proname) from pg_proc p join pg_namespace n on n.oid = pronamespace
                     where nspname = 'public' and has_function_privilege('authenticated', p.oid, 'execute') and proname like 'vault%'");
    let to_all = db("select count(*) from pg_proc p join pg_namespace n on n.oid = pronamespace
                     where proname like 'vault%' and has_function_privilege('anon', p.oid, 'execute') or nspname = 'vault_private'
                       and (has_function_privilege('anon', p.oid, 'execute') or has_function_privilege('authenticated', p.oid, 'execute'))");
    assert_eq!(
        to_all, "0",
        "a function open to someone who has not signed in, or an inner one open at all"
    );
    let mut tried: Vec<_> = calls(&a.ring.device.id).into_iter().map(|c| c.0).collect();
    tried.sort_unstable();
    assert_eq!(served, tried.join(","), "a function nobody tries here");

    let forged = {
        // A real token with its claims changed to Anna's and the old signature kept.
        let token = bens.cloud.token.clone().unwrap();
        token
            .split('.')
            .enumerate()
            .map(|(i, p)| {
                if i == 2 {
                    p.chars().rev().collect()
                } else {
                    p.to_owned()
                }
            })
            .collect::<Vec<_>>()
            .join(".")
    };
    for (who, token) in [("nobody", None), ("forged", Some(forged))] {
        let mut cloud = Http::new(&env("LAB_URL"), &env("LAB_API_KEY"), token);
        for (name, body) in calls(&a.ring.device.id) {
            assert!(cloud.call(name, body).is_err(), "{who} may call {name}");
        }
    }
    // Ben before he has a device: only joining, deleting his own account, works.
    for (name, body) in calls(&a.ring.device.id)
        .into_iter()
        .filter(|c| !matches!(c.0, "vault_join" | "vault_delete_account"))
    {
        assert_eq!(
            bens.cloud.call(name, body).unwrap_err(),
            CloudError::NotAllowed,
            "{name}"
        );
    }
    // Ben with one, reaching for Anna's.
    let new = NewKeys::make(ben.scope()).unwrap();
    let typed = new.recovery_key().to_owned();
    join(&mut bens.cloud, &ben.scope(), &mut bens_ring).unwrap();
    new.set_up(&mut bens.cloud, &mut bens_ring, &typed, "").unwrap();
    for (name, body) in calls(&a.ring.device.id) {
        let said = bens.cloud.call(name, body);
        if let Ok(said) = said {
            assert!(!said.to_string().contains(&anna.id));
            if name == "vault_pull" {
                assert_eq!(said["changes"].as_array().unwrap().len(), 1, "his own only");
            }
        }
    }
    // The tables themselves, by name.
    for table in [
        "changes",
        "accounts",
        "devices",
        "keys",
        "steps",
        "step_keys",
        "drafts",
        "settings",
        "ledger",
    ] {
        for path in [
            format!("/rest/v1/{table}"),
            format!("/rest/v1/vault_private.{table}"),
        ] {
            let (status, _) = a.cloud.post(&path, &json!({})).unwrap();
            assert!(status >= 400, "{path} answered {status}");
        }
        let may = db(&format!(
            "select has_table_privilege('authenticated', 'vault_private.{table}', 'select,insert,update,delete') or has_table_privilege('anon', 'vault_private.{table}', 'select,insert,update,delete')"
        ));
        assert_eq!(may, "f", "{table}");
    }
    assert_eq!(whole(), before, "something of Anna's changed");
}

#[test]
fn a_revoked_phone_is_out_at_once_and_cannot_return_under_another_name() {
    let (person, session) = Person::new();
    let (mut a, recovery) = Phone::first(&person, session);
    a.store().set_mood(day(1), Mood::A, 1).unwrap();
    a.synced();
    let mut lost = Phone::recovered(&person, &recovery);
    lost.synced();
    let mut signed_out = Phone::recovered(&person, &recovery);

    a.cloud
        .call("vault_revoke", json!({ "device_id": lost.ring.device.id }))
        .unwrap();
    a.store().set_mood(day(2), Mood::A, 2).unwrap();
    a.synced();
    lost.store().set_mood(day(3), Mood::F, 3).unwrap();
    assert!(matches!(
        lost.sync(),
        Err(SyncError::Cloud(CloudError::NotAllowed))
    ));
    assert_eq!(lost.account.waiting().unwrap(), 1, "its own work is still on it");
    assert_eq!(lost.joins().unwrap_err(), KeyError::Cloud(CloudError::NotAllowed));
    let other = join(&mut lost.cloud, &person.scope(), &mut ring());
    assert_eq!(other.unwrap_err(), KeyError::Cloud(CloudError::NotAllowed));
    assert_eq!(
        lost.cloud.call("vault_delete_account", json!({})).unwrap_err(),
        CloudError::NotAllowed
    );

    // Signed out: the token has most of an hour left and opens nothing.
    assert!(
        signed_out
            .cloud
            .call(
                "vault_pull",
                json!({ "generation": 1, "step": "", "after": 0, "most": 1 })
            )
            .is_ok()
    );
    let (status, _) = signed_out.cloud.post("/auth/v1/logout", &json!({})).unwrap();
    assert!(status < 300);
    assert_eq!(
        signed_out
            .cloud
            .call(
                "vault_pull",
                json!({ "generation": 1, "step": "", "after": 0, "most": 1 })
            )
            .unwrap_err(),
        CloudError::SignedOut
    );
}

#[test]
fn a_deleted_account_is_gone_and_the_same_email_starts_clean() {
    let (person, session) = Person::new();
    let refresh = session.refresh.clone();
    let (mut a, _) = Phone::first(&person, session);
    a.store().set_mood(day(1), Mood::A, 1).unwrap();
    a.synced();
    // A token fresh from a refresh, on a sign in from an hour ago.
    if db("select to_regclass('auth.mfa_amr_claims') is not null") == "t" {
        db(&format!(
            "update auth.mfa_amr_claims set created_at = now() - interval '1 hour', updated_at = now() - interval '1 hour' where session_id in (select id from auth.sessions where user_id = '{}')",
            person.id
        ));
    } else {
        db(&format!(
            "update auth.sessions set signed_in = signed_in - 3600 where user_id = '{}'",
            person.id
        ));
    }
    let (status, said) = ask(
        "/auth/v1/token?grant_type=refresh_token",
        json!({ "refresh_token": refresh }),
    );
    assert_eq!(status, 200, "{said}");
    let mut old = session_of(&said);
    assert_eq!(
        old.call("vault_delete_account", json!({})).unwrap_err(),
        CloudError::SignedOut
    );
    assert_eq!(person.changes(), 1);

    a.cloud = person.sign_in().cloud;
    a.joins().unwrap();
    assert_eq!(
        a.cloud.call("vault_delete_account", json!({})).unwrap()["deleted"],
        true
    );
    for table in [
        "accounts",
        "devices",
        "keys",
        "changes",
        "steps",
        "step_keys",
        "drafts",
    ] {
        assert_eq!(
            db(&format!(
                "select count(*) from vault_private.{table} where owner = '{}'",
                person.id
            )),
            "0",
            "{table}"
        );
    }
    assert_eq!(
        db(&format!(
            "select count(*) from auth.users where id = '{}'",
            person.id
        )),
        "0"
    );
    assert_eq!(
        db(&format!(
            "select string_agg(what, ',') from vault_private.ledger where owner = '{}'",
            person.id
        )),
        "delete"
    );
    a.store().set_mood(day(2), Mood::A, 2).unwrap();
    assert!(matches!(a.sync(), Err(SyncError::Cloud(CloudError::SignedOut))));
    assert_eq!(a.days().len(), 2, "what is on the phone stays on the phone");

    let (fresh, session) = Person::with_email(&person.email);
    assert_ne!(fresh.id, person.id);
    let (mut b, _) = Phone::first(&fresh, session);
    b.synced();
    assert_eq!(b.days(), []);
}

#[test]
fn a_phone_with_the_key_never_takes_a_server_without_it_for_a_new_account() {
    let (person, session) = Person::new();
    let (mut a, own) = Phone::first(&person, session);
    db(&format!(
        "delete from vault_private.keys where owner = '{}'",
        person.id
    ));
    for key_there in [false, true] {
        if key_there {
            let new = NewKeys::make(person.scope()).unwrap();
            let typed = new.recovery_key().to_owned();
            // Another key set, put there under a session of this account.
            let _ = new.set_up(&mut a.cloud, &mut ring(), &typed, "");
        }
        // Never "a new account", which would have it make keys. With another key there it asks for the
        // recovery key, and this person's does not open what someone else put there.
        match a.joins() {
            Err(KeyError::KeyChanged) => assert!(!key_there),
            Ok(Joined::Locked { .. }) => {
                assert!(key_there);
                assert_eq!(a.recovers(&own).unwrap_err(), KeyError::WrongRecoveryKey);
            }
            other => panic!("{other:?}"),
        }
        assert!(a.sync().is_err());
    }
}

#[test]
fn two_phones_setting_up_at_once_end_with_one_key() {
    for _ in 0..10 {
        let (person, _) = Person::new();
        let made: Vec<bool> = std::thread::scope(|s| {
            let phones: Vec<_> = (0..4)
                .map(|_| {
                    s.spawn(|| {
                        let mut session = person.sign_in();
                        let mut ring = ring();
                        join(&mut session.cloud, &person.scope(), &mut ring).unwrap();
                        let new = NewKeys::make(person.scope()).unwrap();
                        let typed = new.recovery_key().to_owned();
                        match new.set_up(&mut session.cloud, &mut ring, &typed, "") {
                            Ok(_) => true,
                            Err(KeyError::AlreadySetUp) => false,
                            Err(other) => panic!("{other}"),
                        }
                    })
                })
                .collect();
            phones.into_iter().map(|p| p.join().unwrap()).collect()
        });
        assert_eq!(made.iter().filter(|ok| **ok).count(), 1);
    }
}

#[test]
fn a_reader_among_many_writers_misses_nothing() {
    let (person, session) = Person::new();
    let (first, recovery) = Phone::first(&person, session);
    drop(first);
    let mut phones: Vec<Phone> = (0..5).map(|_| Phone::recovered(&person, &recovery)).collect();
    std::thread::scope(|s| {
        for (who, phone) in phones.iter_mut().enumerate() {
            s.spawn(move || {
                for n in 0..25u32 {
                    let on = Day::from_ymd(2020 + who as i32, 1 + n / 25, 1 + n % 25).unwrap();
                    phone.store().set_mood(on, Mood::B, i64::from(n) + 1).unwrap();
                    phone.sync().unwrap();
                }
            });
        }
    });
    for phone in &mut phones {
        phone.synced();
    }
    assert_eq!(person.changes(), 125);
    let want = phones[0].days();
    assert_eq!(want.len(), 125);
    assert!(phones.iter().all(|p| p.days() == want));
}

#[test]
fn a_damaged_or_unsealed_record_is_counted_and_the_rest_arrives() {
    let (person, session) = Person::new();
    let (mut a, recovery) = Phone::first(&person, session);
    for n in 1..=4 {
        a.store().set_mood(day(n), Mood::B, i64::from(n)).unwrap();
    }
    a.synced();
    let id = &person.id;
    db(&format!(
        "update vault_private.changes set body = overlay(body placing 'f0f0' from 60) where owner = '{id}' and seq = 2"
    ));
    // Someone who can write to the database plants a day of their own.
    let planted = r#"1:{"day":"2026-05-20","grade":["F",9,9],"note":null,"removed":0}"#;
    db(&format!(
        "update vault_private.changes set sealed = false, body = '{planted}' where owner = '{id}' and seq = 3"
    ));
    let mut b = Phone::recovered(&person, &recovery);
    let done = b.sync().unwrap();
    assert_eq!((done.damaged, done.everything(), b.days().len()), (2, false, 2));
    assert!(b.days().iter().all(|d| d.0 != "2026-05-20"));
    // The server refuses one that is not sealed from anyone, whatever the app says.
    let open =
        json!({ "generation": 1, "changes": [{ "id": "1".repeat(64), "sealed": false, "body": planted }] });
    assert!(matches!(
        a.cloud.call("vault_push", open),
        Err(CloudError::Refused(_))
    ));
    assert_eq!(person.changes(), 4);
}

#[test]
fn a_full_account_keeps_the_work_here_and_goes_on_when_there_is_room() {
    let (person, session) = Person::new();
    let (mut a, _) = Phone::first(&person, session);
    db("update vault_private.settings set max_bytes = 100");
    a.store().set_mood(day(1), Mood::A, 1).unwrap();
    let full = a.sync();
    let kept = person.changes();
    db("update vault_private.settings set max_bytes = 52428800");
    assert!(matches!(full, Err(SyncError::Cloud(CloudError::Full))));
    assert_eq!((kept, a.account.waiting().unwrap(), a.days().len()), (0, 1, 1));
    a.synced();
    assert_eq!(person.changes(), 1);
}

#[test]
fn a_server_brought_back_from_a_backup_is_filled_in_again() {
    let (person, session) = Person::new();
    let (mut a, recovery) = Phone::first(&person, session);
    for n in 1..=5 {
        a.store().set_mood(day(n), Mood::B, i64::from(n)).unwrap();
        a.synced();
    }
    let id = &person.id;
    db(&format!(
        "delete from vault_private.changes where owner = '{id}' and seq > 2; update vault_private.accounts set head = 2 where owner = '{id}'"
    ));
    a.synced();
    let mut b = Phone::recovered(&person, &recovery);
    b.synced();
    assert_eq!(b.days(), a.days());
    assert_eq!(b.days().len(), 5);
}

#[test]
fn days_from_before_the_account_come_along_and_the_old_store_is_only_read() {
    let before = TempDir::new().unwrap();
    let file = before.path().join("kairo.db");
    let mut local = Store::open(&file).unwrap();
    local.set_mood(day(1), Mood::A, 1).unwrap();
    local.set_note(day(1), "from before", 2).unwrap();
    let (person, session) = Person::new();
    let (mut a, recovery) = Phone::first(&person, session);
    let items = items_of(&local, true).unwrap();
    a.account.bring_in(&items).unwrap();
    a.account.bring_in(&items).unwrap();
    a.synced();
    let mut b = Phone::recovered(&person, &recovery);
    b.synced();
    assert_eq!(b.days(), [row(1, "A", "from before")]);
    assert_eq!(person.changes(), 1);
    assert_eq!(local.count().unwrap(), 1);
}

#[test]
fn a_phone_that_goes_away_says_what_it_would_lose() {
    let (person, session) = Person::new();
    let (mut a, _) = Phone::first(&person, session);
    a.store().set_mood(day(1), Mood::A, 1).unwrap();
    let home = a.home;
    assert_eq!(a.account.remove_this_copy(false), Err(1));
    let mut account = open(home.path(), &person.scope());
    assert_eq!(account.product.store.count().unwrap(), 1);
    assert!(account.sync(&mut a.cloud, &mut a.ring).unwrap().everything());
    assert_eq!(account.remove_this_copy(false), Ok(()));
    assert_eq!(fs::read_dir(home.path()).unwrap().count(), 0);
    assert_eq!(person.changes(), 1, "the account keeps its history");
}

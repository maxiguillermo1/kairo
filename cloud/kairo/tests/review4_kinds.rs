//! The fourth independent review, where part of a product is open.
#![allow(
    clippy::unwrap_used,
    clippy::expect_used,
    clippy::panic,
    dead_code,
    unused_imports
)]

mod people;

use std::fs;
use std::path::{Path, PathBuf};

use people::*;
use serde_json::json;
use tempfile::TempDir;
use vault::{
    Account, Cloud, CloudError, Http, Item, Joined, NewKeys, Product, Ring, Scope, SyncError, join, recover,
};

/// Each thing is a file that is never changed, `result …` or `essay …`.
struct Study(PathBuf);

impl Product for Study {
    const ALL_PRIVATE: bool = false;
    fn is_private(content: &[u8]) -> bool {
        content.starts_with(b"essay ")
    }
    fn open(folder: &Path, _: &str) -> Result<Study, String> {
        Ok(Study(folder.to_owned()))
    }
    fn items(&self) -> Result<Vec<Item>, String> {
        let mut all = Vec::new();
        for file in fs::read_dir(&self.0).map_err(|e| e.to_string())?.flatten() {
            let content = fs::read(file.path()).map_err(|e| e.to_string())?;
            all.push(Item {
                key: Self::key_of(&content).unwrap(),
                content,
            });
        }
        all.sort_by(|a, b| a.key.cmp(&b.key));
        Ok(all)
    }
    fn apply(&mut self, contents: &[Vec<u8>], _: &[String]) -> Result<bool, String> {
        for content in contents {
            self.add(std::str::from_utf8(content).unwrap());
        }
        Ok(true)
    }
    fn key_of(content: &[u8]) -> Option<String> {
        let text = std::str::from_utf8(content).ok()?;
        (text.starts_with("essay ") || text.starts_with("result ")).then(|| text.replace(' ', "_"))
    }
    fn clears(&self) -> Result<Vec<String>, String> {
        Ok(Vec::new())
    }
}

impl Study {
    fn add(&self, text: &str) {
        fs::write(self.0.join(text.replace(' ', "_")), text).unwrap();
    }
    fn all(&self) -> Vec<String> {
        self.items()
            .unwrap()
            .into_iter()
            .map(|i| String::from_utf8(i.content).unwrap())
            .collect()
    }
}

struct Student {
    _home: TempDir,
    scope: Scope,
    cloud: Http,
    ring: Ring,
    account: Account<Study>,
}

impl Student {
    fn on_a_new_device(person: &Person) -> (Student, Joined) {
        let (home, mut ring, mut cloud) = (TempDir::new().unwrap(), ring(), person.sign_in().cloud);
        let scope = Scope {
            app: "study".into(),
            person: person.id.clone(),
        };
        let joined = join(&mut cloud, &scope, &mut ring).unwrap();
        let account = Account::open(home.path(), scope.clone()).unwrap();
        (
            Student {
                _home: home,
                scope,
                cloud,
                ring,
                account,
            },
            joined,
        )
    }
    fn sync(&mut self) -> Result<vault::Synced, SyncError> {
        self.account.sync(&mut self.cloud, &mut self.ring)
    }
}

/// The server's rule for this product while the test runs: some of it may come unsealed.
struct Open;
impl Open {
    fn now() -> Open {
        db("update vault_private.settings set sealed_only = false");
        Open
    }
}
impl Drop for Open {
    fn drop(&mut self) {
        db("update vault_private.settings set sealed_only = true");
    }
}

fn back_up(person: &Person) -> Vec<(&'static str, String)> {
    [
        "accounts",
        "devices",
        "keys",
        "changes",
        "steps",
        "step_keys",
        "olds",
        "old_changes",
    ]
    .map(|t| {
        (
            t,
            db(&format!(
                "select coalesce(json_agg(t),'[]') from vault_private.{t} t where owner='{}'",
                person.id
            )),
        )
    })
    .to_vec()
}
fn restore(person: &Person, backup: &[(&'static str, String)]) {
    let id = &person.id;
    let kept = db(&format!(
        "select coalesce(jsonb_agg(l order by n),'[]') from vault_private.ledger l where owner='{id}'"
    ));
    let mut sql = format!(
        "begin; delete from vault_private.accounts where owner='{id}'; delete from vault_private.ledger where owner='{id}';"
    );
    for (t, r) in backup {
        sql += &format!(
            "insert into vault_private.{t} select r.* from json_populate_recordset(null::vault_private.{t}, $r${r}$r$) r;"
        );
    }
    println!(
        "{}",
        db(&(sql + &format!("select vault_private.replay($k${kept}$k$); commit;")))
    );
}

/// Backed up before the student made a key, when there were only open results.
#[test]
fn results_from_before_the_key_come_back_out_of_a_backup() {
    let _open = Open::now();
    let (person, _) = Person::new();
    let (mut mac, _) = Student::on_a_new_device(&person);
    mac.account.product.add("result 1 right");
    mac.sync().unwrap();
    let backup = back_up(&person);
    let new = NewKeys::make(mac.scope.clone()).unwrap();
    let paper = new.recovery_key().to_owned();
    new.set_up(&mut mac.cloud, &mut mac.ring, &paper, "").unwrap();
    mac.sync().unwrap();
    mac.account.agree_to("x").unwrap();
    mac.sync().unwrap();
    drop(mac);
    restore(&person, &backup);
    let (mut pad, joined) = Student::on_a_new_device(&person);
    let Joined::Locked { recovery, key_id } = joined else {
        panic!()
    };
    recover(
        &mut pad.cloud,
        &pad.scope,
        &mut pad.ring,
        &recovery,
        &key_id,
        &paper,
    )
    .unwrap();
    println!("{:?}", pad.sync());
    println!("{:?} {:?}", pad.sync(), pad.account.product.all());
    assert_eq!(pad.account.product.all(), ["result 1 right"]);
}

/// A device that is not unlocked, after a restore: it must not say that all is there.
#[test]
fn a_locked_device_does_not_call_itself_synced_when_results_are_beside_the_history() {
    let _open = Open::now();
    let (person, _) = Person::new();
    let (mut mac, _) = Student::on_a_new_device(&person);
    let new = NewKeys::make(mac.scope.clone()).unwrap();
    let paper = new.recovery_key().to_owned();
    new.set_up(&mut mac.cloud, &mut mac.ring, &paper, "").unwrap();
    mac.account.product.add("result 1 right");
    mac.sync().unwrap();
    let backup = back_up(&person);
    mac.account.agree_to("x").unwrap();
    mac.sync().unwrap();
    drop(mac);
    restore(&person, &backup);
    let (mut pad, _) = Student::on_a_new_device(&person);
    let said = pad.sync().unwrap();
    println!(
        "{said:?} everything {} {:?}",
        said.everything(),
        pad.account.product.all()
    );
    assert!(!pad.account.product.all().is_empty() || !said.everything());
}

/// With no key to show, a device the student uses keeps its say over one that came later, for a month.
#[test]
fn a_device_in_use_is_not_put_out_by_a_newer_one() {
    let _open = Open::now();
    let (person, _) = Person::new();
    let (mut mac, _) = Student::on_a_new_device(&person);
    mac.sync().unwrap();
    let (mut thief, _) = Student::on_a_new_device(&person);
    let id = mac.ring.device.id.clone();
    let back = |which: &str, column: &str, days: i64| {
        db(&format!(
            "update vault_private.devices set {column} = {column} - interval '{days} days' where owner='{}' and device_id {which} '{id}'",
            person.id
        ));
    };
    back("=", "added_at", 50);
    back("<>", "added_at", 9);
    back("=", "seen_at", 20);
    let out = json!({ "device_id": id });
    assert_eq!(
        thief.cloud.call("vault_revoke", out.clone()).unwrap_err(),
        CloudError::NotAllowed
    );
    // A device that was lost does not hold its owner out for good.
    back("=", "seen_at", 11);
    assert_eq!(thief.cloud.call("vault_revoke", out).unwrap()["revoked"], true);
}

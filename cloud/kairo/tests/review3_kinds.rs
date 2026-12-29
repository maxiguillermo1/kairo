//! The third independent review, where part of a product is open.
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
/// Blocker 1, where the account has no key: a password, a week of waiting, and nothing said to anyone.
#[test]
#[ignore = "OPEN, blocks a release: a password and a week, with no key set"]
fn a_password_and_a_silent_week_do_not_delete_at_once() {
    let _open = Open::now();
    let (person, _) = Person::new();
    let (mut mac, _) = Student::on_a_new_device(&person);
    mac.account.product.add("result 1 right");
    mac.sync().unwrap();
    let (thief, _) = Student::on_a_new_device(&person);
    db(&format!(
        "update vault_private.devices set added_at = added_at - interval '8 days' where owner='{}'",
        person.id
    ));
    let warned = mac.sync().unwrap().deleting;
    drop(thief.cloud);
    let mut again = Http::new(&env("LAB_URL"), &env("LAB_API_KEY"), None);
    // Signed in again for the ten-minute rule, on the same device.
    let mut fresh = person.sign_in().cloud;
    let mut r = thief.ring;
    println!("{:?}", join(&mut fresh, &thief.scope, &mut r).map(|_| ()));
    std::mem::swap(&mut again, &mut fresh);
    let said = again.call("vault_delete_account", json!({}));
    println!(
        "warned {warned:?}; delete {said:?}; users left {}",
        db(&format!(
            "select count(*) from auth.users where id='{}'",
            person.id
        ))
    );
    assert_eq!(said.unwrap()["deleted"], false);
}
/// DESIGN 14: a locked device can read and add what is open, after a restore too.
#[test]
#[ignore = "OPEN, blocks a release: after a restore"]
fn a_locked_device_still_adds_results_after_a_restore() {
    let _open = Open::now();
    let (person, _) = Person::new();
    let (mut mac, _) = Student::on_a_new_device(&person);
    let new = NewKeys::make(mac.scope.clone()).unwrap();
    let paper = new.recovery_key().to_owned();
    new.set_up(&mut mac.cloud, &mut mac.ring, &paper, "").unwrap();
    mac.account.product.add("result 1 right");
    mac.sync().unwrap();
    let (mut pad, _) = Student::on_a_new_device(&person);
    pad.sync().unwrap();
    let acc = |t: &str| {
        db(&format!(
            "select coalesce(json_agg(t),'[]') from vault_private.{t} t where owner='{}'",
            person.id
        ))
    };
    let rows: Vec<(&str, String)> = ["accounts", "devices", "keys", "changes", "steps", "step_keys"]
        .map(|t| (t, acc(t)))
        .to_vec();
    mac.account.agree_to("x", 10).unwrap();
    mac.sync().unwrap();
    pad.sync().unwrap();
    let mut sql = format!(
        "begin; delete from vault_private.accounts where owner='{}';",
        person.id
    );
    for (t, r) in rows {
        sql += &format!(
            "insert into vault_private.{t} select r.* from json_populate_recordset(null::vault_private.{t}, $r${r}$r$) r;"
        );
    }
    db(&(sql + "commit;"));
    pad.account.product.add("result 2 wrong");
    let r = pad.sync();
    println!("pad {r:?}; server {}", person.changes());
    assert!(r.is_ok());
}

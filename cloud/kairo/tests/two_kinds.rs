//! A product of which part is private: what comes back with signing in alone, and what does not. This
//! is Course Hub's case (its results, and a student's own words), with a made-up product in its place.
#![allow(clippy::unwrap_used, clippy::expect_used, clippy::panic)]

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

#[test]
fn results_come_back_with_signing_in_and_a_students_words_with_the_key() {
    let _open = Open::now();
    let (person, _) = Person::new();
    // Before there is any key: results travel, and an essay waits and says so.
    let (mut mac, joined) = Student::on_a_new_device(&person);
    assert!(matches!(joined, Joined::New));
    mac.account.product.add("result 1 right");
    mac.account.product.add("essay first draft");
    let done = mac.sync().unwrap();
    assert_eq!((done.sent, done.locked, done.everything()), (1, 1, false));
    assert!(!db("select string_agg(body, ' ') from vault_private.changes").contains("draft"));

    let new = NewKeys::make(mac.scope.clone()).unwrap();
    let paper = new.recovery_key().to_owned();
    new.set_up(&mut mac.cloud, &mut mac.ring, &paper, "").unwrap();
    assert!(mac.sync().unwrap().everything());
    let held = db(&format!(
        "select string_agg(body, ' ') from vault_private.changes where owner = '{}'",
        person.id
    ));
    assert!(held.contains("result 1 right") && !held.contains("draft"));

    // The night before a final: a clean device and a password.
    let (mut phone, joined) = Student::on_a_new_device(&person);
    let Joined::Locked { recovery, key_id } = joined else {
        panic!()
    };
    let done = phone.sync().unwrap();
    assert_eq!(phone.account.product.all(), ["result 1 right"]);
    assert_eq!(
        (done.locked, done.everything()),
        (1, false),
        "it says that something is still locked"
    );
    phone.account.product.add("result 2 wrong");
    phone.account.product.add("essay on the new phone");
    let done = phone.sync().unwrap();
    assert_eq!((done.sent, done.locked), (1, 2));
    // It can study. It cannot clear, let others in, put devices out, or delete at once.
    for (name, body) in [
        (
            "vault_reset",
            json!({ "generation": 1, "reset_id": "0".repeat(64), "seen": 3, "proof": "0".repeat(64), "terms": "x" }),
        ),
        ("vault_revoke", json!({ "device_id": mac.ring.device.id })),
        ("vault_devices", json!({})),
        ("vault_card", json!({})),
    ] {
        assert_eq!(
            phone.cloud.call(name, body).unwrap_err(),
            CloudError::NotAllowed,
            "{name}"
        );
    }
    assert_eq!(
        phone.cloud.call("vault_delete_account", json!({})).unwrap()["deleted"],
        false
    );
    mac.cloud.call("vault_keep_account", json!({})).unwrap();

    recover(
        &mut phone.cloud,
        &phone.scope,
        &mut phone.ring,
        &recovery,
        &key_id,
        &paper,
    )
    .unwrap();
    assert!(phone.sync().unwrap().everything());
    assert!(mac.sync().unwrap().everything());
    let all = [
        "essay first draft",
        "essay on the new phone",
        "result 1 right",
        "result 2 wrong",
    ];
    assert_eq!(phone.account.product.all(), all);
    assert_eq!(mac.account.product.all(), all);
}

/// A locked device goes on studying through a change of key it cannot check, and loses nothing by it.
#[test]
fn a_locked_device_stays_of_use_when_the_key_changes() {
    let _open = Open::now();
    let (person, _) = Person::new();
    let (mut mac, _) = Student::on_a_new_device(&person);
    let new = NewKeys::make(mac.scope.clone()).unwrap();
    let paper = new.recovery_key().to_owned();
    new.set_up(&mut mac.cloud, &mut mac.ring, &paper, "").unwrap();
    mac.account.product.add("result 1 right");
    mac.account.product.add("essay one");
    mac.sync().unwrap();
    let (mut phone, _) = Student::on_a_new_device(&person);
    phone.sync().unwrap();
    phone.account.product.add("result 2 wrong");
    let (lost, _) = Student::on_a_new_device(&person);
    mac.cloud
        .call("vault_revoke", json!({ "device_id": lost.ring.device.id }))
        .unwrap();
    mac.sync().unwrap();
    let done = phone.sync().unwrap();
    assert_eq!((done.sent, done.locked), (1, 1));
    assert_eq!(phone.account.product.all(), ["result 1 right", "result 2 wrong"]);
    assert!(mac.sync().unwrap().everything());
    assert_eq!(mac.account.product.all().len(), 3);
}

/// An essay that arrives unsealed was put there by someone else.
#[test]
fn a_students_words_are_never_taken_unsealed() {
    let _open = Open::now();
    let (person, _) = Person::new();
    let (mut mac, _) = Student::on_a_new_device(&person);
    mac.sync().unwrap();
    // As the client itself names an open change: the hash of the generation and the content.
    let name = db("select encode(sha256(int8send(1) || convert_to('essay planted', 'UTF8')), 'hex')");
    let change =
        json!({ "generation": 1, "changes": [{ "id": name, "sealed": false, "body": "1:essay planted" }] });
    mac.cloud.call("vault_push", change).unwrap();
    let done = mac.sync().unwrap();
    assert_eq!((done.damaged, mac.account.product.all().len()), (1, 0));
}

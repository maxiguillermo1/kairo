//! Made-up people, their phones, and the database's own word. `cloud/lab.sh` starts a server first.
#![allow(dead_code, clippy::unwrap_used, clippy::expect_used, clippy::panic)]

use std::fs;
use std::path::Path;
use std::process::Command;
use std::sync::atomic::{AtomicU32, Ordering};

use kairo_cloud::{APP, Days, Notes};
use kairo_core::{Day, Store};
use serde_json::{Value, json};
use tempfile::TempDir;
use vault::{Account, AccountKey, Device, Http, Joined, NewKeys, Scope, SyncError, join, recover};

pub fn env(name: &str) -> String {
    std::env::var(name).unwrap_or_else(|_| panic!("no {name}: run cloud/lab.sh, which starts a server first"))
}

/// The database's own word, as its owner: not through the client or its rules.
pub fn db(sql: &str) -> String {
    let out = Command::new("psql")
        .args([&env("LAB_DB_URL"), "-XAtq", "-v", "ON_ERROR_STOP=1", "-c", sql])
        .output()
        .unwrap();
    assert!(out.status.success(), "{}", String::from_utf8_lossy(&out.stderr));
    String::from_utf8(out.stdout).unwrap().trim().to_owned()
}

pub struct Person {
    pub email: String,
    pub password: String,
    pub id: String,
}

pub struct Session {
    pub cloud: Http,
    pub refresh: String,
}

pub fn ask(path: &str, body: Value) -> (u16, Value) {
    Http::new(&env("LAB_URL"), &env("LAB_API_KEY"), None)
        .post(path, &body)
        .unwrap()
}

pub fn session(said: &Value) -> Session {
    let token = said["access_token"].as_str().expect("a session").to_owned();
    Session {
        cloud: Http::new(&env("LAB_URL"), &env("LAB_API_KEY"), Some(token)),
        refresh: said["refresh_token"].as_str().unwrap().to_owned(),
    }
}

impl Person {
    pub fn new() -> (Person, Session) {
        static N: AtomicU32 = AtomicU32::new(0);
        let n = N.fetch_add(1, Ordering::SeqCst);
        let at = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        Person::with_email(&format!("made-up-{at}-{n}@example.com"))
    }

    pub fn with_email(email: &str) -> (Person, Session) {
        let password = "made-up password 1!".to_owned();
        let (status, said) = ask("/auth/v1/signup", json!({ "email": email, "password": password }));
        assert_eq!(status, 200, "{said}");
        let id = said["user"]["id"].as_str().unwrap().to_owned();
        (
            Person {
                email: email.to_owned(),
                password,
                id,
            },
            session(&said),
        )
    }

    pub fn sign_in(&self) -> Session {
        let (status, said) = ask(
            "/auth/v1/token?grant_type=password",
            json!({ "email": self.email, "password": self.password }),
        );
        assert_eq!(status, 200, "{said}");
        session(&said)
    }

    pub fn scope(&self) -> Scope {
        Scope {
            app: APP.into(),
            person: self.id.clone(),
        }
    }

    pub fn changes(&self) -> i64 {
        db(&format!(
            "select count(*) from vault_private.changes where owner = '{}'",
            self.id
        ))
        .parse()
        .unwrap()
    }
}

pub struct Phone {
    pub home: TempDir,
    pub person: Scope,
    pub cloud: Http,
    pub device: Device,
    pub key: Option<AccountKey>,
    pub account: Account<Days>,
}

pub fn open(home: &Path, person: &Scope) -> Account<Days> {
    Account::open(home, person.clone(), true, Notes(true)).unwrap()
}

impl Phone {
    pub fn first(person: &Person, mut session: Session) -> (Phone, String) {
        let device = Device::make().unwrap();
        assert!(matches!(
            join(&mut session.cloud, &person.scope(), &device, None).unwrap(),
            Joined::New
        ));
        let new = NewKeys::make(person.scope()).unwrap();
        let recovery = new.recovery_key().to_owned();
        let key = new.set_up(&mut session.cloud, &recovery).unwrap();
        (Phone::with(person, session.cloud, device, Some(key)), recovery)
    }

    pub fn with(person: &Person, cloud: Http, device: Device, key: Option<AccountKey>) -> Phone {
        let home = TempDir::new().unwrap();
        let account = open(home.path(), &person.scope());
        Phone {
            home,
            person: person.scope(),
            cloud,
            device,
            key,
            account,
        }
    }

    /// A clean phone that only knows how to sign in and has the recovery key on paper.
    pub fn recovered(person: &Person, recovery_key: &str) -> Phone {
        let mut phone = Phone::locked(person);
        let Joined::Locked { recovery, key_id } =
            join(&mut phone.cloud, &person.scope(), &phone.device, None).unwrap()
        else {
            panic!("a new phone on a protected account is locked")
        };
        phone.key = Some(
            recover(
                &mut phone.cloud,
                &person.scope(),
                &recovery,
                &key_id,
                recovery_key,
            )
            .unwrap(),
        );
        phone
    }

    pub fn locked(person: &Person) -> Phone {
        let mut session = person.sign_in();
        let device = Device::make().unwrap();
        assert!(matches!(
            join(&mut session.cloud, &person.scope(), &device, None).unwrap(),
            Joined::Locked { .. }
        ));
        Phone::with(person, session.cloud, device, None)
    }

    pub fn sync(&mut self) -> Result<vault::Synced, SyncError> {
        self.account.sync(&mut self.cloud, self.key.as_ref())
    }

    pub fn synced(&mut self) {
        let done = self.sync().unwrap();
        assert!(done.everything(), "{done:?}");
        assert_eq!(self.account.waiting().unwrap(), 0);
    }

    pub fn store(&mut self) -> &mut Store {
        &mut self.account.product.store
    }

    pub fn close_and_open(&mut self) {
        // The old one lets go of its files before the new one opens them.
        let elsewhere = TempDir::new().unwrap();
        self.account = open(elsewhere.path(), &self.person);
        self.account = open(self.home.path(), &self.person);
    }

    /// What the person sees.
    pub fn days(&self) -> Vec<(String, String, String)> {
        let mut all: Vec<_> = self
            .account
            .product
            .store
            .journal(None, 10_000)
            .unwrap()
            .into_iter()
            .map(|e| (e.day.key(), e.mood.as_str().to_owned(), e.note))
            .collect();
        all.sort();
        all
    }
}

pub fn day(n: u32) -> Day {
    Day::from_ymd(2026, 5, n).unwrap()
}

pub fn row(n: u32, mood: &str, note: &str) -> (String, String, String) {
    (format!("2026-05-{n:02}"), mood.to_owned(), note.to_owned())
}

pub fn copy(from: &Path, to: &Path) {
    fs::create_dir_all(to).unwrap();
    for entry in fs::read_dir(from).unwrap().flatten() {
        let to = to.join(entry.file_name());
        if entry.path().is_dir() {
            copy(&entry.path(), &to)
        } else {
            fs::copy(entry.path(), to).unwrap();
        }
    }
}

pub fn session_of(said: &Value) -> Http {
    session(said).cloud
}

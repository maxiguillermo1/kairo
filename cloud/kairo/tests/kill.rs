//! A phone in a process of its own, killed without warning in the middle of its sync. Written by an
//! independent reviewer.
#![allow(clippy::unwrap_used, clippy::expect_used, clippy::panic)]

mod people;

use std::fs;
use std::path::Path;
use std::process::Command;

use kairo_cloud::APP;
use kairo_core::Mood;
use people::*;
use tempfile::TempDir;
use vault::{AccountKey, Device, Http, Ring, Scope};

/// The phone in a process of its own, killed with SIGKILL at a random moment of its sync.
#[test]
fn child() {
    let Ok(home) = std::env::var("CHILD_HOME") else {
        return;
    };
    let scope = Scope {
        app: APP.into(),
        person: env("CHILD_PERSON"),
    };
    let bytes: Vec<u8> = env("CHILD_KEY").split(',').map(|b| b.parse().unwrap()).collect();
    let key = AccountKey::from_keychain(&bytes, scope.clone()).unwrap();
    let mut cloud = Http::new(&env("LAB_URL"), &env("LAB_API_KEY"), Some(env("CHILD_TOKEN")));
    let mut account = open(Path::new(&home), &scope);
    println!("CHILD SYNCING");
    let device = Device::make().unwrap();
    let mut ring = Ring::new(device, vec![key], Box::new(|_| Ok(())));
    account.sync(&mut cloud, &mut ring).unwrap();
}

fn killed(p: &Phone, after: std::time::Duration) -> bool {
    use std::io::{BufRead, BufReader};
    let key = p
        .key()
        .to_keychain()
        .iter()
        .map(|b| b.to_string())
        .collect::<Vec<_>>()
        .join(",");
    let mut c = Command::new(std::env::current_exe().unwrap())
        .args(["--exact", "child", "--nocapture"])
        .env("CHILD_HOME", p.home.path())
        .env("CHILD_PERSON", &p.person.person)
        .env("CHILD_KEY", key)
        .env("CHILD_TOKEN", p.cloud.token.clone().unwrap())
        .stdout(std::process::Stdio::piped())
        .stderr(std::process::Stdio::null())
        .spawn()
        .unwrap();
    let mut out = BufReader::new(c.stdout.take().unwrap());
    let mut line = String::new();
    while !line.contains("CHILD SYNCING") {
        line.clear();
        if out.read_line(&mut line).unwrap() == 0 {
            break;
        }
    }
    std::thread::sleep(after);
    let done = c.try_wait().unwrap().is_some();
    c.kill().unwrap();
    c.wait().unwrap();
    !done
}

fn state(p: &Phone) -> String {
    let d = fs::read_dir(p.home.path())
        .unwrap()
        .flatten()
        .next()
        .unwrap()
        .path();
    let mut v: Vec<String> = fs::read_dir(d)
        .unwrap()
        .flatten()
        .map(|e| e.file_name().to_string_lossy().into_owned())
        .filter(|n| !n.starts_with("sync.db") && n != "copy")
        .collect();
    v.sort();
    v.join(" ")
}

#[test]
fn killed_anywhere_nothing_is_lost_or_comes_back() {
    let n: u64 = std::env::var("KILLS").map_or(60, |v| v.parse().unwrap());
    let mut mid = 0;
    let mut states = std::collections::BTreeMap::new();
    for k in 0..n {
        let (person, session) = Person::new();
        let (mut a, recovery) = Phone::first(&person, session);
        for d in 1..=3 {
            a.store().set_mood(day(d), Mood::D, i64::from(d)).unwrap();
        }
        a.synced();
        let mut b = Phone::recovered(&person, &recovery);
        b.synced();
        let follows = k % 2 == 0;
        for d in 11..=14 {
            if !follows && d == 11 {
                a.store().clear_all().unwrap()
            }
            a.store().set_mood(day(d), Mood::A, i64::from(d)).unwrap();
        }
        if follows {
            b.store().clear_all().unwrap();
        }
        b.store().set_mood(day(20), Mood::B, 99).unwrap();
        b.synced();
        let elsewhere = TempDir::new().unwrap();
        a.account = open(elsewhere.path(), &a.person);
        for t in 0..2 {
            if killed(
                &a,
                std::time::Duration::from_micros((k * 977 + t * 5003) % 45_000),
            ) {
                mid += 1
            }
            *states.entry(state(&a)).or_insert(0) += 1;
        }
        a.account = open(a.home.path(), &a.person);
        a.synced();
        b.sync().unwrap();
        a.synced();
        let has: Vec<u32> = a.days().iter().map(|r| r.0[8..].parse().unwrap()).collect();
        let held: String = a
            .account
            .held()
            .unwrap()
            .iter()
            .flat_map(|h| h.contents.iter())
            .map(|c| String::from_utf8_lossy(c).into_owned())
            .collect();
        assert!(
            !has.iter().any(|d| *d <= 3),
            "trial {k}: cleared days back: {has:?}"
        );
        assert_eq!(a.days(), b.days(), "trial {k}");
        for d in 11..=14 {
            assert!(
                has.contains(&d) || held.contains(&format!("2026-05-{d}")),
                "trial {k}: day {d} lost; has {has:?} held {held}"
            );
        }
    }
    println!(
        "{n} trials, {} kills, {mid} of them while the sync still ran; folders seen after a kill: {states:?}",
        n * 2
    );
}

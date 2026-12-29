//! Three phones and a plain list of what was done on them, which shares no code with the vault. Written
//! by an independent reviewer. `LIVES=200` runs more of each kind, `FROM=<seed> LIVES=1 TRACE=1` one.
#![allow(clippy::unwrap_used, clippy::expect_used, clippy::panic)]

mod people;

use std::fs;

use kairo_core::Mood;
use people::*;
use serde_json::{Value, json};
use vault::{Cloud, CloudError, Http};

struct Rng(u64);
impl Rng {
    fn next(&mut self) -> u64 {
        self.0 ^= self.0 << 13;
        self.0 ^= self.0 >> 7;
        self.0 ^= self.0 << 17;
        self.0
    }
    fn below(&mut self, n: u64) -> u64 {
        (self.next() >> 11) % n
    }
}

#[derive(Clone, Debug)]
enum What {
    Grade(&'static str),
    Note(String),
    Gone,
}
#[derive(Clone, Debug)]
struct Op {
    at: i64,
    day: u32,
    what: What,
}

/// A model phone's own un-delivered ops, and the ops the account's present history holds.
#[derive(Default)]
struct Expect {
    live: Vec<(i64, Op)>,
    pending: Vec<Vec<Op>>,
    tried: [i64; 3],
}

/// (grade, note) per day from every op that counts. None where a grade older than a removal meets a newer
/// note: the design does not say which grade then, so only convergence is required.
fn wanted(ops: &[Op]) -> Vec<(u32, Option<(String, String)>)> {
    let mut out = vec![];
    for d in 1..=9 {
        let (mut g, mut n, mut r) = ((0, ""), (0, String::new()), 0);
        for o in ops.iter().filter(|o| o.day == d) {
            match &o.what {
                What::Grade(m) if o.at > g.0 => g = (o.at, m),
                What::Note(t) if o.at > n.0 => n = (o.at, t.clone()),
                What::Gone if o.at > r => r = o.at,
                _ => {}
            }
        }
        if g.0 == 0 && n.0 == 0 {
            continue;
        }
        if g.0.max(n.0) < r {
            continue;
        }
        if g.0 < r {
            out.push((d, None));
            continue;
        }
        out.push((
            d,
            Some((g.1.to_owned(), if n.0 > r { n.1 } else { String::new() })),
        ));
    }
    out
}

/// Loses a request or its answer now and then, and may let another phone in between two requests.
struct Rough<'a> {
    cloud: &'a mut Http,
    rng: &'a mut Rng,
    lose: u64,
    cut: bool,
    between: Option<&'a mut dyn FnMut()>,
    calls: &'a mut u64,
}
impl Cloud for Rough<'_> {
    fn call(&mut self, f: &str, a: Value) -> Result<Value, CloudError> {
        *self.calls += 1;
        if std::env::var("TRACE").is_ok() {
            println!("      {f} {}", a.to_string().chars().take(80).collect::<String>());
        }
        if self.rng.below(3) == 0
            && let Some(b) = self.between.take()
        {
            b();
        }
        if self.lose > 0 && self.rng.below(100) < self.lose {
            self.cut = true;
            if self.rng.below(2) == 0 {
                let _ = self.cloud.call(f, a);
            }
            if std::env::var("TRACE").is_ok() {
                println!("      lost");
            }
            return Err(CloudError::NoAnswer);
        }
        self.cloud.call(f, a)
    }
}

/// How many clears this phone's history is after. A new key or a rewrite moves the generation on and
/// changes nothing a person did.
fn era(p: &Phone) -> i64 {
    let (generation, _) = p.account.last_confirmed().unwrap();
    let sql = "select 1 + count(*) from vault_private.steps where kind = 'clear'";
    db(&format!(
        "{sql} and owner = '{}' and generation <= {generation}",
        p.person.person
    ))
    .parse()
    .unwrap()
}

fn history(p: &Phone) -> String {
    let d = fs::read_dir(p.home.path())
        .unwrap()
        .flatten()
        .next()
        .unwrap()
        .path();
    let mut all: Vec<String> = fs::read_dir(d)
        .unwrap()
        .flatten()
        .map(|e| e.file_name().to_string_lossy().into_owned())
        .filter(|n| n.starts_with("history-"))
        .collect();
    all.sort();
    all.join(",")
}

#[allow(clippy::too_many_arguments)]
fn settle(
    x: &mut Expect,
    i: usize,
    before: &(String, i64),
    after: (String, i64),
    ok: bool,
    had: &[Op],
    cleared: &mut [bool],
    held: &str,
) -> Option<String> {
    if after.0 != before.0 {
        // followed another's clear: what was never sent must be set aside
        x.pending[i].clear();
        cleared[i] = false;
        for o in had.iter().filter(|o| o.at > x.tried[i]) {
            if let What::Grade(_) | What::Gone = o.what
                && !held.contains(&format!("2026-05-{:02}", o.day))
            {
                return Some(format!("phone {i}: {o:?} neither in the history nor held"));
            }
        }
        if ok {
            return None;
        }
    } else if after.1 > before.1 {
        cleared[i] = false;
    }
    x.tried[i] = had.last().map_or(x.tried[i], |o| o.at);
    if ok {
        let p = std::mem::take(&mut x.pending[i]);
        x.live.extend(p.into_iter().map(|o| (after.1, o)));
    }
    None
}

/// `clears` and `between` say what may happen. Returns what went wrong.
fn life(seed: u64, clears: bool, between: bool, count: &mut (u64, u64, u64, u64, u64)) -> Result<(), String> {
    let mut rng = Rng(seed.wrapping_mul(0x9E37_79B9_7F4A_7C15) | 1);
    let (person, session) = Person::new();
    let (a, recovery) = Phone::first(&person, session);
    let mut phones = vec![
        a,
        Phone::recovered(&person, &recovery),
        Phone::recovered(&person, &recovery),
    ];
    let mut x = Expect {
        live: vec![],
        pending: vec![vec![]; 3],
        tried: [0; 3],
    };
    let mut cleared = [false; 3];
    let mut now = 1000;
    for _ in 0..45 {
        now += 10;
        let i = rng.below(3) as usize;
        let d = 1 + rng.below(9) as u32;
        match rng.below(100) {
            0..45 => {
                count.0 += 1;
                let has = phones[i]
                    .days()
                    .iter()
                    .find(|r| r.0 == format!("2026-05-{d:02}"))
                    .cloned();
                match rng.below(5) {
                    0 if has.is_some() => {
                        phones[i].store().delete_day(day(d), now).unwrap();
                        x.pending[i].push(Op {
                            at: now,
                            day: d,
                            what: What::Gone,
                        });
                    }
                    1 | 2 if has.is_some() => {
                        let t = format!("n{now}");
                        phones[i].store().set_note(day(d), &t, now).unwrap();
                        x.pending[i].push(Op {
                            at: now,
                            day: d,
                            what: What::Note(t),
                        });
                    }
                    _ => {
                        let m = ["A", "B", "C", "D", "F"][rng.below(5) as usize];
                        if has.is_none_or(|h| h.1 != m) {
                            phones[i]
                                .store()
                                .set_mood(day(d), Mood::parse(m).unwrap(), now)
                                .unwrap();
                            x.pending[i].push(Op {
                                at: now,
                                day: d,
                                what: What::Grade(m),
                            });
                        }
                    }
                }
            }
            45..50 if clears && !cleared[i] => {
                count.1 += 1;
                phones[i].store().clear_all().unwrap();
                x.pending[i].clear();
                cleared[i] = true;
                if std::env::var("TRACE").is_ok() {
                    println!("t{now} phone {i} CLEARS");
                }
            }
            // Another phone of the person's is lost, and the key changes.
            50..53 => {
                let mut lost = Phone::with(&person, person.sign_in().cloud, ring());
                lost.joins().unwrap();
                let put_out = phones[i]
                    .cloud
                    .call("vault_revoke", json!({ "device_id": lost.ring.device.id }));
                assert_eq!(put_out.unwrap()["revoked"], true);
                count.4 += 1;
            }
            53..60 => phones[i].close_and_open(),
            _ => {
                let lose = if rng.below(2) == 0 { 25 } else { 0 };
                let j = (i + 1 + rng.below(2) as usize) % 3;
                let (lo, hi) = phones.split_at_mut(i.max(j));
                let (me, other) = if i < j {
                    (&mut lo[i], &mut hi[0])
                } else {
                    (&mut hi[0], &mut lo[j])
                };
                let mark = |p: &Phone| (history(p), era(p));
                let (bi, bj) = (mark(me), mark(other));
                let hj = x.pending[j].clone();
                let hi_ = x.pending[i].clone();
                let mut oj = None;
                let mut act = || oj = Some(other.sync().is_ok());
                let r = {
                    let mut c = Rough {
                        cloud: &mut me.cloud,
                        rng: &mut rng,
                        lose,
                        cut: false,
                        between: if between { Some(&mut act) } else { None },
                        calls: &mut count.2,
                    };
                    let r = me.account.sync(&mut c, &mut me.ring);
                    if r.is_err() && !c.cut {
                        return Err(format!("sync failed by itself: {r:?}"));
                    }
                    r
                };
                let text = |p: &Phone| {
                    p.account
                        .held()
                        .unwrap()
                        .iter()
                        .flat_map(|h| h.contents.iter())
                        .map(|c| String::from_utf8_lossy(c).into_owned())
                        .collect::<String>()
                };
                if oj.is_some() {
                    x.tried[i] = now;
                }
                if let Some(ok) = oj
                    && let Some(e) = settle(&mut x, j, &bj, mark(other), ok, &hj, &mut cleared, &text(other))
                {
                    return Err(e);
                }
                if let Some(e) = settle(&mut x, i, &bi, mark(me), r.is_ok(), &hi_, &mut cleared, &text(me)) {
                    return Err(e);
                }
                if r.is_ok_and(|d| d.everything()) && me.account.waiting().unwrap() != 0 {
                    return Err("everything() with something waiting".into());
                }
                if std::env::var("TRACE").is_ok() {
                    println!(
                        "t{now} phone {i} gen {:?} {:?}->{:?} server {}",
                        me.account.last_confirmed().unwrap(),
                        bi,
                        me.days(),
                        db(&format!(
                            "select generation||' '||head from vault_private.accounts where owner='{}'",
                            person.id
                        ))
                    );
                }
                // Said to be synced and nobody else is about: it must hold what the server's log comes to.
                if !between {
                    count.3 += 1;
                }
            }
        }
    }
    for _ in 0..3 {
        for i in 0..3 {
            let mark = |p: &Phone| (history(p), era(p));
            let b = mark(&phones[i]);
            let had = x.pending[i].clone();
            phones[i].synced();
            let held = phones[i]
                .account
                .held()
                .unwrap()
                .iter()
                .flat_map(|h| h.contents.iter())
                .map(|c| String::from_utf8_lossy(c).into_owned())
                .collect::<String>();
            if let Some(e) = settle(&mut x, i, &b, mark(&phones[i]), true, &had, &mut cleared, &held) {
                return Err(e);
            }
        }
    }
    let mut clean = Phone::recovered(&person, &recovery);
    clean.synced();
    phones.push(clean);
    let seen: Vec<_> = phones.iter().map(Phone::days).collect();
    if seen.iter().any(|s| *s != seen[3]) {
        return Err(format!("phones differ: {seen:?}"));
    }
    // Only what went into the history the server has now.
    let last = era(&phones[3]);
    let want = wanted(
        &x.live
            .iter()
            .filter(|o| o.0 == last)
            .map(|o| o.1.clone())
            .collect::<Vec<_>>(),
    );
    if want.len() != seen[3].len()
        || !want.iter().zip(&seen[3]).all(|((d, w), s)| {
            s.0 == format!("2026-05-{d:02}") && w.as_ref().is_none_or(|(g, n)| *g == s.1 && *n == s.2)
        })
    {
        return Err(format!("all agree on {:?}, wanted {want:?}", seen[3]));
    }
    Ok(())
}

fn many(clears: bool, between: bool) {
    let n: u64 = std::env::var("LIVES").map_or(15, |v| v.parse().unwrap());
    let from: u64 = std::env::var("FROM").map_or(1, |v| v.parse().unwrap());
    let mut count = (0, 0, 0, 0, 0);
    let mut bad = vec![];
    for seed in from..from + n {
        if let Err(e) = life(seed, clears, between, &mut count) {
            println!("  seed {seed}: {}", e.chars().take(700).collect::<String>());
            bad.push(seed)
        }
    }
    println!(
        "clears={clears} between={between}: seeds {from}..{}, {} edits, {} clears, {} new keys, {} requests; {} bad {bad:?}",
        from + n - 1,
        count.0,
        count.1,
        count.4,
        count.2,
        bad.len()
    );
    assert!(bad.is_empty());
}
#[test]
fn m1_edits_and_lost_requests() {
    many(false, false)
}
#[test]
fn m2_and_clears() {
    many(true, false)
}
#[test]
fn m3_and_another_phone_between_requests() {
    many(false, true)
}
#[test]
fn m4_all_of_it() {
    many(true, true)
}

/// Not a check but a measurement, and only when asked for:
/// `TEN_YEARS=1 RUST_TEST_NOCAPTURE=1 bash cloud/lab.sh --release -p kairo-cloud --test model`
#[test]
fn ten_years() {
    if std::env::var("TEN_YEARS").is_err() {
        return;
    }
    let (person, session) = Person::new();
    let (mut a, recovery) = Phone::first(&person, session);
    let mut wall = 1;
    for year in 2017..2027 {
        for month in 1..=12 {
            for on in 1..=28 {
                let day = kairo_core::Day::from_ymd(year, month, on).unwrap();
                wall += 2;
                a.store().set_mood(day, Mood::B, wall).unwrap();
                a.store().set_note(day, "a made-up note of about a hundred letters, as people write when the day was an ordinary one, more or less", wall).unwrap();
            }
        }
    }
    let time = |what: &str, act: &mut dyn FnMut()| {
        let at = std::time::Instant::now();
        act();
        println!("{what}: {} ms", at.elapsed().as_millis());
    };
    time("first upload of 3,360 days", &mut || a.synced());
    a.store().set_mood(day(1), Mood::F, wall + 9).unwrap();
    time("one change on top", &mut || a.synced());
    time("nothing new", &mut || a.synced());
    let mut b = Phone::recovered(&person, &recovery);
    time("all of it on a new phone", &mut || b.synced());
    assert_eq!(b.days(), a.days());
    println!(
        "stored: {} bytes",
        db(&format!(
            "select bytes from vault_private.accounts where owner = '{}'",
            person.id
        ))
    );
}

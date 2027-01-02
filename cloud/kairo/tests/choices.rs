//! Three phones against a plain list, with choices about notes made at any time and left waiting, new keys,
//! clears, lost requests and kills between syncs. Written by the second independent reviewer.
//! `LIVES`, `FROM` and `TRACE` as in model.rs. `CALM=1`: every phone is in step before a choice.
#![allow(
    clippy::unwrap_used,
    clippy::expect_used,
    clippy::panic,
    clippy::type_complexity,
    clippy::needless_range_loop,
    dead_code
)]
mod people;
use kairo_cloud::NOTES;
use kairo_core::Mood;
use people::*;
use serde_json::{Value, json};
use std::collections::HashSet;
use vault::{Cloud, CloudError, Http};

struct Rng(u64);
impl Rng {
    fn below(&mut self, n: u64) -> u64 {
        self.0 = self
            .0
            .wrapping_mul(6364136223846793005)
            .wrapping_add(1442695040888963407);
        (self.0 >> 33) % n
    }
}
#[derive(Clone, Debug)]
struct Op {
    at: i64,
    day: u32,
    kind: u8,
    text: String,
} // 0 grade 1 note 2 removal
struct Lossy<'a> {
    c: &'a mut Http,
    r: &'a mut Rng,
    lose: u64,
    cut: bool,
    n: &'a mut u64,
}
impl Cloud for Lossy<'_> {
    fn call(&mut self, f: &str, a: Value) -> Result<Value, CloudError> {
        *self.n += 1;
        if self.r.below(100) < self.lose {
            self.cut = true;
            if self.r.below(2) == 0 {
                let _ = self.c.call(f, a);
            }
            return Err(CloudError::NoAnswer);
        }
        self.c.call(f, a)
    }
}
/// Without the days whose note is newer than a removal and whose grade is older: see DESIGN.md, "Not done".
fn plain(
    want: Vec<(String, String, bool, String)>,
    got: Vec<(String, String, String)>,
) -> (Vec<(String, String, bool, String)>, Vec<(String, String, String)>) {
    let odd: Vec<String> = want.iter().filter(|w| !w.2).map(|w| w.0.clone()).collect();
    (
        want.into_iter().filter(|w| w.2).collect(),
        got.into_iter().filter(|g| !odd.contains(&g.0)).collect(),
    )
}
/// Day, moods allowed, note.
fn fold(ops: &[Op]) -> Vec<(String, String, bool, String)> {
    let mut out = vec![];
    for d in 1..=6 {
        let last = |k: u8| {
            ops.iter()
                .filter(|o| o.day == d && o.kind == k)
                .max_by_key(|o| o.at)
        };
        let at = |k| last(k).map_or(0, |o| o.at);
        let (g, n, r) = (at(0), at(1), at(2));
        if g.max(n) == 0 || g.max(n) < r {
            continue;
        }
        out.push((
            format!("2026-05-{d:02}"),
            last(0).map_or(String::new(), |o| o.text.clone()),
            g > r,
            if n > r {
                last(1).unwrap().text.clone()
            } else {
                String::new()
            },
        ));
    }
    out
}
#[derive(Default, Debug)]
struct Count {
    edits: u64,
    clears: u64,
    choices: u64,
    revokes: u64,
    opens: u64,
    restores: u64,
    syncs: u64,
    lost: u64,
    requests: u64,
}
struct World {
    id: String,
    phones: Vec<Phone>,
    hist: Vec<Op>,
    pend: Vec<Vec<Op>>,
    landed: Vec<usize>,
    seen: Vec<usize>,
    out: HashSet<String>,
    revoked_open: bool,
    /// Phones that were not in step since the server was put back from a backup.
    behind: HashSet<usize>,
    /// Phones whose last attempt was cut off: some of theirs may be on the server already.
    half: HashSet<usize>,
    c: Count,
}
fn held(p: &Phone) -> Vec<String> {
    p.account
        .held()
        .unwrap()
        .iter()
        .flat_map(|h| h.contents.iter().map(|c| String::from_utf8_lossy(c).into_owned()))
        .collect()
}
impl World {
    fn q(&self, sql: &str) -> String {
        db(&sql.replace('$', &self.id))
    }
    fn sync(&mut self, i: usize, rng: &mut Rng, lose: u64) -> Result<bool, String> {
        self.c.syncs += 1;
        let before = held(&self.phones[i]);
        let r = {
            let p = &mut self.phones[i];
            let mut l = Lossy {
                c: &mut p.cloud,
                r: rng,
                lose,
                cut: false,
                n: &mut self.c.requests,
            };
            let r = p.account.sync(&mut l, &mut p.ring);
            if r.is_err() && !l.cut {
                return Err(format!("phone {i} failed by itself: {r:?}"));
            }
            if l.cut {
                self.c.lost += 1;
            }
            r
        };
        let landed: usize = self
            .q("select count(*) from vault_private.steps where owner='$' and kind='clear'")
            .parse()
            .unwrap();
        while self.landed.len() < landed {
            self.landed.push(i);
            self.hist.clear();
        }
        let (generation, _) = self.phones[i].account.last_confirmed().unwrap();
        let era: usize = self.q(&format!("select count(*) from vault_private.steps where owner='$' and kind='clear' and generation <= {generation}")).parse().unwrap();
        let after = held(&self.phones[i]);
        if self.landed[self.seen[i].min(era)..era].iter().any(|j| *j != i) {
            // Followed another phone's clear: what was never tried is put aside.
            self.pend[i].clear();
        } else {
            for c in after.iter().filter(|c| !before.contains(c)) {
                let days: Vec<u32> = self.pend[i]
                    .iter()
                    .filter(|o| c.contains(&format!("2026-05-{:02}", o.day)) && c.contains(&o.at.to_string()))
                    .map(|o| o.day)
                    .collect();
                self.pend[i].retain(|o| !days.contains(&o.day));
            }
        }
        self.seen[i] = era;
        if std::env::var("TRACE").is_ok() {
            println!(
                "   sync {i} {:?} landed {:?} era {era} gen {generation} {:?} held {after:?} terms {:?}",
                r.as_ref().map(|_| ()),
                self.landed,
                self.phones[i].days(),
                self.phones[i].account.terms()
            );
        }
        let Ok(done) = r else {
            self.half.insert(i);
            return Ok(false);
        };
        self.half.remove(&i);
        self.behind.remove(&i);
        if !done.everything() {
            return Err(format!("phone {i}: {done:?}"));
        }
        if self.phones[i].account.waiting().unwrap() != 0 {
            return Err("everything() and something waits".into());
        }
        let mut mine = std::mem::take(&mut self.pend[i]);
        self.hist.append(&mut mine);
        self.revoked_open = false;
        let now = self.q("select key_id from vault_private.keys where owner='$'");
        if self.out.contains(&now) {
            return Err("sealed with a key a revoked phone knew, after a sync".into());
        }
        if !self.half.is_empty() || !self.behind.is_empty() {
            return Ok(true);
        }
        // What this phone shows now is all that was delivered.
        let (want, got) = plain(fold(&self.hist), self.phones[i].days());
        if want.len() != got.len()
            || !want
                .iter()
                .zip(&got)
                .all(|(w, g)| w.0 == g.0 && (!w.2 || w.1 == g.1))
        {
            return Err(format!("phone {i} shows {got:?}, wanted {want:?}"));
        }
        Ok(true)
    }
}
fn back_up(id: &str) -> Vec<(&'static str, String)> {
    [
        "accounts",
        "devices",
        "keys",
        "changes",
        "steps",
        "step_keys",
        "olds",
        "old_changes",
        "drafts",
        "ledger",
    ]
    .map(|t| {
        (
            t,
            db(&format!(
                "select coalesce(json_agg(t),'[]') from vault_private.{t} t where owner='{id}'"
            )),
        )
    })
    .to_vec()
}
/// The backup's own ledger with it, and the one that was kept apart laid over that.
fn put_back(id: &str, backup: &[(&'static str, String)]) -> String {
    let kept = db(&format!(
        "select coalesce(jsonb_agg(l order by n),'[]') from vault_private.ledger l where owner='{id}'"
    ));
    let mut sql = format!(
        "begin; delete from vault_private.accounts where owner='{id}'; delete from vault_private.ledger where owner='{id}';"
    );
    for (t, rows) in backup {
        sql += &format!(
            "insert into vault_private.{t} overriding system value select r.* from json_populate_recordset(null::vault_private.{t}, $r${rows}$r$) r;"
        );
    }
    db(&(sql + &format!("select vault_private.replay($k${kept}$k$); commit;")))
}
fn life(seed: u64, loose: bool, total: &mut Count) -> Result<(), String> {
    let mut rng = Rng(seed.wrapping_mul(0x5851_F42D_4C95_7F2D) + 99);
    let (person, session) = Person::new();
    let (a, paper) = Phone::first(&person, session);
    let phones = vec![
        a,
        Phone::recovered(&person, &paper),
        Phone::recovered(&person, &paper),
    ];
    let mut w = World {
        id: person.id.clone(),
        phones,
        hist: vec![],
        pend: vec![vec![]; 3],
        landed: vec![],
        seen: vec![0; 3],
        out: HashSet::new(),
        revoked_open: false,
        behind: HashSet::new(),
        half: HashSet::new(),
        c: Count::default(),
    };
    let mut quiet = Rng(1);
    for i in 0..3 {
        w.sync(i, &mut quiet, 0)?;
    }
    // The last choice made by anyone. A no always holds. A yes has to hold only when its phone was sure to
    // have heard of every no before it.
    let (mut terms, mut sure) = (NOTES.to_owned(), true);
    // For each phone, whether it has a no the server may lack, and whether the server may have one it lacks.
    let (mut says_no, mut unheard) = ([false; 3], [false; 3]);
    let mut now = 100_000;
    let mut backups = vec![back_up(&w.id)];
    let restores = std::env::var("RESTORES").map_or(true, |v| v != "0");
    let mut go = || -> Result<(), String> {
        for _ in 0..50 {
            now += 10;
            let i = rng.below(3) as usize;
            if std::env::var("TRACE").is_ok() {
                println!(
                    "t{now} {i} pend {:?} hist {:?}",
                    w.pend[i]
                        .iter()
                        .map(|o| (o.at, o.day, o.kind))
                        .collect::<Vec<_>>(),
                    w.hist.iter().map(|o| (o.at, o.day, o.kind)).collect::<Vec<_>>()
                );
            }
            match rng.below(100) {
                0..42 => {
                    w.c.edits += 1;
                    let d = 1 + rng.below(6) as u32;
                    let there = w.phones[i]
                        .days()
                        .iter()
                        .find(|r| r.0 == format!("2026-05-{d:02}"))
                        .cloned();
                    let (kind, text) = match (rng.below(6), &there) {
                        (0, Some(_)) => (2, String::new()),
                        (1..=3, Some(_)) => (1, format!("words{now}")),
                        _ => (0, ["A", "B", "C", "D", "F"][rng.below(5) as usize].to_owned()),
                    };
                    if kind == 0 && there.is_some_and(|t| t.1 == text) {
                        continue;
                    }
                    let s = w.phones[i].store();
                    match kind {
                        0 => {
                            s.set_mood(day(d), Mood::parse(&text).unwrap(), now).unwrap();
                        }
                        1 => {
                            s.set_note(day(d), &text, now).unwrap();
                        }
                        _ => {
                            s.delete_day(day(d), now).unwrap();
                        }
                    }
                    w.pend[i].push(Op {
                        at: now,
                        day: d,
                        kind,
                        text,
                    });
                }
                60..64 => backups.push(back_up(&w.id)),
                64..69 if restores => {
                    w.c.restores += 1;
                    let said = put_back(&w.id, &backups[rng.below(backups.len() as u64) as usize]);
                    if !said.contains("\"failed\": []") {
                        return Err(format!("an account was shut: {said}"));
                    }
                    w.behind = (0..3).collect();
                }
                42..46 => {
                    w.c.clears += 1;
                    w.phones[i].store().clear_all().unwrap();
                    if std::env::var("TRACE").is_ok() {
                        println!("  CLEAR {i}");
                    }
                    w.pend[i].clear();
                }
                46..52 => {
                    w.c.choices += 1;
                    let to = if rng.below(2) == 0 { "" } else { NOTES };
                    if loose {
                        w.phones[i].account.agree_to(to).unwrap();
                        let others = (0..3).any(|j| j != i && says_no[j]);
                        sure = to.is_empty() || (!others && !unheard[i]);
                        says_no[i] = to.is_empty();
                        terms = to.into();
                    } else {
                        // Every phone in step before and after: the plain case, which the known faults spare.
                        for j in 0..3 {
                            w.sync(j, &mut rng, 0)?;
                        }
                        if w.phones[i].account.terms().unwrap() != terms {
                            return Err(format!(
                                "phone {i} thinks {:?}, chosen {terms:?}",
                                w.phones[i].account.terms()
                            ));
                        }
                        if terms != to {
                            w.phones[i].account.agree_to(to).unwrap();
                        }
                        w.sync(i, &mut rng, 0)?;
                        for j in 0..3 {
                            w.sync(j, &mut rng, 0)?;
                        }
                        terms = to.into();
                    }
                }
                52..57 => {
                    w.c.revokes += 1;
                    let mut lost = Phone::recovered(&person, &paper);
                    if rng.below(2) == 0 {
                        lost.sync().map_err(|e| format!("lost phone {e:?}"))?;
                    }
                    // The lost phone's first sync may itself follow a new key.
                    w.out.insert(lost.key().id());
                    w.phones[i]
                        .cloud
                        .call("vault_revoke", json!({ "device_id": lost.ring.device.id }))
                        .map_err(|e| format!("revoke {e:?}"))?;
                }
                57..64 => {
                    w.c.opens += 1;
                    w.phones[i].close_and_open();
                }
                _ => {
                    let lose = [0, 15, 30][rng.below(3) as usize];
                    let had_no = says_no[i];
                    if had_no {
                        (0..3).filter(|j| *j != i).for_each(|j| unheard[j] = true);
                    }
                    if w.sync(i, &mut rng, lose)? {
                        (says_no[i], unheard[i]) = (false, false);
                    }
                }
            }
        }
        for _ in 0..2 {
            for i in 0..3 {
                w.sync(i, &mut rng, 0)?;
            }
        }
        let mut f = Phone::recovered(&person, &paper);
        f.synced();
        let (want, got) = plain(fold(&w.hist), f.days());
        if !sure && f.account.terms().unwrap().is_empty() {
            terms.clear();
        }
        if f.account.terms().unwrap() != terms {
            return Err(format!(
                "the last choice was {terms:?}, the server has {:?}",
                f.account.terms().unwrap()
            ));
        }
        if want.len() != got.len()
            || !want.iter().zip(&got).all(|(w, g)| {
                w.0 == g.0 && (!w.2 || w.1 == g.1) && g.2 == if terms == NOTES { w.3.as_str() } else { "" }
            })
        {
            return Err(format!("terms {terms:?} clean phone {got:?}, wanted {want:?}"));
        }
        let drafts = w.q("select count(*) from vault_private.drafts where owner='$'");
        if terms.is_empty() && drafts != "0" {
            return Err(format!("{drafts} drafts left after a withdrawal"));
        }
        Ok(())
    };
    let r = go();
    let c = &w.c;
    for (t, n) in [
        (&mut total.edits, c.edits),
        (&mut total.clears, c.clears),
        (&mut total.choices, c.choices),
        (&mut total.revokes, c.revokes),
        (&mut total.opens, c.opens),
        (&mut total.restores, c.restores),
        (&mut total.syncs, c.syncs),
        (&mut total.lost, c.lost),
        (&mut total.requests, c.requests),
    ] {
        *t += n;
    }
    r
}
#[test]
fn a_life() {
    let get = |n: &str, d: u64| std::env::var(n).map_or(d, |v| v.parse().unwrap());
    let (n, from, loose) = (get("LIVES", 20), get("FROM", 1), std::env::var("CALM").is_err());
    let (mut c, mut bad) = (Count::default(), vec![]);
    for seed in from..from + n {
        if let Err(e) = life(seed, loose, &mut c) {
            println!("  seed {seed}: {}", e.chars().take(600).collect::<String>());
            bad.push(seed);
        }
    }
    println!(
        "loose={loose} seeds {from}..{}: {c:?}; {} bad {bad:?}",
        from + n - 1,
        bad.len()
    );
    assert!(bad.is_empty());
    assert!(c.restores > 0 || std::env::var("RESTORES").is_ok());
}

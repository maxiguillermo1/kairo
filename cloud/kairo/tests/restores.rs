//! Three phones, lost requests, revokes, choices, restores of any earlier backup with the ledger laid over.
//! Nothing is ever cleared unless CLEARS=1, and then in step. At the end everything put aside is put back,
//! and every phone and a clean one must show the fold of every edit ever made.
#![allow(
    clippy::unwrap_used,
    clippy::expect_used,
    clippy::panic,
    dead_code,
    clippy::type_complexity
)]
mod people;
use kairo_cloud::NOTES;
use kairo_core::Mood;
use people::*;
use serde_json::{Value, json};
use vault::{Cloud, CloudError, Http, Joined, SyncError};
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
struct Lossy<'a> {
    c: &'a mut Http,
    r: &'a mut Rng,
    lose: u64,
    cut: bool,
}
impl Cloud for Lossy<'_> {
    fn call(&mut self, f: &str, a: Value) -> Result<Value, CloudError> {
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
#[derive(Clone, Debug)]
struct Op {
    at: i64,
    day: u32,
    kind: u8,
    text: String,
}
/// day, mood, note, and whether it is the undecided case DESIGN.md names (a note newer than a removal).
fn fold(ops: &[Op]) -> Vec<(String, String, String, bool)> {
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
            if n > r {
                last(1).unwrap().text.clone()
            } else {
                String::new()
            },
            g < r,
        ));
    }
    out
}
fn back_up(id: &str) -> Vec<(String, String)> {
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
    ]
    .iter()
    .map(|t| {
        (
            t.to_string(),
            db(&format!(
                "select coalesce(json_agg(t),'[]') from vault_private.{t} t where owner='{id}'"
            )),
        )
    })
    .collect()
}
fn restore(id: &str, b: &[(String, String)], cut: u64) -> String {
    let kept = db(&format!(
        "select coalesce(jsonb_agg(l order by n),'[]') from vault_private.ledger l where owner='{id}'"
    ));
    // Sometimes the copy of the ledger lacks what was written last, a whole transaction or two of it.
    let mut rows: Vec<Value> = serde_json::from_str(&kept).unwrap();
    for _ in 0..cut {
        if let Some(last) = rows
            .last()
            .filter(|r| r["what"] == "step")
            .map(|r| r["at"].clone())
        {
            rows.retain(|r| r["at"] != last);
        }
    }
    let kept = json!(rows).to_string();
    let mut sql = format!(
        "begin; delete from vault_private.accounts where owner='{id}'; delete from vault_private.ledger where owner='{id}';"
    );
    for (t, r) in b {
        sql += &format!(
            "insert into vault_private.{t} select r.* from json_populate_recordset(null::vault_private.{t}, $r${r}$r$) r;"
        );
    }
    db(&(sql + &format!("select vault_private.replay($k${kept}$k$); commit;")))
}
fn sync(p: &mut Phone, paper: &str, rng: &mut Rng, lose: u64, log: &mut Vec<String>) -> Result<bool, String> {
    for _ in 0..4 {
        let mut l = Lossy {
            c: &mut p.cloud,
            r: rng,
            lose,
            cut: false,
        };
        let r = p.account.sync(&mut l, &mut p.ring);
        if l.cut {
            return Ok(false);
        }
        match r {
            Ok(d) if d.everything() && p.account.waiting().unwrap() == 0 => return Ok(true),
            Ok(d) if d.older => {
                log.push("beside the history: recovery key".into());
                vault::open_older(&mut p.cloud, &p.person, &mut p.ring, paper)
                    .map_err(|e| format!("older {e:?}"))?;
            }
            Ok(d) => return Err(format!("not everything: {d:?}")),
            // What the app would do: ask for the recovery key.
            Err(SyncError::Locked | SyncError::Cloud(CloudError::NotAllowed)) => {
                log.push("locked: recovery key".into());
                match p.joins() {
                    Ok(Joined::Locked { .. }) => p.recovers(paper).map_err(|e| format!("recover {e:?}"))?,
                    Ok(_) => {}
                    Err(e) => return Err(format!("join {e:?}")),
                }
            }
            Err(e) => return Err(format!("{e:?}")),
        }
    }
    Err("does not come loose".into())
}
fn life(seed: u64, clears: bool, most: u64, cuts: bool) -> Result<u64, String> {
    let mut rng = Rng(seed.wrapping_mul(0x5851_F42D_4C95_7F2D) + 7);
    let (person, session) = Person::new();
    let (a, paper) = Phone::first(&person, session);
    let mut ph = vec![
        a,
        Phone::recovered(&person, &paper),
        Phone::recovered(&person, &paper),
    ];
    let mut log = vec![];
    for p in &mut ph {
        sync(p, &paper, &mut rng, 0, &mut log)?;
    }
    let mut backups = vec![back_up(&person.id)];
    let (mut ops, mut now, mut restores) = (Vec::<Op>::new(), 100_000i64, 0);
    let mut last = (0i64, NOTES.to_owned());
    // As in choices.rs: a yes has to hold only when its phone was sure to have heard of every no.
    let (mut sure, mut says_no, mut unheard) = (true, [false; 3], [false; 3]);
    let mut out = vec![];
    let mut go = || -> Result<(), String> {
        for _ in 0..45 {
            now += 10;
            let i = rng.below(3) as usize;
            match rng.below(100) {
                0..40 => {
                    let d = 1 + rng.below(6) as u32;
                    let there = ph[i]
                        .days()
                        .into_iter()
                        .find(|r| r.0 == format!("2026-05-{d:02}"));
                    let (kind, text) = match (rng.below(6), &there) {
                        (0, Some(_)) => (2, String::new()),
                        (1..=3, Some(_)) => (1, format!("words{now}")),
                        _ => (0, ["A", "B", "C", "D", "F"][rng.below(5) as usize].to_owned()),
                    };
                    if kind == 0 && there.is_some_and(|t| t.1 == text) {
                        continue;
                    }
                    let s = ph[i].store();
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
                    log.push(format!("t{now} phone {i} edit {d} {kind} {text}"));
                    ops.push(Op {
                        at: now,
                        day: d,
                        kind,
                        text,
                    });
                }
                40..46 => {
                    let to = if rng.below(2) == 0 { "" } else { NOTES };
                    ph[i].account.agree_to(to).unwrap();
                    sure = to.is_empty() || !(unheard[i] || (0..3).any(|j| j != i && says_no[j]));
                    says_no[i] = to.is_empty();
                    last = (now, to.into());
                    log.push(format!("t{now} phone {i} agrees {to:?}"));
                }
                46..51 => {
                    let lost = Phone::recovered(&person, &paper);
                    let r = ph[i]
                        .cloud
                        .call("vault_revoke", json!({ "device_id": lost.ring.device.id }));
                    log.push(format!("t{now} phone {i} revokes one {}", r.is_ok()));
                    if r.is_ok() {
                        out.push(lost);
                    }
                }
                51..55 => {
                    ph[i].close_and_open();
                }
                55..61 => {
                    backups.push(back_up(&person.id));
                    log.push(format!("t{now} backup {}", backups.len() - 1));
                }
                61..66 if restores < most => {
                    restores += 1;
                    let n = rng.below(backups.len() as u64) as usize;
                    let cut = if cuts { rng.below(3) } else { 0 };
                    let said = restore(&person.id, &backups[n], cut);
                    log.push(format!("t{now} RESTORE {n}: {said}"));
                    if !said.contains("\"failed\": []") {
                        return Err("the account was closed".into());
                    }
                }
                69..72 if std::env::var("NEW").is_ok() => {
                    // Everyone in step, then one phone is lost and a clean one takes its place.
                    for _ in 0..2 {
                        for (j, p) in ph.iter_mut().enumerate() {
                            sync(p, &paper, &mut rng, 0, &mut log)
                                .map_err(|e| format!("before a new phone, phone {j}: {e}"))?;
                        }
                    }
                    for p in &mut ph {
                        for h in p.account.held().unwrap() {
                            p.account.put_back(&h).unwrap();
                        }
                    }
                    for _ in 0..2 {
                        for (j, p) in ph.iter_mut().enumerate() {
                            sync(p, &paper, &mut rng, 0, &mut log)
                                .map_err(|e| format!("before a new phone, phone {j}: {e}"))?;
                        }
                    }
                    if !ph[i].account.terms().unwrap().is_empty() {
                        ph[i] = Phone::recovered(&person, &paper);
                        sync(&mut ph[i], &paper, &mut rng, 0, &mut log)
                            .map_err(|e| format!("a new phone {i}: {e}"))?;
                        log.push(format!("t{now} phone {i} is a new one"));
                    }
                }
                66..69 if clears => {
                    // In step, so that a clear is of everything.
                    for _ in 0..2 {
                        for (j, p) in ph.iter_mut().enumerate() {
                            sync(p, &paper, &mut rng, 0, &mut log)
                                .map_err(|e| format!("before a clear, phone {j}: {e}"))?;
                        }
                    }
                    ph[i].store().clear_all().unwrap();
                    log.push(format!("t{now} phone {i} CLEARS"));
                    ops.clear();
                    for _ in 0..2 {
                        for (j, p) in ph.iter_mut().enumerate() {
                            sync(p, &paper, &mut rng, 0, &mut log)
                                .map_err(|e| format!("after a clear, phone {j}: {e}"))?;
                        }
                    }
                    for p in &mut ph {
                        if !p.days().is_empty() {
                            return Err(format!("after a clear a phone shows {:?}", p.days()));
                        }
                        // What was put aside is of before the clear; the person does not want it.
                        let dir = std::fs::read_dir(p.home.path())
                            .unwrap()
                            .next()
                            .unwrap()
                            .unwrap()
                            .path();
                        for f in std::fs::read_dir(dir).unwrap().flatten() {
                            if f.file_name().to_string_lossy().starts_with("held-") {
                                std::fs::remove_file(f.path()).unwrap();
                            }
                        }
                    }
                }
                _ => {
                    let lose = [0, 15, 30][rng.below(3) as usize];
                    if says_no[i] {
                        (0..3).filter(|j| *j != i).for_each(|j| unheard[j] = true);
                    }
                    let r = sync(&mut ph[i], &paper, &mut rng, lose, &mut log)
                        .map_err(|e| format!("phone {i}: {e}"))?;
                    if r {
                        (says_no[i], unheard[i]) = (false, false);
                    }
                    log.push(format!(
                        "t{now} phone {i} sync {r} gen {:?} {:?} held {}",
                        ph[i].account.last_confirmed().unwrap(),
                        ph[i].days(),
                        ph[i].account.held().unwrap().len()
                    ));
                }
            }
        }
        for round in 0..4 {
            for (j, p) in ph.iter_mut().enumerate() {
                sync(p, &paper, &mut rng, 0, &mut log).map_err(|e| format!("in the end phone {j}: {e}"))?;
                if round < 2 {
                    for h in p.account.held().unwrap() {
                        p.account.put_back(&h).unwrap();
                    }
                    sync(p, &paper, &mut rng, 0, &mut log)
                        .map_err(|e| format!("put back, phone {j}: {e}"))?;
                }
            }
        }
        let mut f = Phone::recovered(&person, &paper);
        sync(&mut f, &paper, &mut rng, 0, &mut log)?;
        let want = fold(&ops);
        let odd: Vec<_> = want.iter().filter(|w| w.3).map(|w| w.0.clone()).collect();
        let want: Vec<_> = want.into_iter().filter(|w| !w.3).collect();
        let terms = f.account.terms().unwrap();
        if terms != last.1 && (sure || !terms.is_empty()) {
            return Err(format!(
                "the last choice was {last:?}, a clean phone has {terms:?}"
            ));
        }
        ph.push(f);
        for (j, p) in ph.iter().enumerate() {
            let got: Vec<_> = p.days().into_iter().filter(|d| !odd.contains(&d.0)).collect();
            // A clear the ledger lost: what the backup held was put aside, and above everything put aside was
            // put back. Then there may be more, and still nothing less.
            let got: Vec<_> = got
                .into_iter()
                .filter(|g| !(cuts && clears) || want.iter().any(|w| w.0 == g.0))
                .collect();
            let same = got.len() == want.len()
                && got.iter().zip(&want).all(|(g, w)| {
                    g.0 == w.0
                        && (g.1 == w.1 || (cuts && clears && w.1.is_empty()))
                        && (j < 3 || g.2 == if terms == NOTES { w.2.as_str() } else { "" })
                });
            if !same {
                return Err(format!(
                    "phone {j} (3 is a clean one) shows {got:?}, wanted {want:?}"
                ));
            }
        }
        for (j, l) in out.iter_mut().enumerate() {
            if l.sync().is_ok() || l.joins().is_ok() {
                return Err(format!("revoked phone {j} is back"));
            }
        }
        Ok(())
    };
    let r = go();
    if r.is_err() && std::env::var("TRACE").is_ok() {
        println!("{}", log.join("\n"));
    }
    r.map(|()| restores)
}
#[test]
fn lives_with_restores() {
    let get = |n: &str, d: u64| std::env::var(n).map_or(d, |v| v.parse().unwrap());
    let (n, from) = (get("LIVES", 30), get("FROM", 1));
    let (mut bad, mut done) = (vec![], 0);
    for seed in from..from + n {
        match std::panic::catch_unwind(|| {
            life(
                seed,
                get("CLEARS", 0) == 1,
                get("RESTORES", 3),
                get("CUT", seed % 2) == 1,
            )
        }) {
            Ok(Ok(r)) => done += r,
            Ok(Err(e)) => {
                println!("seed {seed}: {}", e.chars().take(700).collect::<String>());
                bad.push(seed)
            }
            Err(_) => {
                println!("seed {seed}: panicked");
                bad.push(seed)
            }
        }
    }
    println!("{n} lives, {done} restores in the good ones, bad {bad:?}");
    assert!(bad.is_empty());
}

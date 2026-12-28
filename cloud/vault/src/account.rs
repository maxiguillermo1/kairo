use std::collections::{HashMap, HashSet};
use std::fs;
use std::io::Write;
use std::path::{Path, PathBuf};

use rusqlite::{Connection, OptionalExtension, params};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};

use crate::seal::{hex, unhex};
use crate::{AccountKey, Cloud, CloudError, KeyError, Scope};

/// One thing a product holds, whole, as it is now.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Item {
    /// What it is, the same on every device: a day, an answer.
    pub key: String,
    pub content: Vec<u8>,
}

/// A product's own store, in a folder of its own.
pub trait Product: Sized {
    fn open(folder: &Path) -> Result<Self, String>;
    fn items(&self) -> Result<Vec<Item>, String>;
    /// Merges items in, all or none. Doing it twice, late or in another order comes to the same.
    fn apply(&mut self, contents: &[Vec<u8>]) -> Result<(), String>;
    /// Which item a content is. None when it is not one of this product's.
    fn key_of(content: &[u8]) -> Option<String>;
    /// How often this store was cleared, counted in the clear itself.
    fn clears(&self) -> Result<u64, String>;
}

#[derive(Debug, thiserror::Error)]
pub enum SyncError {
    #[error("locked: approve this device or type the recovery key")]
    Locked,
    #[error(transparent)]
    Cloud(#[from] CloudError),
    #[error(transparent)]
    Key(#[from] KeyError),
    /// The server is behind this device, as after a restored backup. Nothing here was touched.
    #[error("the server holds an older history than this device")]
    ServerBehind,
    #[error("another version of the app wrote this; update to read it")]
    NewerApp,
    #[error("this device could not save: {0}")]
    Disk(String),
    #[error("the server's answer made no sense")]
    Nonsense,
}

impl From<rusqlite::Error> for SyncError {
    fn from(e: rusqlite::Error) -> Self {
        SyncError::Disk(e.to_string())
    }
}
impl From<std::io::Error> for SyncError {
    fn from(e: std::io::Error) -> Self {
        SyncError::Disk(e.to_string())
    }
}

/// How an exchange ended. Only `everything()` may be shown as "Synced".
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct Synced {
    pub received: usize,
    pub sent: usize,
    /// Changes the server holds that could not be opened. They are counted, not hidden.
    pub damaged: usize,
    /// Changes set aside because the account was cleared elsewhere before they were sent.
    pub set_aside: usize,
}

impl Synced {
    pub fn everything(&self) -> bool {
        self.damaged == 0
    }
}

/// What was never sent when the account was cleared on another device. It is not in the history and
/// goes back only when the person says so.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Held {
    file: PathBuf,
    pub contents: Vec<Vec<u8>>,
}

/// One person's history in one app on this device: the product's store, and how far it and the
/// server know each other. Nothing in it is shared with another person's.
pub struct Account<P: Product> {
    scope: Scope,
    sealed: bool,
    folder: PathBuf,
    db: Connection,
    pub product: P,
}

const PAGE: usize = 200;

impl<P: Product> Account<P> {
    /// `sealed` is the product's rule, not a choice: a sealed product never sends or reads anything open.
    pub fn open(home: &Path, scope: Scope, sealed: bool) -> Result<Account<P>, SyncError> {
        let folder = home.join(hex(
            &Sha256::digest(json!([scope.app, scope.person]).to_string())[..16]
        ));
        fs::create_dir_all(&folder)?;
        let db = Connection::open(folder.join("sync.db"))?;
        db.pragma_update(None, "journal_mode", "WAL")?;
        db.pragma_update(None, "synchronous", "FULL")?;
        db.execute_batch(
            "CREATE TABLE IF NOT EXISTS place (only_row INTEGER PRIMARY KEY CHECK (only_row = 1),
                 generation INTEGER NOT NULL, cursor INTEGER NOT NULL, clears INTEGER NOT NULL, folder INTEGER NOT NULL);
             INSERT OR IGNORE INTO place VALUES (1, 1, 0, 0, 1);
             CREATE TABLE IF NOT EXISTS confirmed (key TEXT PRIMARY KEY, digest TEXT NOT NULL) WITHOUT ROWID;
             CREATE TABLE IF NOT EXISTS damaged (seq INTEGER PRIMARY KEY, name TEXT NOT NULL);",
        )?;
        let current: i64 = db.query_row("SELECT folder FROM place", [], |r| r.get(0))?;
        // Folders a killed switch left behind: older ones were cleared, a newer one was never begun.
        for entry in fs::read_dir(&folder)?.flatten() {
            let name = entry.file_name().to_string_lossy().into_owned();
            if name
                .strip_prefix("history-")
                .is_some_and(|n| n != current.to_string())
            {
                fs::remove_dir_all(entry.path())?;
            }
        }
        let product = Self::product_at(&folder, current)?;
        Ok(Account {
            scope,
            sealed,
            folder,
            db,
            product,
        })
    }

    fn product_at(folder: &Path, number: i64) -> Result<P, SyncError> {
        let at = folder.join(format!("history-{number}"));
        fs::create_dir_all(&at)?;
        P::open(&at).map_err(SyncError::Disk)
    }

    fn place(&self) -> Result<(i64, i64, u64, i64), SyncError> {
        Ok(self
            .db
            .query_row("SELECT generation, cursor, clears, folder FROM place", [], |r| {
                Ok((r.get(0)?, r.get(1)?, r.get::<_, i64>(2)? as u64, r.get(3)?))
            })?)
    }

    /// What is saved here and not confirmed by the server, a clear among it.
    pub fn waiting(&self) -> Result<usize, SyncError> {
        let (_, _, told, _) = self.place()?;
        let clears = self.product.clears().map_err(SyncError::Disk)?;
        Ok(self.unconfirmed()?.len() + usize::from(clears > told))
    }

    /// Items never go from a store except in a clear, which is told of first. One that did means the
    /// store came back from an older copy, and what it lost is behind the place already read to.
    fn lost_something(&self) -> Result<bool, SyncError> {
        let here: HashSet<String> = self
            .product
            .items()
            .map_err(SyncError::Disk)?
            .into_iter()
            .map(|i| i.key)
            .collect();
        let mut statement = self.db.prepare("SELECT key FROM confirmed")?;
        let known: Vec<String> = statement.query_map([], |r| r.get(0))?.collect::<Result<_, _>>()?;
        Ok(known.iter().any(|key| !here.contains(key)))
    }

    /// For a store that was brought back from an older copy of itself.
    pub fn read_everything_again(&mut self) -> Result<(), SyncError> {
        Ok(self
            .db
            .execute_batch("UPDATE place SET cursor = 0; DELETE FROM damaged;")?)
    }

    fn unconfirmed(&self) -> Result<Vec<Item>, SyncError> {
        let mut statement = self.db.prepare("SELECT key, digest FROM confirmed")?;
        let known: HashMap<String, String> = statement
            .query_map([], |r| Ok((r.get(0)?, r.get(1)?)))?
            .collect::<Result<_, _>>()?;
        let items = self.product.items().map_err(SyncError::Disk)?;
        Ok(items
            .into_iter()
            .filter(|i| known.get(&i.key) != Some(&digest(&i.content)))
            .collect())
    }

    /// Everything both ways. Killed or cut off anywhere, the next one does the rest.
    pub fn sync(&mut self, cloud: &mut dyn Cloud, key: Option<&AccountKey>) -> Result<Synced, SyncError> {
        if self.sealed && key.is_none() {
            return Err(SyncError::Locked);
        }
        if key.is_some_and(|k| *k.scope() != self.scope) {
            return Err(KeyError::KeyChanged.into());
        }
        let mut done = Synced::default();
        self.tell_of_clears(cloud, &mut done)?;
        if self.lost_something()? {
            self.read_everything_again()?;
        }
        loop {
            self.receive(cloud, key, &mut done)?;
            let waiting = self.unconfirmed()?;
            if waiting.is_empty() {
                break;
            }
            self.send(cloud, key, &waiting[..waiting.len().min(PAGE)], &mut done)?;
        }
        done.damaged =
            self.db
                .query_row("SELECT count(*) FROM damaged", [], |r| r.get::<_, i64>(0))? as usize;
        Ok(done)
    }

    /// Each clear made here is told once and by a name of its own, one after another, so an answer that
    /// was lost is recognised and what was written after the clear is never cleared by asking again.
    fn tell_of_clears(&mut self, cloud: &mut dyn Cloud, done: &mut Synced) -> Result<(), SyncError> {
        let clears = self.product.clears().map_err(SyncError::Disk)?;
        loop {
            let (generation, _, told, folder) = self.place()?;
            if told >= clears {
                return Ok(());
            }
            let nth = told + 1;
            let name = hex(&Sha256::digest(
                json!([self.scope.app, self.scope.person, self.this_copy()?, folder, nth]).to_string(),
            ));
            let said = cloud.call(
                "vault_reset",
                json!({ "generation": generation, "reset_id": name }),
            )?;
            let now = number(&said, "generation")?;
            if said["made"] == now {
                let tx = self.db.transaction()?;
                tx.execute(
                    "UPDATE place SET generation = ?1, cursor = 0, clears = ?2",
                    params![now, nth as i64],
                )?;
                tx.execute_batch("DELETE FROM confirmed; DELETE FROM damaged;")?;
                tx.commit()?;
            } else {
                // Another device cleared after this one's history began.
                return self.follow_clear(now, done);
            }
        }
    }

    /// A number of this copy's own, so two devices never name their clears alike.
    fn this_copy(&self) -> Result<String, SyncError> {
        let file = self.folder.join("copy");
        if let Ok(held) = fs::read_to_string(&file)
            && held.len() == 32
        {
            return Ok(held);
        }
        let mut bytes = [0u8; 16];
        getrandom::fill(&mut bytes).map_err(|_| KeyError::NoRandomness)?;
        write_whole(&file, hex(&bytes).as_bytes())?;
        Ok(hex(&bytes))
    }

    /// The account was cleared elsewhere. What was never sent is put aside first, then a new empty
    /// history takes this one's place in one step, and only then does the old one go.
    fn follow_clear(&mut self, now: i64, done: &mut Synced) -> Result<(), SyncError> {
        let (generation, _, _, folder) = self.place()?;
        if now < generation {
            return Err(SyncError::ServerBehind);
        }
        let unsent = self.unconfirmed()?;
        if !unsent.is_empty() {
            let contents: Vec<String> = unsent.iter().map(|i| hex(&i.content)).collect();
            write_whole(
                &self.folder.join(format!("held-{generation}.json")),
                json!(contents).to_string().as_bytes(),
            )?;
            done.set_aside += unsent.len();
        }
        let next = Self::product_at(&self.folder, folder + 1)?;
        let tx = self.db.transaction()?;
        tx.execute(
            "UPDATE place SET generation = ?1, cursor = 0, clears = 0, folder = ?2",
            params![now, folder + 1],
        )?;
        tx.execute_batch("DELETE FROM confirmed; DELETE FROM damaged;")?;
        tx.commit()?;
        self.product = next;
        fs::remove_dir_all(self.folder.join(format!("history-{folder}")))?;
        Ok(())
    }

    fn receive(
        &mut self,
        cloud: &mut dyn Cloud,
        key: Option<&AccountKey>,
        done: &mut Synced,
    ) -> Result<(), SyncError> {
        loop {
            let (generation, cursor, _, _) = self.place()?;
            let said = cloud.call(
                "vault_pull",
                json!({ "generation": generation, "after": cursor, "most": PAGE }),
            )?;
            if said["stale"] == true {
                self.follow_clear(number(&said, "generation")?, done)?;
                continue;
            }
            let head = number(&said, "head")?;
            if head < cursor {
                // The server lost changes this device had confirmed. Everything here is offered again.
                let tx = self.db.transaction()?;
                tx.execute_batch("UPDATE place SET cursor = 0; DELETE FROM confirmed; DELETE FROM damaged;")?;
                tx.commit()?;
                continue;
            }
            let changes = said["changes"].as_array().ok_or(SyncError::Nonsense)?;
            let (mut good, mut bad, mut last) = (Vec::new(), Vec::new(), cursor);
            for change in changes {
                let (seq, name) = (
                    number(change, "seq")?,
                    change["id"].as_str().ok_or(SyncError::Nonsense)?,
                );
                // Numbers have no gaps, so a missing one is a change being kept from this device.
                if seq != last + 1 {
                    return Err(SyncError::Nonsense);
                }
                last = seq;
                match self.read(key, generation, name, change)? {
                    Some(content) => good.push(content),
                    None => bad.push((seq, name.to_owned())),
                }
            }
            if changes.is_empty() && cursor < head {
                return Err(SyncError::Nonsense);
            }
            // The history first, then the place in it: killed in between, the same page is read again.
            self.product.apply(&good).map_err(SyncError::Disk)?;
            self.confirm(&good, Some(last), &bad)?;
            done.received += good.len();
            if last >= head {
                return Ok(());
            }
        }
    }

    fn read(
        &self,
        key: Option<&AccountKey>,
        generation: i64,
        name: &str,
        change: &Value,
    ) -> Result<Option<Vec<u8>>, SyncError> {
        let body = change["body"].as_str().ok_or(SyncError::Nonsense)?;
        if body
            .split_once(':')
            .and_then(|(v, _)| v.parse::<u32>().ok())
            .is_some_and(|v| v > 1)
        {
            return Err(SyncError::NewerApp);
        }
        let content = match (change["sealed"] == true, self.sealed, key) {
            (true, true, Some(key)) => key.open(generation, name, body).ok().map(|c| c.to_vec()),
            (false, false, _) => body
                .strip_prefix("1:")
                .map(|c| c.as_bytes().to_vec())
                .filter(|c| open_name(generation, c) == name),
            // Something open where everything is sealed is not this person's own, whatever it says.
            _ => None,
        };
        Ok(content.filter(|c| P::key_of(c).is_some()))
    }

    fn send(
        &mut self,
        cloud: &mut dyn Cloud,
        key: Option<&AccountKey>,
        items: &[Item],
        done: &mut Synced,
    ) -> Result<(), SyncError> {
        let (generation, cursor, _, _) = self.place()?;
        let mut changes = Vec::new();
        for item in items {
            let (name, body) = match (self.sealed, key) {
                (true, Some(key)) => {
                    let name = key.name(generation, &item.content);
                    let body = key.seal(generation, &name, &item.content)?;
                    (name, body)
                }
                (true, None) => return Err(SyncError::Locked),
                (false, _) => {
                    let text =
                        std::str::from_utf8(&item.content).map_err(|_| SyncError::Disk("not text".into()))?;
                    (open_name(generation, &item.content), format!("1:{text}"))
                }
            };
            changes.push(json!({ "id": name, "sealed": self.sealed, "body": body }));
        }
        let said = cloud.call(
            "vault_push",
            json!({ "generation": generation, "changes": changes }),
        )?;
        if said["stale"] == true {
            return self.follow_clear(number(&said, "generation")?, done);
        }
        let head = number(&said, "head")?;
        let contents: Vec<Vec<u8>> = items.iter().map(|i| i.content.clone()).collect();
        // Nothing of anyone else's came in between, so there is no need to read these back.
        let alone = (head == cursor + items.len() as i64).then_some(head);
        self.confirm(&contents, alone, &[])?;
        done.sent += items.len();
        Ok(())
    }

    /// The server has these. An item that has since become something else here still waits.
    fn confirm(
        &mut self,
        contents: &[Vec<u8>],
        cursor: Option<i64>,
        bad: &[(i64, String)],
    ) -> Result<(), SyncError> {
        let tx = self.db.transaction()?;
        for content in contents {
            if let Some(key) = P::key_of(content) {
                tx.execute("INSERT INTO confirmed VALUES (?1, ?2) ON CONFLICT(key) DO UPDATE SET digest = excluded.digest", params![key, digest(content)])?;
            }
        }
        for (seq, name) in bad {
            tx.execute(
                "INSERT OR IGNORE INTO damaged VALUES (?1, ?2)",
                params![seq, name],
            )?;
        }
        if let Some(cursor) = cursor {
            tx.execute("UPDATE place SET cursor = ?1", params![cursor])?;
        }
        tx.commit()?;
        Ok(())
    }

    /// Adds what a store made before there was an account holds. That store is only read.
    pub fn bring_in(&mut self, items: &[Item]) -> Result<(), SyncError> {
        let contents: Vec<Vec<u8>> = items.iter().map(|i| i.content.clone()).collect();
        self.product.apply(&contents).map_err(SyncError::Disk)
    }

    pub fn held(&self) -> Result<Vec<Held>, SyncError> {
        let mut all = Vec::new();
        for entry in fs::read_dir(&self.folder)?.flatten() {
            if entry.file_name().to_string_lossy().starts_with("held-")
                && entry.path().extension().is_some_and(|e| e == "json")
            {
                let text: Vec<String> =
                    serde_json::from_slice(&fs::read(entry.path())?).map_err(|_| SyncError::Nonsense)?;
                let contents = text
                    .iter()
                    .map(|t| unhex(t))
                    .collect::<Option<_>>()
                    .ok_or(SyncError::Nonsense)?;
                all.push(Held {
                    file: entry.path(),
                    contents,
                });
            }
        }
        Ok(all)
    }

    /// The person wants these back in the history.
    pub fn put_back(&mut self, held: &Held) -> Result<(), SyncError> {
        self.product.apply(&held.contents).map_err(SyncError::Disk)?;
        Ok(fs::remove_file(&held.file)?)
    }

    /// Takes this device's copy away. With something unsent it does nothing and says how much, unless
    /// the person chose to lose it.
    pub fn remove_this_copy(self, lose_unsent: bool) -> Result<(), usize> {
        let waiting = self.waiting().unwrap_or(1)
            + self
                .held()
                .map_or(1, |h| h.iter().map(|h| h.contents.len()).sum());
        if waiting > 0 && !lose_unsent {
            return Err(waiting);
        }
        let folder = self.folder.clone();
        drop(self);
        fs::remove_dir_all(folder).map_err(|_| waiting)
    }

    pub fn last_confirmed(&self) -> Result<(i64, i64), SyncError> {
        self.place()
            .map(|(generation, cursor, _, _)| (generation, cursor))
    }

    #[doc(hidden)]
    pub fn damaged_names(&self) -> Result<Option<String>, SyncError> {
        Ok(self
            .db
            .query_row("SELECT name FROM damaged ORDER BY seq LIMIT 1", [], |r| r.get(0))
            .optional()?)
    }
}

fn digest(content: &[u8]) -> String {
    hex(&Sha256::digest(content))
}

fn open_name(generation: i64, content: &[u8]) -> String {
    hex(&Sha256::new()
        .chain_update(generation.to_be_bytes())
        .chain_update(content)
        .finalize())
}

fn number(said: &Value, name: &str) -> Result<i64, SyncError> {
    said.get(name).and_then(Value::as_i64).ok_or(SyncError::Nonsense)
}

fn write_whole(path: &Path, bytes: &[u8]) -> std::io::Result<()> {
    let coming = path.with_extension("coming");
    let mut file = fs::File::create(&coming)?;
    file.write_all(bytes)?;
    file.sync_all()?;
    fs::rename(&coming, path)?;
    path.parent()
        .map_or(Ok(()), |dir| fs::File::open(dir)?.sync_all())
}

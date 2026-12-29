use std::collections::{HashMap, HashSet};
use std::fs;
use std::io::Write;
use std::path::{Path, PathBuf};

use rusqlite::{Connection, params};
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
    /// What the person chose, such as whether notes travel. The account keeps it for every folder it opens.
    type Settings;
    fn open(folder: &Path, settings: &Self::Settings) -> Result<Self, String>;
    fn items(&self) -> Result<Vec<Item>, String>;
    /// Merges items in, all or none. Doing it twice, late or in another order comes to the same.
    /// False, and nothing changed, when the store was cleared since it said `clears`.
    fn apply(&mut self, contents: &[Vec<u8>], clears: &[String]) -> Result<bool, String>;
    /// Which item a content is. None when it is not one of this product's.
    fn key_of(content: &[u8]) -> Option<String>;
    /// A name for each time this store was cleared, given in the clear itself and never used twice.
    fn clears(&self) -> Result<Vec<String>, String>;
    /// A word left in the store itself, to tell it from an older copy put in its place. A store that
    /// only ever adds needs none: what is missing from it shows.
    fn mark(&self) -> Result<Option<String>, String> {
        Ok(None)
    }
    fn set_mark(&mut self, _mark: &str) -> Result<(), String> {
        Ok(())
    }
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
    /// The server says the account was cleared and cannot show that a device with the key did it.
    #[error("the server says this was cleared and nothing of yours did that; nothing here was touched")]
    ClearNotProven,
    #[error("this sign-in is another person's; nothing was read, and nothing of theirs is here")]
    WrongPerson,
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
    /// Changes set aside because of a clear: ones never sent when the account was cleared elsewhere, or
    /// ones from another device that a clear made here had not seen.
    pub set_aside: usize,
}

impl Synced {
    pub fn everything(&self) -> bool {
        self.damaged == 0
    }
}

/// What a clear could not have meant, since whoever cleared had not seen it. It is not in the history
/// and goes back only when the person says so.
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
    settings: P::Settings,
    pub product: P,
}

struct Place {
    generation: i64,
    cursor: i64,
    /// Every change up to `cursor`, chained. The same as the server's, or one of the two is not what it was.
    link: String,
    folder: i64,
    mark: Option<String>,
}

/// What one read of the server came to.
enum Page {
    /// The history this device read is gone, by clears that a device with the key made.
    Cleared(i64),
    /// The server has another history under the same number.
    Another,
    Changes(Changes),
}

struct Changes {
    good: Vec<Vec<u8>>,
    bad: Vec<(i64, String)>,
    cursor: i64,
    link: String,
    more: bool,
}

const PAGE: usize = 200;
const FORGET: &str = "DELETE FROM confirmed; DELETE FROM offered; DELETE FROM damaged;";

impl<P: Product> Account<P> {
    /// `sealed` is the product's rule, not a choice: a sealed product never sends or reads anything open.
    pub fn open(
        home: &Path,
        scope: Scope,
        sealed: bool,
        settings: P::Settings,
    ) -> Result<Account<P>, SyncError> {
        let folder = home.join(hex(
            &Sha256::digest(json!([scope.app, scope.person]).to_string())[..16]
        ));
        fs::create_dir_all(&folder)?;
        let db = Connection::open(folder.join("sync.db"))?;
        db.pragma_update(None, "journal_mode", "WAL")?;
        db.pragma_update(None, "synchronous", "FULL")?;
        // `told`: clears the server knows of. `offered`: what this device sent of this generation.
        db.execute_batch(
            "CREATE TABLE IF NOT EXISTS place (only_row INTEGER PRIMARY KEY CHECK (only_row = 1),
                 generation INTEGER NOT NULL, cursor INTEGER NOT NULL, link TEXT NOT NULL,
                 folder INTEGER NOT NULL, mark TEXT);
             INSERT OR IGNORE INTO place VALUES (1, 1, 0, '', 1, NULL);
             CREATE TABLE IF NOT EXISTS told (clear TEXT PRIMARY KEY) WITHOUT ROWID;
             CREATE TABLE IF NOT EXISTS confirmed (key TEXT PRIMARY KEY, digest TEXT NOT NULL) WITHOUT ROWID;
             CREATE TABLE IF NOT EXISTS offered (digest TEXT PRIMARY KEY) WITHOUT ROWID;
             CREATE TABLE IF NOT EXISTS damaged (seq INTEGER PRIMARY KEY, name TEXT NOT NULL);",
        )?;
        let current: i64 = db.query_row("SELECT folder FROM place", [], |r| r.get(0))?;
        // What a kill left behind: older histories were cleared, a newer one was never begun, and a file
        // that was still being written holds words nobody will look for there.
        for entry in fs::read_dir(&folder)?.flatten() {
            let name = entry.file_name().to_string_lossy().into_owned();
            if name
                .strip_prefix("history-")
                .is_some_and(|n| n != current.to_string())
            {
                fs::remove_dir_all(entry.path())?;
            } else if name.ends_with(".coming") {
                fs::remove_file(entry.path())?;
            }
        }
        let product = Self::product_at(&folder, current, &settings)?;
        Ok(Account {
            scope,
            sealed,
            folder,
            db,
            settings,
            product,
        })
    }

    fn product_at(folder: &Path, number: i64, settings: &P::Settings) -> Result<P, SyncError> {
        let at = folder.join(format!("history-{number}"));
        fs::create_dir_all(&at)?;
        P::open(&at, settings).map_err(SyncError::Disk)
    }

    fn place(&self) -> Result<Place, SyncError> {
        Ok(self.db.query_row(
            "SELECT generation, cursor, link, folder, mark FROM place",
            [],
            |r| {
                Ok(Place {
                    generation: r.get(0)?,
                    cursor: r.get(1)?,
                    link: r.get(2)?,
                    folder: r.get(3)?,
                    mark: r.get(4)?,
                })
            },
        )?)
    }

    fn clears(&self) -> Result<Vec<String>, SyncError> {
        self.product.clears().map_err(SyncError::Disk)
    }

    /// Clears made here that the server has not confirmed, oldest first.
    fn untold(&self) -> Result<Vec<String>, SyncError> {
        let mut known = self.db.prepare("SELECT 1 FROM told WHERE clear = ?1")?;
        let mut left = Vec::new();
        for clear in self.clears()? {
            if !known.exists(params![clear])? {
                left.push(clear);
            }
        }
        Ok(left)
    }

    /// The history this device is in, and the last change of it that it has read.
    pub fn last_confirmed(&self) -> Result<(i64, i64), SyncError> {
        self.place().map(|p| (p.generation, p.cursor))
    }

    /// What is saved here and not confirmed by the server, a clear among it.
    pub fn waiting(&self) -> Result<usize, SyncError> {
        Ok(self.unconfirmed()?.len() + self.untold()?.len())
    }

    /// Items never go from a store except in a clear, which is told of first. One that did, or a mark
    /// that is not the last one left, means the store came back from an older copy, and what it lost is
    /// behind the place already read to.
    fn went_back(&self) -> Result<bool, SyncError> {
        if self.product.mark().map_err(SyncError::Disk)? != self.place()?.mark {
            return Ok(true);
        }
        let items = self.product.items().map_err(SyncError::Disk)?;
        let here: HashSet<String> = items.into_iter().map(|i| i.key).collect();
        let mut statement = self.db.prepare("SELECT key FROM confirmed")?;
        let known: Vec<String> = statement.query_map([], |r| r.get(0))?.collect::<Result<_, _>>()?;
        Ok(known.iter().any(|key| !here.contains(key)))
    }

    fn unconfirmed(&self) -> Result<Vec<Item>, SyncError> {
        let mut statement = self.db.prepare("SELECT key, digest FROM confirmed")?;
        let rows = statement.query_map([], |r| Ok((r.get(0)?, r.get(1)?)))?;
        let known: HashMap<String, String> = rows.collect::<Result<_, _>>()?;
        let items = self.product.items().map_err(SyncError::Disk)?;
        Ok(items
            .into_iter()
            .filter(|i| known.get(&i.key) != Some(&digest(&i.content)))
            .collect())
    }

    /// Everything both ways. Killed or cut off anywhere, the next one does the rest. When it comes back
    /// well, this device has read all the server has, the server has all this device has, and every
    /// clear made here is told of, one made while it ran among them.
    pub fn sync(&mut self, cloud: &mut dyn Cloud, key: Option<&AccountKey>) -> Result<Synced, SyncError> {
        if self.sealed && key.is_none() {
            return Err(SyncError::Locked);
        }
        if key.is_some_and(|k| *k.scope() != self.scope) {
            return Err(KeyError::KeyChanged.into());
        }
        let mut done = Synced::default();
        let untold = self.untold()?;
        if !untold.is_empty() {
            self.forget_held_but(&untold)?;
        }
        loop {
            if let Some(clear) = self.untold()?.first() {
                self.tell_of(cloud, key, clear, &mut done)?;
                continue;
            }
            if self.went_back()? {
                self.read_again()?;
            }
            if !self.receive(cloud, key, &mut done)? {
                continue;
            }
            let waiting = self.unconfirmed()?;
            if !waiting.is_empty() {
                self.send(cloud, key, &waiting[..waiting.len().min(PAGE)], &mut done)?;
            } else if self.untold()?.is_empty() {
                break;
            }
        }
        done.damaged =
            self.db
                .query_row("SELECT count(*) FROM damaged", [], |r| r.get::<_, i64>(0))? as usize;
        Ok(done)
    }

    /// Tells of one clear made here. Its name is the clear's own, so an answer that was lost is
    /// recognised and asking again clears nothing written since. What other devices saved that this one
    /// had not seen is put aside first, and the server clears only if that was all of it.
    fn tell_of(
        &mut self,
        cloud: &mut dyn Cloud,
        key: Option<&AccountKey>,
        clear: &str,
        done: &mut Synced,
    ) -> Result<(), SyncError> {
        let key = key.ok_or(SyncError::ClearNotProven)?;
        let place = self.place()?;
        let name = hex(&Sha256::digest(
            json!([self.scope.app, self.scope.person, clear]).to_string(),
        ));
        let (mut cursor, mut link, mut unseen) = (place.cursor, place.link, Vec::new());
        let now = loop {
            match self.page(cloud, Some(key), place.generation, cursor, &link)? {
                // Perhaps by this very clear, whose answer was lost. Asking says.
                Page::Cleared(_) => {}
                Page::Another => {
                    (cursor, link) = (0, String::new());
                    continue;
                }
                Page::Changes(page) => {
                    (cursor, link) = (page.cursor, page.link);
                    for content in page.good {
                        if !self.known_here(&content)? {
                            unseen.push(content);
                        }
                    }
                    if page.more {
                        continue;
                    }
                    if !unseen.is_empty() {
                        done.set_aside += self.hold(clear, &unseen)?;
                    }
                }
            }
            let asked = json!({ "generation": place.generation, "reset_id": name, "seen": cursor,
                "proof": key.clear_proof(place.generation, &name) });
            let said = self.ask(cloud, "vault_reset", asked)?;
            if said["behind"] != true {
                let now = number(&said, "generation")?;
                break (said["made"] == now && now == place.generation + 1).then_some(now);
            }
        };
        let Some(now) = now else {
            // Another device cleared after this one's history began.
            return match self.page(cloud, Some(key), place.generation, cursor, &link)? {
                Page::Cleared(now) => self.follow_clear(now, Some(clear), done),
                _ => Err(SyncError::Nonsense),
            };
        };
        let tx = self.db.transaction()?;
        tx.execute(
            "UPDATE place SET generation = ?1, cursor = 0, link = ''",
            params![now],
        )?;
        tx.execute("INSERT OR IGNORE INTO told VALUES (?1)", params![clear])?;
        tx.execute_batch(FORGET)?;
        tx.commit()?;
        Ok(())
    }

    /// Whether this device had this very content, sent or read, in this generation.
    fn known_here(&self, content: &[u8]) -> Result<bool, SyncError> {
        Ok(self.db.query_row(
            "SELECT EXISTS (SELECT 1 FROM offered WHERE digest = ?1) OR EXISTS (SELECT 1 FROM confirmed WHERE digest = ?1)",
            params![digest(content)],
            |r| r.get(0),
        )?)
    }

    /// The account was cleared elsewhere, by a device that has the key. What was never sent is put aside
    /// first, then a new empty history takes this one's place in one step, and only then does the old
    /// one go. `clear` is one made here that this overtook.
    fn follow_clear(&mut self, now: i64, clear: Option<&str>, done: &mut Synced) -> Result<(), SyncError> {
        let folder = self.place()?.folder;
        let unsent: Vec<Vec<u8>> = self.unconfirmed()?.into_iter().map(|i| i.content).collect();
        if !unsent.is_empty() {
            done.set_aside += self.hold(&format!("elsewhere-{now}"), &unsent)?;
        }
        let next = Self::product_at(&self.folder, folder + 1, &self.settings)?;
        let mark = next.mark().map_err(SyncError::Disk)?;
        let tx = self.db.transaction()?;
        tx.execute(
            "UPDATE place SET generation = ?1, cursor = 0, link = '', folder = ?2, mark = ?3",
            params![now, folder + 1, mark],
        )?;
        if let Some(clear) = clear {
            tx.execute("INSERT OR IGNORE INTO told VALUES (?1)", params![clear])?;
        }
        tx.execute_batch(FORGET)?;
        tx.commit()?;
        self.product = next;
        fs::remove_dir_all(self.folder.join(format!("history-{folder}")))?;
        Ok(())
    }

    /// One request, and the server's word for whose session it was asked in.
    fn ask(&self, cloud: &mut dyn Cloud, function: &str, arguments: Value) -> Result<Value, SyncError> {
        let said = cloud.call(function, arguments)?;
        if said["person"] == self.scope.person.as_str() {
            Ok(said)
        } else {
            Err(SyncError::WrongPerson)
        }
    }

    /// Reads one page after `cursor`, and checks that it follows from what was read before.
    fn page(
        &self,
        cloud: &mut dyn Cloud,
        key: Option<&AccountKey>,
        generation: i64,
        cursor: i64,
        link: &str,
    ) -> Result<Page, SyncError> {
        let said = self.ask(
            cloud,
            "vault_pull",
            json!({ "generation": generation, "after": cursor, "most": PAGE }),
        )?;
        if said["stale"] == true {
            let now = number(&said, "generation")?;
            if now < generation {
                return Err(SyncError::ServerBehind);
            }
            let key = key.ok_or(SyncError::ClearNotProven)?;
            let mut from = generation;
            for clear in said["clears"].as_array().ok_or(SyncError::ClearNotProven)? {
                let name = clear["reset_id"].as_str().unwrap_or_default();
                if number(clear, "generation")? != from + 1 || clear["proof"] != key.clear_proof(from, name) {
                    return Err(SyncError::ClearNotProven);
                }
                from += 1;
            }
            return if from == now {
                Ok(Page::Cleared(now))
            } else {
                Err(SyncError::ClearNotProven)
            };
        }
        if said["at"] != link {
            // At the start both are empty, whatever the server holds.
            return if cursor == 0 {
                Err(SyncError::Nonsense)
            } else {
                Ok(Page::Another)
            };
        }
        let head = number(&said, "head")?;
        let changes = said["changes"].as_array().ok_or(SyncError::Nonsense)?;
        let mut page = Changes {
            good: Vec::new(),
            bad: Vec::new(),
            cursor,
            link: link.to_owned(),
            more: false,
        };
        for change in changes {
            let (seq, name) = (
                number(change, "seq")?,
                change["id"].as_str().ok_or(SyncError::Nonsense)?,
            );
            // Numbers have no gaps, so a missing one is a change being kept from this device.
            if seq != page.cursor + 1 {
                return Err(SyncError::Nonsense);
            }
            page.cursor = seq;
            page.link = chain(&page.link, name);
            match self.read(key, generation, name, change)? {
                Some(content) => page.good.push(content),
                None => page.bad.push((seq, name.to_owned())),
            }
        }
        if page.cursor > head || (changes.is_empty() && cursor != head) {
            return Err(SyncError::Nonsense);
        }
        page.more = page.cursor < head;
        Ok(Page::Changes(page))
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

    /// Reads all there is. False when something else has to be seen to first.
    fn receive(
        &mut self,
        cloud: &mut dyn Cloud,
        key: Option<&AccountKey>,
        done: &mut Synced,
    ) -> Result<bool, SyncError> {
        loop {
            let place = self.place()?;
            let clears = self.clears()?;
            match self.page(cloud, key, place.generation, place.cursor, &place.link)? {
                Page::Cleared(now) => {
                    self.follow_clear(now, None, done)?;
                    return Ok(false);
                }
                Page::Another => {
                    // Not the history this device read: put back from a backup, or cut. It is read from
                    // the start, and everything here is offered again.
                    let tx = self.db.transaction()?;
                    tx.execute("UPDATE place SET cursor = 0, link = ''", [])?;
                    tx.execute_batch(FORGET)?;
                    tx.commit()?;
                }
                Page::Changes(page) => {
                    // The history first, then the place in it: killed in between, the same page is read
                    // again.
                    if !page.good.is_empty()
                        && !self.product.apply(&page.good, &clears).map_err(SyncError::Disk)?
                    {
                        return Ok(false);
                    }
                    if page.cursor != place.cursor {
                        self.confirm(&page.good, Some((page.cursor, &page.link)), &page.bad)?;
                    }
                    done.received += page.good.len();
                    if !page.more {
                        return Ok(true);
                    }
                }
            }
        }
    }

    fn send(
        &mut self,
        cloud: &mut dyn Cloud,
        key: Option<&AccountKey>,
        items: &[Item],
        done: &mut Synced,
    ) -> Result<(), SyncError> {
        let place = self.place()?;
        let (mut changes, mut link) = (Vec::new(), place.link.clone());
        for item in items {
            let (name, body) = match (self.sealed, key) {
                (true, Some(key)) => {
                    let name = key.name(place.generation, &item.content);
                    let body = key.seal(place.generation, &name, &item.content)?;
                    (name, body)
                }
                (true, None) => return Err(SyncError::Locked),
                (false, _) => {
                    let text = std::str::from_utf8(&item.content)
                        .map_err(|_| SyncError::Disk("an item that is not text".into()))?;
                    (open_name(place.generation, &item.content), format!("1:{text}"))
                }
            };
            link = chain(&link, &name);
            changes.push(json!({ "id": name, "sealed": self.sealed, "body": body }));
        }
        let tx = self.db.transaction()?;
        for item in items {
            tx.execute(
                "INSERT OR IGNORE INTO offered VALUES (?1)",
                params![digest(&item.content)],
            )?;
        }
        tx.commit()?;
        let said = self.ask(
            cloud,
            "vault_push",
            json!({ "generation": place.generation, "changes": changes }),
        )?;
        if said["stale"] == true {
            // Cleared in the meantime. The next read says by whom, and none of this counts as sent.
            return Ok(());
        }
        let (head, sent) = (number(&said, "head")?, items.len() as i64);
        let contents: Vec<Vec<u8>> = items.iter().map(|i| i.content.clone()).collect();
        // Every one was new and nothing of anyone else's came in between, so there is no need to read
        // these back.
        let alone = number(&said, "added")? == sent && head == place.cursor + sent;
        self.confirm(&contents, alone.then_some((head, link.as_str())), &[])?;
        done.sent += items.len();
        Ok(())
    }

    /// The server has these. An item that has since become something else here still waits.
    fn confirm(
        &mut self,
        contents: &[Vec<u8>],
        to: Option<(i64, &str)>,
        bad: &[(i64, String)],
    ) -> Result<(), SyncError> {
        let mark = self.new_mark()?;
        let tx = self.db.transaction()?;
        tx.execute("UPDATE place SET mark = ?1", params![mark])?;
        for content in contents {
            if let Some(key) = P::key_of(content) {
                tx.execute(
                    "INSERT INTO confirmed VALUES (?1, ?2) ON CONFLICT(key) DO UPDATE SET digest = excluded.digest",
                    params![key, digest(content)],
                )?;
            }
        }
        for (seq, name) in bad {
            tx.execute(
                "INSERT OR IGNORE INTO damaged VALUES (?1, ?2)",
                params![seq, name],
            )?;
        }
        if let Some((cursor, link)) = to {
            tx.execute("UPDATE place SET cursor = ?1, link = ?2", params![cursor, link])?;
        }
        tx.commit()?;
        Ok(())
    }

    /// A new mark in the store before the place moves on, so an older copy of the store has an older one.
    /// Killed in between, the marks differ and everything is read once more, which does no harm.
    fn new_mark(&mut self) -> Result<Option<String>, SyncError> {
        let mut bytes = [0u8; 16];
        getrandom::fill(&mut bytes).map_err(|_| KeyError::NoRandomness)?;
        self.product.set_mark(&hex(&bytes)).map_err(SyncError::Disk)?;
        self.product.mark().map_err(SyncError::Disk)
    }

    /// Reads the history from the start, over a store that came back from an older copy of itself.
    fn read_again(&mut self) -> Result<(), SyncError> {
        let mark = self.new_mark()?;
        let tx = self.db.transaction()?;
        tx.execute("UPDATE place SET cursor = 0, link = '', mark = ?1", params![mark])?;
        tx.execute_batch("DELETE FROM confirmed; DELETE FROM damaged;")?;
        tx.commit()?;
        Ok(())
    }

    /// Adds what a store made before there was an account holds. That store is only read.
    pub fn bring_in(&mut self, items: &[Item]) -> Result<(), SyncError> {
        let contents: Vec<Vec<u8>> = items.iter().map(|i| i.content.clone()).collect();
        self.add(&contents)
    }

    fn add(&mut self, contents: &[Vec<u8>]) -> Result<(), SyncError> {
        let clears = self.clears()?;
        if self.product.apply(contents, &clears).map_err(SyncError::Disk)? {
            Ok(())
        } else {
            Err(SyncError::Disk("everything was cleared just now".into()))
        }
    }

    /// Puts contents aside for `reason`, beside what was put aside for it before. How many are new.
    fn hold(&self, reason: &str, contents: &[Vec<u8>]) -> Result<usize, SyncError> {
        let file = self.folder.join(format!("held-{reason}.json"));
        let mut all = if file.exists() {
            read_held(&file)?
        } else {
            Vec::new()
        };
        let before = all.len();
        for content in contents {
            if !all.contains(content) {
                all.push(content.clone());
            }
        }
        let text: Vec<String> = all.iter().map(|c| hex(c)).collect();
        write_whole(&file, json!(text).to_string().as_bytes())?;
        Ok(all.len() - before)
    }

    /// Clear All Data takes what was put aside too, except what is put aside for that very clear.
    fn forget_held_but(&self, clears: &[String]) -> Result<(), SyncError> {
        for held in self.held()? {
            let name = held
                .file
                .file_stem()
                .map(|n| n.to_string_lossy().into_owned())
                .unwrap_or_default();
            if !clears.iter().any(|clear| name == format!("held-{clear}")) {
                fs::remove_file(&held.file)?;
            }
        }
        Ok(())
    }

    pub fn held(&self) -> Result<Vec<Held>, SyncError> {
        let mut all = Vec::new();
        for entry in fs::read_dir(&self.folder)?.flatten() {
            let path = entry.path();
            if entry.file_name().to_string_lossy().starts_with("held-")
                && path.extension().is_some_and(|e| e == "json")
            {
                all.push(Held {
                    contents: read_held(&path)?,
                    file: path,
                });
            }
        }
        Ok(all)
    }

    /// The person wants these back in the history.
    pub fn put_back(&mut self, held: &Held) -> Result<(), SyncError> {
        self.add(&held.contents)?;
        Ok(fs::remove_file(&held.file)?)
    }

    /// Takes this device's copy away. With something unsent it does nothing and says how much, unless
    /// the person chose to lose it.
    pub fn remove_this_copy(self, lose_unsent: bool) -> Result<(), usize> {
        let held = self
            .held()
            .map_or(1, |all| all.iter().map(|h| h.contents.len()).sum());
        let waiting = self.waiting().unwrap_or(1) + held;
        if waiting > 0 && !lose_unsent {
            return Err(waiting);
        }
        let folder = self.folder.clone();
        drop(self);
        fs::remove_dir_all(folder).map_err(|_| waiting)
    }
}

fn digest(content: &[u8]) -> String {
    hex(&Sha256::digest(content))
}

fn chain(link: &str, name: &str) -> String {
    hex(&Sha256::digest(format!("{link}{name}")))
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

fn read_held(file: &Path) -> Result<Vec<Vec<u8>>, SyncError> {
    let text: Vec<String> = serde_json::from_slice(&fs::read(file)?).map_err(|_| SyncError::Nonsense)?;
    text.iter()
        .map(|t| unhex(t))
        .collect::<Option<_>>()
        .ok_or(SyncError::Nonsense)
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

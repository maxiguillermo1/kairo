use std::collections::{HashMap, HashSet};
use std::fs;
use std::io::Write;
use std::path::{Path, PathBuf};

use rusqlite::{Connection, params};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};

use crate::seal::{Terms, hex, turn_over, unhex, uuid};
use crate::{AccountKey, Cloud, CloudError, KeyError, Ring, Scope};

/// One thing a product holds, whole, as it is now.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Item {
    /// What it is, the same on every device: a day, an answer.
    pub key: String,
    pub content: Vec<u8>,
}

/// A product's own store, in a folder of its own.
pub trait Product: Sized {
    /// Whether everything of it is private. Where some is, `is_private` says which.
    const ALL_PRIVATE: bool = true;
    fn is_private(_content: &[u8]) -> bool {
        Self::ALL_PRIVATE
    }
    /// `terms` is what the person agreed to have on the server, such as whether notes travel, in the
    /// product's own words. Empty until they said.
    fn open(folder: &Path, terms: &str) -> Result<Self, String>;
    fn set_terms(&mut self, _terms: &str) {}
    /// What goes to the server, as the person agreed.
    fn items(&self) -> Result<Vec<Item>, String>;
    /// The same with what they chose to keep off the server. It is what a device would lose.
    fn whole_items(&self) -> Result<Vec<Item>, String> {
        self.items()
    }
    /// A content as it would go under other terms. Knowing it whole is knowing these too.
    fn lesser(_content: &[u8]) -> Option<Vec<u8>> {
        None
    }
    /// A content as the person agrees to have it on the server now.
    fn as_agreed(&self, content: Vec<u8>) -> Vec<u8> {
        content
    }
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
    /// The server says the account was cleared or given a new key, and cannot show that a device with the
    /// key did it.
    #[error("the server says this was changed and nothing of yours did that; nothing here was touched")]
    StepNotProven,
    #[error("this sign-in is another person's; nothing was read, and nothing of theirs is here")]
    WrongPerson,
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
#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct Synced {
    pub received: usize,
    pub sent: usize,
    /// Changes the server holds that could not be opened. They are counted, not hidden.
    pub damaged: usize,
    /// Changes set aside because of a clear: ones never sent when the account was cleared elsewhere, or
    /// ones from another device that a clear made here had not seen.
    pub set_aside: usize,
    /// Private changes this device cannot open or send until it is unlocked.
    pub locked: usize,
    /// Changes a newer version of the app wrote, which this one cannot read.
    pub newer: usize,
    /// The server keeps changes beside the history that this device has no key for. `open_older` opens them
    /// with the recovery key, and `let_go_of_older` gives them up. Until one of the two they stay there, also
    /// after a clear or when notes are taken back, so the person is told.
    pub older: bool,
    /// Someone who was not on a trusted device asked to delete the account, which happens then unless a
    /// trusted device keeps it. The person is always told.
    pub deleting: Option<String>,
}

impl Synced {
    pub fn everything(&self) -> bool {
        self.damaged == 0 && self.locked == 0 && self.newer == 0 && !self.older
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
    folder: PathBuf,
    db: Connection,
    pub product: P,
}

struct Place {
    generation: i64,
    cursor: i64,
    /// Every change up to `cursor`, chained. The same as the server's, or one of the two is not what it was.
    link: String,
    folder: i64,
    mark: Option<String>,
    /// The key of this generation, and the step that led to it.
    key: Option<String>,
    step: String,
    /// What the person agreed to, and which of their choices the server has: none until it said.
    terms: Terms,
    server_terms: Option<Terms>,
}

/// Where the server is when that is behind this device: put back from a backup, on the way this device came.
struct Behind {
    spot: Spot,
    /// Whether this device came past a clear since.
    cleared: bool,
}

/// One history on the server: its number, its key and the step that led to it.
#[derive(Clone)]
struct Spot {
    generation: i64,
    key: Option<String>,
    step: String,
}

/// What one read of the server came to.
enum Page {
    /// The history has moved on, by steps a device with the key made.
    Moved(Moved),
    /// The server has another history under the same number.
    Another,
    /// The server is where this device was before.
    Behind(Behind),
    Changes(Changes),
}

struct Moved {
    to: Spot,
    /// What is here is not what is there: someone cleared, or this device cannot tell (`anew`).
    cleared: bool,
    anew: bool,
    /// The histories part before the one this device is in, so what it had confirmed may be in neither.
    parted: Option<i64>,
    steps: Vec<Value>,
}

struct Changes {
    good: Vec<Vec<u8>>,
    bad: Vec<(i64, String)>,
    cursor: i64,
    link: String,
    more: bool,
    /// Sealed ones this device has no key for yet.
    locked: Vec<i64>,
    newer: Vec<i64>,
    about: About,
}

/// Changes that are on the account and not in its history.
struct Old {
    id: String,
    /// They were there when the person cleared, and whoever cleared could not read them.
    cleared: bool,
    newer: usize,
    /// None without the key they were sealed with.
    contents: Option<Vec<Vec<u8>>>,
}

/// What every answer says beside the changes.
struct About {
    spot: Spot,
    sealed_terms: Option<String>,
    rotate: bool,
    /// Something is kept beside the history.
    older: bool,
    /// Every step the account took, told to a device that is new to it.
    steps: Vec<Value>,
    deleting: Option<String>,
}

const PAGE: usize = 200;
const MOST_ROUNDS: usize = 10_000;
/// How far a log may outgrow twice what it says before it is written out again.
const SLACK: i64 = 500;
/// Times in one sync that a device makes a new key because others did. More is the server asking for it.
const MOST_NEW_KEYS: usize = 20;
/// The newest form of a change this version reads.
const FORMAT: u32 = 1;
/// Of the server's log: which of it this device has. Read anew with every generation.
const FORGET: &str = "DELETE FROM confirmed; DELETE FROM damaged; DELETE FROM locked; DELETE FROM newer;";
/// Of the history itself: what this device ever had of it. Only a clear ends that.
const FORGET_ALL: &str = "DELETE FROM confirmed; DELETE FROM damaged; DELETE FROM locked;
     DELETE FROM newer; DELETE FROM had;";

impl Place {
    fn spot(&self) -> Spot {
        Spot {
            generation: self.generation,
            key: self.key.clone(),
            step: self.step.clone(),
        }
    }

    /// Whether the person chose something the server does not have.
    fn has_news(&self) -> bool {
        self.server_terms
            .as_ref()
            .is_some_and(|there| *there != self.terms)
    }
}

fn read_place(db: &Connection) -> rusqlite::Result<Place> {
    let sql = "SELECT generation, cursor, link, folder, mark, key, step, terms, server_terms FROM place";
    db.query_row(sql, [], |r| {
        Ok(Place {
            generation: r.get(0)?,
            cursor: r.get(1)?,
            link: r.get(2)?,
            folder: r.get(3)?,
            mark: r.get(4)?,
            key: r.get(5)?,
            step: r.get(6)?,
            terms: serde_json::from_str(&r.get::<_, String>(7)?).unwrap_or_default(),
            server_terms: r
                .get::<_, Option<String>>(8)?
                .and_then(|t| serde_json::from_str(&t).ok()),
        })
    })
}

enum Read {
    Good(Vec<u8>),
    Bad,
    Locked,
    Newer,
}

impl<P: Product> Account<P> {
    pub fn open(home: &Path, scope: Scope) -> Result<Account<P>, SyncError> {
        let folder = home.join(hex(
            &Sha256::digest(json!([scope.app, scope.person]).to_string())[..16]
        ));
        fs::create_dir_all(&folder)?;
        let db = Connection::open(folder.join("sync.db"))?;
        db.pragma_update(None, "journal_mode", "WAL")?;
        db.pragma_update(None, "synchronous", "FULL")?;
        // Generation 0 is a device that has not met the server yet. `told`: clears the server knows of.
        // `swept`: clears that took what was put aside before them. `owed`: clears whose store is gone, still to be told.
        // `had`: everything of this history this device sent or read. `steps`: how it came to this one, for a
        // server that forgot.
        db.execute_batch(
            "CREATE TABLE IF NOT EXISTS place (only_row INTEGER PRIMARY KEY CHECK (only_row = 1),
                 generation INTEGER NOT NULL, cursor INTEGER NOT NULL, link TEXT NOT NULL,
                 folder INTEGER NOT NULL, mark TEXT, key TEXT, step TEXT NOT NULL,
                 terms TEXT NOT NULL, server_terms TEXT);
             INSERT OR IGNORE INTO place VALUES (1, 0, 0, '', 1, NULL, NULL, '', '', NULL);
             CREATE TABLE IF NOT EXISTS swept (clear TEXT PRIMARY KEY) WITHOUT ROWID;
             CREATE TABLE IF NOT EXISTS owed (clear TEXT PRIMARY KEY) WITHOUT ROWID;
             CREATE TABLE IF NOT EXISTS told (clear TEXT PRIMARY KEY) WITHOUT ROWID;
             CREATE TABLE IF NOT EXISTS confirmed (key TEXT PRIMARY KEY, digest TEXT NOT NULL) WITHOUT ROWID;
             CREATE TABLE IF NOT EXISTS had (digest TEXT PRIMARY KEY) WITHOUT ROWID;
             CREATE TABLE IF NOT EXISTS damaged (seq INTEGER PRIMARY KEY, name TEXT NOT NULL);
             CREATE TABLE IF NOT EXISTS locked (seq INTEGER PRIMARY KEY);
             CREATE TABLE IF NOT EXISTS newer (seq INTEGER PRIMARY KEY);
             CREATE TABLE IF NOT EXISTS steps (generation INTEGER PRIMARY KEY, step TEXT NOT NULL);",
        )?;
        let read_by: u32 = db.query_row("PRAGMA user_version", [], |r| r.get(0))?;
        if read_by < FORMAT {
            // This version may read what the last one passed over.
            db.execute_batch(&format!(
                "UPDATE place SET cursor = 0, link = '' WHERE EXISTS (SELECT 1 FROM newer);
                 DELETE FROM newer; PRAGMA user_version = {FORMAT};"
            ))?;
        }
        let place = read_place(&db)?;
        // What a kill left behind: older histories were cleared, a newer one was never begun, and a file
        // that was still being written holds words nobody will look for there.
        for entry in fs::read_dir(&folder)?.flatten() {
            let name = entry.file_name().to_string_lossy().into_owned();
            if name
                .strip_prefix("history-")
                .is_some_and(|n| n != place.folder.to_string())
            {
                fs::remove_dir_all(entry.path())?;
            } else if name.ends_with(".coming") {
                fs::remove_file(entry.path())?;
            }
        }
        let product = Self::product_at(&folder, place.folder, place.terms.text())?;
        Ok(Account {
            scope,
            folder,
            db,
            product,
        })
    }

    fn product_at(folder: &Path, number: i64, terms: &str) -> Result<P, SyncError> {
        let at = folder.join(format!("history-{number}"));
        fs::create_dir_all(&at)?;
        P::open(&at, terms).map_err(SyncError::Disk)
    }

    fn place(&self) -> Result<Place, SyncError> {
        Ok(read_place(&self.db)?)
    }

    fn clears(&self) -> Result<Vec<String>, SyncError> {
        self.product.clears().map_err(SyncError::Disk)
    }

    fn items(&self) -> Result<Vec<Item>, SyncError> {
        self.product.items().map_err(SyncError::Disk)
    }

    /// Clears made here that the server has not confirmed, oldest first.
    fn untold(&self) -> Result<Vec<String>, SyncError> {
        let mut owed = self.db.prepare("SELECT clear FROM owed")?;
        let mut left: Vec<String> = owed.query_map([], |r| r.get(0))?.collect::<Result<_, _>>()?;
        left.extend(self.clears()?);
        let mut known = self.db.prepare("SELECT 1 FROM told WHERE clear = ?1")?;
        let mut untold = Vec::new();
        for clear in left {
            if !known.exists(params![clear])? {
                untold.push(clear);
            }
        }
        Ok(untold)
    }

    /// The history this device is in, and the last change of it that it has read.
    pub fn last_confirmed(&self) -> Result<(i64, i64), SyncError> {
        self.place().map(|p| (p.generation, p.cursor))
    }

    /// What the person agreed to have on the server.
    pub fn terms(&self) -> Result<String, SyncError> {
        self.place().map(|p| p.terms.text().to_owned())
    }

    /// The person changed what they agree to. Here it holds from now on, with no signal too. On the server it
    /// holds when the next sync is through: the history is written out again under the new terms, what they
    /// no longer agree to is gone with the old one, and a device still on the old terms can add nothing.
    /// A choice holds over every one this device knew of. Of two made on two devices that had not heard of
    /// each other, the one that says less holds, so `terms` is asked again after a sync.
    pub fn agree_to(&mut self, terms: &str) -> Result<(), SyncError> {
        let all = self.place()?.terms.and_then(terms)?;
        self.db
            .execute("UPDATE place SET terms = ?1", params![in_words(&all)?])?;
        self.product.set_terms(terms);
        Ok(())
    }

    /// What is saved here for the server and not confirmed by it, a clear and a change of terms among it.
    pub fn waiting(&self) -> Result<usize, SyncError> {
        let place = self.place()?;
        let terms = usize::from(!place.terms.is_empty() && place.server_terms.as_ref() != Some(&place.terms));
        Ok(self.unconfirmed()?.len() + self.untold()?.len() + terms)
    }

    /// What would be lost with this device now: what waits, and what the person chose to keep off the
    /// server. Whole, as it is here.
    fn only_here(&self) -> Result<Vec<Vec<u8>>, SyncError> {
        let mut statement = self.db.prepare("SELECT digest FROM confirmed")?;
        let there: HashSet<String> = statement.query_map([], |r| r.get(0))?.collect::<Result<_, _>>()?;
        let whole = self.product.whole_items().map_err(SyncError::Disk)?;
        Ok(whole
            .into_iter()
            .map(|i| i.content)
            .filter(|c| !there.contains(&digest(c)))
            .collect())
    }

    /// What never left this device, since the last clear.
    fn never_left(&self) -> Result<Vec<Vec<u8>>, SyncError> {
        let mut left = Vec::new();
        for item in self.product.whole_items().map_err(SyncError::Disk)? {
            if !self.known_here(&item.content)? {
                left.push(item.content);
            }
        }
        Ok(left)
    }

    /// Items never go from a store except in a clear, which is told of first. One that did, or a mark
    /// that is not the last one left, means the store came back from an older copy, and what it lost is
    /// behind the place already read to.
    fn went_back(&self) -> Result<bool, SyncError> {
        if self.product.mark().map_err(SyncError::Disk)? != self.place()?.mark {
            return Ok(true);
        }
        let here: HashSet<String> = self.items()?.into_iter().map(|i| i.key).collect();
        let mut statement = self.db.prepare("SELECT key FROM confirmed")?;
        let known: Vec<String> = statement.query_map([], |r| r.get(0))?.collect::<Result<_, _>>()?;
        Ok(known.iter().any(|key| !here.contains(key)))
    }

    fn unconfirmed(&self) -> Result<Vec<Item>, SyncError> {
        let mut statement = self.db.prepare("SELECT key, digest FROM confirmed")?;
        let rows = statement.query_map([], |r| Ok((r.get(0)?, r.get(1)?)))?;
        let known: HashMap<String, String> = rows.collect::<Result<_, _>>()?;
        Ok(self
            .items()?
            .into_iter()
            .filter(|i| known.get(&i.key) != Some(&digest(&i.content)))
            .collect())
    }

    fn count(&self, table: &str) -> Result<usize, SyncError> {
        Ok(self
            .db
            .query_row(&format!("SELECT count(*) FROM {table}"), [], |r| {
                r.get::<_, i64>(0)
            })? as usize)
    }

    /// Everything both ways. Killed or cut off anywhere, the next one does the rest. When it comes back
    /// well, this device has read all the server has, the server has all this device has, and every
    /// clear made here is told of, one made while it ran among them.
    pub fn sync(&mut self, cloud: &mut dyn Cloud, ring: &mut Ring) -> Result<Synced, SyncError> {
        if P::ALL_PRIVATE && ring.key().is_none() {
            return Err(SyncError::Locked);
        }
        if ring.key().is_some_and(|k| *k.scope() != self.scope) {
            return Err(KeyError::KeyChanged.into());
        }
        let (mut done, mut rounds, mut new_keys) = (Synced::default(), 0, 0);
        // Of what is kept beside the history: whether it was looked at, and what was taken in whole.
        let (mut looked, mut taken, mut made_room) = (false, Vec::new(), false);
        self.sweep()?;
        if ring.key().is_some() && self.count("locked")? > 0 {
            // Unlocked since: what was passed over is read now.
            self.read_again()?;
        }
        let about = loop {
            // Every round reads, sends or settles something, unless the server's answers go in a circle.
            rounds += 1;
            if rounds > MOST_ROUNDS {
                return Err(SyncError::Nonsense);
            }
            let met = self.place()?.generation > 0;
            if let Some(clear) = self.untold()?.first().filter(|_| met) {
                self.tell_of(cloud, ring, clear, &mut done)?;
                continue;
            }
            if self.went_back()? {
                self.read_again()?;
            }
            let Some(about) = self.receive(cloud, ring, &mut done)? else {
                continue;
            };
            if !self.untold()?.is_empty() {
                continue;
            }
            let place = self.place()?;
            let unlocked = place.key.as_deref().is_some_and(|k| ring.find(k).is_some());
            if unlocked && (about.rotate || place.has_news()) {
                // Before anything is sent: the old key is known to a device that was put out, and the old
                // terms are not what the person agrees to.
                new_keys += usize::from(about.rotate);
                if new_keys > MOST_NEW_KEYS {
                    return Err(SyncError::Nonsense);
                }
                self.rewrite(cloud, ring, about.rotate, None)?;
                continue;
            }
            if unlocked && about.older && !looked {
                let Some(all) = self.take_olds(cloud, ring, &mut done)? else {
                    continue;
                };
                (looked, taken) = (true, all);
                continue;
            }
            let mut waiting = self.unconfirmed()?;
            waiting.retain(|i| unlocked || !P::is_private(&i.content));
            if !waiting.is_empty() {
                let some = &waiting[..waiting.len().min(PAGE)];
                match self.send(cloud, ring, some, &mut done) {
                    // Old versions take the room. Written out again, there is none of those.
                    Err(SyncError::Cloud(CloudError::Full))
                        if unlocked && !made_room && place.cursor > self.count("confirmed")? as i64 =>
                    {
                        made_room = true;
                        self.rewrite(cloud, ring, false, None)?;
                    }
                    sent => sent?,
                }
            } else if let Some(old) = taken.pop() {
                // All of it is in the history now, or with the person.
                self.ask(cloud, "vault_old_done", json!({ "old_id": old }))?;
            } else if unlocked && self.overgrown(&place)? {
                self.rewrite(cloud, ring, false, None)?;
            } else {
                break about;
            }
        };
        done.damaged = self.count("damaged")?;
        done.locked = self.count("locked")? + self.unconfirmed()?.len();
        done.newer += self.count("newer")?;
        done.older |= about.older && ring.key().is_none();
        done.deleting = about.deleting;
        Ok(done)
    }

    /// Whether most of the log is things that have changed since.
    fn overgrown(&self, place: &Place) -> Result<bool, SyncError> {
        let now = (self.items()?.len() + self.count("newer")?) as i64;
        Ok(place.cursor > now * 2 + SLACK && self.count("locked")? == 0)
    }

    /// Takes in what is kept beside the history, and says what was taken whole. None when the store was
    /// cleared just now.
    fn take_olds(
        &mut self,
        cloud: &mut dyn Cloud,
        ring: &Ring,
        done: &mut Synced,
    ) -> Result<Option<Vec<String>>, SyncError> {
        (done.older, done.newer) = (false, 0);
        // Before anything is fetched, so that a clear made meanwhile is noticed.
        let clears = self.clears()?;
        let mut taken = Vec::new();
        for old in self.olds(cloud, ring)? {
            let Some(contents) = old.contents else {
                done.older = true;
                continue;
            };
            let good: Vec<Vec<u8>> = contents.into_iter().map(|c| self.product.as_agreed(c)).collect();
            if old.cleared {
                done.set_aside += self.hold(&format!("older-{}", old.id), &good)?;
            } else if !good.is_empty() && !self.product.apply(&good, &clears).map_err(SyncError::Disk)? {
                return Ok(None);
            }
            done.newer += old.newer;
            if old.newer == 0 {
                taken.push(old.id);
            }
        }
        Ok(Some(taken))
    }

    /// The person gives up what is beside the history that this device cannot open: they have no recovery
    /// key, or want it gone. How much went.
    pub fn let_go_of_older(&self, cloud: &mut dyn Cloud, ring: &Ring) -> Result<usize, SyncError> {
        let mut gone = 0;
        for old in self
            .olds(cloud, ring)?
            .into_iter()
            .filter(|o| o.contents.is_none())
        {
            self.ask(cloud, "vault_old_done", json!({ "old_id": old.id }))?;
            gone += 1;
        }
        Ok(gone)
    }

    fn olds(&self, cloud: &mut dyn Cloud, ring: &Ring) -> Result<Vec<Old>, SyncError> {
        let said = self.ask(cloud, "vault_olds", json!({}))?;
        let mut all = Vec::new();
        for one in said["olds"].as_array().ok_or(SyncError::Nonsense)? {
            let id = one["old_id"].as_str().ok_or(SyncError::Nonsense)?.to_owned();
            let (generation, cleared) = (number(one, "generation")?, one["cleared"] == true);
            let key = one["key_id"].as_str().and_then(|id| ring.find(id));
            let mut old = Old {
                id,
                cleared,
                newer: 0,
                contents: None,
            };
            if key.is_some() {
                let (mut good, mut cursor) = (Vec::new(), 0);
                loop {
                    let asked = json!({ "old_id": old.id, "after": cursor, "most": PAGE });
                    let said = self.ask(cloud, "vault_old", asked)?;
                    let page = said["changes"].as_array().ok_or(SyncError::Nonsense)?;
                    for change in page {
                        let (seq, name) = (
                            number(change, "seq")?,
                            change["id"].as_str().ok_or(SyncError::Nonsense)?,
                        );
                        if seq <= cursor {
                            return Err(SyncError::Nonsense);
                        }
                        cursor = seq;
                        match self.read(key, generation, name, change)? {
                            Read::Good(content) => good.push(content),
                            Read::Newer => old.newer += 1,
                            // Nothing opens it: this is the key it was sealed with.
                            Read::Bad | Read::Locked => {}
                        }
                    }
                    if page.len() < PAGE {
                        break;
                    }
                }
                old.contents = Some(good);
            }
            all.push(old);
        }
        Ok(all)
    }

    /// Tells of one clear made here. Its name is the clear's own, so an answer that was lost is
    /// recognised and asking again clears nothing written since. What other devices saved that this one
    /// had not seen is put aside first, and the server clears only if that was all of it.
    fn tell_of(
        &mut self,
        cloud: &mut dyn Cloud,
        ring: &mut Ring,
        clear: &str,
        done: &mut Synced,
    ) -> Result<(), SyncError> {
        let place = self.place()?;
        let key_id = place.key.clone().ok_or(SyncError::StepNotProven)?;
        let key = ring.find(&key_id).ok_or(SyncError::StepNotProven)?.clone();
        let name = hex(&Sha256::digest(
            json!([self.scope.app, self.scope.person, clear]).to_string(),
        ));
        let (mut cursor, mut link, mut unseen) = (place.cursor, place.link.clone(), Vec::new());
        // What this device cannot read is not its to clear. It stays for one that can.
        let (mut unread, mut kept) = (self.newer()?, Vec::new());
        let to = place.generation + 1;
        loop {
            let moved = match self.page(cloud, ring, &place.spot(), cursor, &link)? {
                // Perhaps by this very clear, whose answer was lost. Asking says.
                Page::Moved(moved) => Some(moved),
                Page::Another => {
                    (cursor, link) = (0, String::new());
                    continue;
                }
                Page::Behind(behind) => return self.bring_forward(cloud, ring, behind, done),
                Page::Changes(page) => {
                    // A later choice about what may be here goes with the clear, and not an older one.
                    self.take_in(ring, &place, &[], &page.about)?;
                    (cursor, link) = (page.cursor, page.link);
                    unread.extend(page.newer);
                    for content in page.good {
                        if !self.known_here(&content)? {
                            unseen.push(content);
                        }
                    }
                    if page.more {
                        continue;
                    }
                    if page.about.older {
                        for old in self.olds(cloud, ring)? {
                            if old.contents.is_none() || old.newer > 0 {
                                kept.push(old.id);
                            }
                            for content in old.contents.into_iter().flatten() {
                                if !self.known_here(&content)? {
                                    unseen.push(content);
                                }
                            }
                        }
                    }
                    if !unseen.is_empty() {
                        done.set_aside += self.hold(clear, &unseen)?;
                    }
                    None
                }
            };
            let proof = key.step_proof(place.generation, "clear", &name, &key_id);
            let terms = key.seal_terms(to, &name, &self.place()?.terms)?;
            let asked = json!({ "generation": place.generation, "reset_id": name, "seen": cursor, "proof": proof, "terms": terms,
                "keep": { "seqs": unread, "olds": kept } });
            let said = self.ask(cloud, "vault_reset", asked)?;
            if said["behind"] == true {
                continue;
            }
            if said["made"] == to && said["generation"] == to {
                let step = json!({ "generation": to, "kind": "clear", "step_id": name, "key_id": key_id, "proof": proof });
                let tx = self.db.transaction()?;
                // Which choice went with it is for the server to say: this may be the answer to an earlier
                // asking.
                tx.execute(
                    "UPDATE place SET generation = ?1, cursor = 0, link = '', step = ?2, server_terms = NULL",
                    params![to, name],
                )?;
                tx.execute("INSERT OR IGNORE INTO told VALUES (?1)", params![clear])?;
                tx.execute(
                    "INSERT OR REPLACE INTO steps VALUES (?1, ?2)",
                    params![to, step.to_string()],
                )?;
                tx.execute_batch(FORGET_ALL)?;
                tx.commit()?;
                return Ok(());
            }
            // Another device moved the history on. If that was since the page above, reading once more says
            // how. After a clear of theirs this one is overtaken. After a rewrite it is still to be told, of
            // the history as it is now.
            let Some(moved) = moved else { continue };
            let overtaken = (moved.cleared && !moved.anew) || said["made"].is_i64();
            return if overtaken || moved.anew {
                self.start_from(&moved, overtaken.then_some(clear), done)
            } else {
                self.move_on(&moved)
            };
        }
    }

    /// Numbers of the changes in the log that a newer app wrote.
    fn newer(&self) -> Result<Vec<i64>, SyncError> {
        let mut statement = self.db.prepare("SELECT seq FROM newer")?;
        Ok(statement.query_map([], |r| r.get(0))?.collect::<Result<_, _>>()?)
    }

    /// Whether this device had this very content, sent or read, since the last clear.
    fn known_here(&self, content: &[u8]) -> Result<bool, SyncError> {
        Ok(self.db.query_row(
            "SELECT EXISTS (SELECT 1 FROM had WHERE digest = ?1)",
            params![digest(content)],
            |r| r.get(0),
        )?)
    }

    /// The same history, written out again elsewhere. What is here stays, and it is read from the start.
    fn move_on(&mut self, moved: &Moved) -> Result<(), SyncError> {
        let tx = self.db.transaction()?;
        tx.execute(
            "UPDATE place SET generation = ?1, cursor = 0, link = '', key = ?2, step = ?3, server_terms = NULL",
            params![moved.to.generation, moved.to.key, moved.to.step],
        )?;
        keep_steps(&tx, moved)?;
        tx.execute_batch(FORGET)?;
        tx.commit()?;
        Ok(())
    }

    /// The account was cleared elsewhere, by a device that has the key. What was never sent is put aside
    /// first, whole, then a new empty history takes this one's place in one step, and only then does the
    /// old one go. `clear` is one made here that this overtook.
    fn start_from(&mut self, moved: &Moved, clear: Option<&str>, done: &mut Synced) -> Result<(), SyncError> {
        let mut untold = self.untold()?;
        untold.retain(|c| clear != Some(c.as_str()));
        let place = self.place()?;
        // After a restore this device may have been past where the person cleared, and what it has then is
        // theirs to decide on, all of it.
        let unsent = if moved.parted.is_some() {
            self.product
                .whole_items()
                .map_err(SyncError::Disk)?
                .into_iter()
                .map(|i| i.content)
                .collect()
        } else {
            self.never_left()?
        };
        if !unsent.is_empty() {
            done.set_aside += self.hold(
                &format!("elsewhere-{}-{}", place.folder, moved.to.generation),
                &unsent,
            )?;
        }
        let next = Self::product_at(&self.folder, place.folder + 1, place.terms.text())?;
        let mark = next.mark().map_err(SyncError::Disk)?;
        let tx = self.db.transaction()?;
        tx.execute(
            "UPDATE place SET generation = ?1, cursor = 0, link = '', key = ?2, step = ?3, server_terms = NULL,
                 folder = ?4, mark = ?5",
            params![
                moved.to.generation,
                moved.to.key,
                moved.to.step,
                place.folder + 1,
                mark
            ],
        )?;
        if let Some(clear) = clear {
            tx.execute("INSERT OR IGNORE INTO told VALUES (?1)", params![clear])?;
        }
        keep_steps(&tx, moved)?;
        // Nobody cleared, so a clear of this device's own is still to be told, of what the person had seen.
        let owed = if moved.anew { untold } else { Vec::new() };
        for clear in &owed {
            tx.execute("INSERT OR IGNORE INTO owed VALUES (?1)", params![clear])?;
        }
        tx.execute_batch(if owed.is_empty() { FORGET_ALL } else { FORGET })?;
        tx.commit()?;
        self.product = next;
        fs::remove_dir_all(self.folder.join(format!("history-{}", place.folder)))?;
        Ok(())
    }

    /// The way out when this device can no longer follow the account's history and the person has shown
    /// again who they are. Everything here is put aside, and the account is read anew. A clear that was not told yet is told then.
    pub fn start_over(&mut self) -> Result<usize, SyncError> {
        // All of it: what the server confirmed says nothing of a server that was put back since.
        let whole = self.product.whole_items().map_err(SyncError::Disk)?;
        let aside: Vec<Vec<u8>> = whole.into_iter().map(|i| i.content).collect();
        let untold = self.untold()?;
        if !aside.is_empty() {
            self.hold(&format!("here-{}", self.place()?.folder), &aside)?;
        }
        let nowhere = Spot {
            generation: 0,
            key: None,
            step: String::new(),
        };
        let moved = Moved {
            to: nowhere,
            cleared: true,
            anew: true,
            parted: Some(0),
            steps: Vec::new(),
        };
        let place = self.place()?;
        let next = Self::product_at(&self.folder, place.folder + 1, place.terms.text())?;
        let mark = next.mark().map_err(SyncError::Disk)?;
        let tx = self.db.transaction()?;
        tx.execute(
            "UPDATE place SET generation = 0, cursor = 0, link = '', key = NULL, step = '', server_terms = NULL,
                 folder = ?1, mark = ?2",
            params![place.folder + 1, mark],
        )?;
        keep_steps(&tx, &moved)?;
        for clear in &untold {
            tx.execute("INSERT OR IGNORE INTO owed VALUES (?1)", params![clear])?;
        }
        // What the person had seen when they cleared is still what they meant.
        tx.execute_batch(if untold.is_empty() { FORGET_ALL } else { FORGET })?;
        tx.commit()?;
        self.product = next;
        fs::remove_dir_all(self.folder.join(format!("history-{}", place.folder)))?;
        Ok(aside.len())
    }

    /// Writes the history out again as it is now and has the server put it in the old one's place, in one
    /// step. This is how a key a lost device knew stops being of use, how what a person no longer agrees
    /// to leaves the server, and how a long history gets short. `behind` is a server that has less than
    /// this device came by, and how far its log was read.
    fn rewrite(
        &mut self,
        cloud: &mut dyn Cloud,
        ring: &mut Ring,
        new_key: bool,
        behind: Option<(&Spot, i64, Vec<i64>)>,
    ) -> Result<(), SyncError> {
        let place = self.place()?;
        let old_id = place.key.clone().ok_or(SyncError::Locked)?;
        let old = ring.find(&old_id).ok_or(SyncError::Locked)?.clone();
        let (key, new) = if new_key {
            let Some((key, new)) = turn_over(cloud, ring, &old)? else {
                // Another device just did the same. Its step is read, and this is seen to again.
                return Ok(());
            };
            (key, Some(new))
        } else {
            (old.clone(), None)
        };
        let is_behind = behind.is_some();
        // Changes of a newer app are not in what is written out. They stay beside it.
        let (at, seen, unread) = match behind {
            Some((spot, read, unread)) => (spot.generation, read, unread),
            None => (place.generation, place.cursor, self.newer()?),
        };
        let (items, to) = (self.items()?, place.generation + 1);
        let (draft, mut link) = (uuid()?, String::new());
        for (page_at, page) in items.chunks(PAGE).enumerate() {
            let mut changes = Vec::new();
            for item in page {
                let change = write(item, P::is_private(&item.content).then_some(&key), to)?;
                link = chain(&link, change["id"].as_str().unwrap_or_default());
                changes.push(change);
            }
            let asked = json!({ "generation": at, "draft_id": draft, "first": page_at * PAGE + 1, "changes": changes });
            if self.ask(cloud, "vault_draft", asked)?["stale"] == true {
                return Ok(());
            }
        }
        let name = hex(&Sha256::digest(uuid()? + &uuid()?));
        let proof = old.step_proof(place.generation, "rewrite", &name, &key.id());
        let lost: Option<Vec<Value>> = if is_behind {
            let mut statement = self
                .db
                .prepare("SELECT step FROM steps WHERE generation > ?1 ORDER BY generation")?;
            let rows: Vec<String> = statement
                .query_map(params![at], |r| r.get(0))?
                .collect::<Result<_, _>>()?;
            Some(rows.iter().filter_map(|s| serde_json::from_str(s).ok()).collect())
        } else {
            None
        };
        let terms = key.seal_terms(to, &name, &place.terms)?;
        let asked = json!({ "generation": at, "seen": seen, "next": to, "step_id": name, "draft_id": draft,
            "many": items.len(), "proof": proof, "terms": terms, "key": new, "lost": lost, "keep": unread });
        let said = self.ask(cloud, "vault_rewrite", asked)?;
        if said["made"] != to {
            // Something came in between. It is read, and then this is seen to again.
            return Ok(());
        }
        // The key first: killed in between, this device finds the step as any other does.
        let key_id = key.id();
        if new.is_some() {
            ring.keep(key)?;
        }
        let step =
            json!({ "generation": to, "kind": "rewrite", "step_id": name, "key_id": key_id, "proof": proof });
        let tx = self.db.transaction()?;
        tx.execute(
            "UPDATE place SET generation = ?1, cursor = ?2, link = ?3, key = ?4, step = ?5, server_terms = NULL",
            params![to, items.len() as i64, link, key_id, name],
        )?;
        tx.execute(
            "INSERT OR REPLACE INTO steps VALUES (?1, ?2)",
            params![to, step.to_string()],
        )?;
        tx.execute_batch(FORGET)?;
        for item in &items {
            tx.execute(
                "INSERT OR REPLACE INTO confirmed VALUES (?1, ?2)",
                params![item.key, digest(&item.content)],
            )?;
            now_had::<P>(&tx, &item.content)?;
        }
        tx.commit()?;
        Ok(())
    }

    /// The server was put back from a backup, to somewhere on the way this device came. What it holds is
    /// read first, since another device may have sent to it since. Then the history goes on from where
    /// this device is, with the steps the server lost.
    fn bring_forward(
        &mut self,
        cloud: &mut dyn Cloud,
        ring: &mut Ring,
        behind: Behind,
        done: &mut Synced,
    ) -> Result<(), SyncError> {
        let clears = self.clears()?;
        let clearing = !self.untold()?.is_empty();
        let (mut cursor, mut link, mut aside, mut unread) = (0, String::new(), Vec::new(), Vec::new());
        loop {
            let Page::Changes(page) = self.page(cloud, ring, &behind.spot, cursor, &link)? else {
                return Ok(());
            };
            unread.extend(page.newer);
            if clearing {
                // The person cleared here and the server has not heard. What they had seen is meant.
                for content in page.good {
                    if !self.known_here(&content)? {
                        aside.push(content);
                    }
                }
            } else if behind.cleared {
                // From before a clear this device knows of: nothing of it goes back in by itself.
                aside.extend(page.good);
            } else if !page.good.is_empty()
                && !self.product.apply(&page.good, &clears).map_err(SyncError::Disk)?
            {
                return Ok(());
            }
            (cursor, link) = (page.cursor, page.link);
            if !page.more {
                break;
            }
        }
        if !aside.is_empty() {
            done.set_aside += self.hold(&format!("restored-{}", behind.spot.generation), &aside)?;
        }
        self.rewrite(cloud, ring, true, Some((&behind.spot, cursor, unread)))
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

    /// Reads one page after `cursor` of the history at `spot`, and checks that it follows from what was read
    /// before.
    fn page(
        &self,
        cloud: &mut dyn Cloud,
        ring: &mut Ring,
        spot: &Spot,
        cursor: i64,
        link: &str,
    ) -> Result<Page, SyncError> {
        let met = spot.generation > 0;
        let asked = json!({ "generation": met.then_some(spot.generation), "step": spot.step, "after": cursor, "most": PAGE });
        let said = self.ask(cloud, "vault_pull", asked)?;
        let text = |name: &str| said[name].as_str().map(str::to_owned);
        let there = Spot {
            generation: number(&said, "generation")?,
            key: text("key_id"),
            step: text("step").ok_or(SyncError::Nonsense)?,
        };
        if said["stale"] == true {
            return self.relate(
                ring,
                spot,
                there,
                said["steps"].as_array().ok_or(SyncError::Nonsense)?,
            );
        }
        if met && (there.generation != spot.generation || there.step != spot.step) {
            return Err(SyncError::Nonsense);
        }
        // A key is changed by a step and never by the server's word. A first one may appear.
        if spot.key.is_some() && spot.key != there.key {
            return Err(SyncError::StepNotProven);
        }
        ring.catch_up(&said["wraps"]);
        let key = there.key.as_deref().and_then(|id| ring.find(id));
        if key.is_none() && (P::ALL_PRIVATE || (there.key.is_some() && ring.key().is_some())) {
            return Err(SyncError::Locked);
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
            locked: Vec::new(),
            newer: Vec::new(),
            cursor,
            link: link.to_owned(),
            more: false,
            about: About {
                spot: there,
                sealed_terms: text("terms"),
                rotate: said["rotate"] == true,
                older: said["older"] == true,
                steps: said["steps"].as_array().cloned().unwrap_or_default(),
                deleting: text("deleting"),
            },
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
            match self.read(key, page.about.spot.generation, name, change)? {
                Read::Good(content) => page.good.push(content),
                Read::Locked => page.locked.push(seq),
                Read::Newer => page.newer.push(seq),
                Read::Bad => page.bad.push((seq, name.to_owned())),
            }
        }
        if page.cursor > head || (changes.is_empty() && cursor != head) {
            return Err(SyncError::Nonsense);
        }
        page.more = page.cursor < head;
        Ok(Page::Changes(page))
    }

    /// Finds out how the server's history and this device's belong together, from the steps each took. They
    /// share a way up to some generation. If the server is there, it was put back and this device is ahead.
    /// If not, the server's steps from there on are followed, each checked: it is signed with the key of
    /// the one before, and a new key comes sealed to this device by a device that had the old one.
    fn relate(&self, ring: &mut Ring, spot: &Spot, there: Spot, steps: &[Value]) -> Result<Page, SyncError> {
        let mut statement = self.db.prepare("SELECT generation, step FROM steps")?;
        let rows = statement.query_map([], |r| Ok((r.get::<_, i64>(0)?, r.get::<_, String>(1)?)))?;
        let mut own: HashMap<i64, Value> = HashMap::new();
        for row in rows {
            let (generation, step) = row?;
            own.insert(
                generation,
                serde_json::from_str(&step).map_err(|_| SyncError::Nonsense)?,
            );
        }
        let theirs: HashMap<i64, &Value> = steps
            .iter()
            .filter_map(|s| Some((s["generation"].as_i64()?, s)))
            .collect();
        let shared = (1..=spot.generation.min(there.generation)).rev().find(|g| {
            // The first history of an account came by no step.
            let at = theirs
                .get(g)
                .map_or("", |s| s["step_id"].as_str().unwrap_or_default());
            own.get(g).is_some_and(|mine| mine["step_id"] == at) && (*g == 1 || !at.is_empty())
        });
        // A key the person themself let this device have, for a history it cannot follow step by step.
        // Only the newest key here can be one: the server naming an older one proves nothing.
        let let_in = there.key.as_deref().is_some_and(|id| {
            spot.key.as_deref() != Some(id) && ring.key().is_some_and(|newest| newest.id() == id)
        });
        let anew = |parted| {
            Ok(Page::Moved(Moved {
                to: there.clone(),
                cleared: true,
                anew: true,
                parted,
                steps: steps.to_vec(),
            }))
        };
        let Some(shared) = shared else {
            return if let_in {
                anew(Some(0))
            } else {
                Err(SyncError::StepNotProven)
            };
        };
        let mut key = own
            .get(&shared)
            .and_then(|s| s["key_id"].as_str())
            .map(str::to_owned);
        if shared == there.generation {
            let cleared = own.iter().any(|(g, s)| *g > shared && s["kind"] == "clear");
            return Ok(Page::Behind(Behind {
                spot: Spot { key, ..there },
                cleared,
            }));
        }
        let mut cleared = false;
        for generation in shared + 1..=there.generation {
            let step = theirs.get(&generation).ok_or(SyncError::StepNotProven)?;
            let text = |name: &str| step[name].as_str().unwrap_or_default();
            let next = step["key_id"].as_str().map(str::to_owned);
            match key.as_deref().and_then(|id| ring.find(id)) {
                Some(old) => {
                    let next = next.as_deref().ok_or(SyncError::StepNotProven)?;
                    if text("proof") != old.step_proof(generation - 1, text("kind"), text("step_id"), next) {
                        return Err(SyncError::StepNotProven);
                    }
                    if ring.find(next).is_none() {
                        // This device was not given the new key. It has to be let in again, and once it was
                        // it starts anew.
                        let Some(sealed) = step["wrap"].as_str() else {
                            return if let_in {
                                anew(Some(shared))
                            } else {
                                Err(SyncError::Locked)
                            };
                        };
                        ring.next(key.as_deref().unwrap_or_default(), sealed, next)?;
                    }
                }
                // A device that is not unlocked cannot check a signature. A rewrite takes nothing from it.
                None if !P::ALL_PRIVATE && step["kind"] == "rewrite" => {}
                None => return Err(SyncError::StepNotProven),
            }
            cleared |= step["kind"] == "clear";
            key = next;
        }
        if key != there.key
            || theirs
                .get(&there.generation)
                .is_none_or(|s| s["step_id"] != there.step.as_str())
        {
            return Err(SyncError::StepNotProven);
        }
        let parted = (shared < spot.generation).then_some(shared);
        Ok(Page::Moved(Moved {
            to: there,
            cleared,
            anew: false,
            parted,
            steps: steps.to_vec(),
        }))
    }

    fn read(
        &self,
        key: Option<&AccountKey>,
        generation: i64,
        name: &str,
        change: &Value,
    ) -> Result<Read, SyncError> {
        let body = change["body"].as_str().ok_or(SyncError::Nonsense)?;
        if body
            .split_once(':')
            .and_then(|(v, _)| v.parse::<u32>().ok())
            .is_some_and(|v| v > FORMAT)
        {
            return Ok(Read::Newer);
        }
        let content = if change["sealed"] == true {
            let Some(key) = key else { return Ok(Read::Locked) };
            key.open(generation, name, body).ok().map(|c| c.to_vec())
        } else {
            // Something private that comes open is not this person's own, whatever it says.
            body.strip_prefix("1:")
                .map(|c| c.as_bytes().to_vec())
                .filter(|c| open_name(generation, c) == name && !P::is_private(c))
        };
        Ok(content
            .filter(|c| P::key_of(c).is_some())
            .map_or(Read::Bad, Read::Good))
    }

    /// Reads all there is. None when something else has to be seen to first.
    fn receive(
        &mut self,
        cloud: &mut dyn Cloud,
        ring: &mut Ring,
        done: &mut Synced,
    ) -> Result<Option<About>, SyncError> {
        loop {
            let place = self.place()?;
            let clears = self.clears()?;
            match self.page(cloud, ring, &place.spot(), place.cursor, &place.link)? {
                Page::Moved(moved) => {
                    if moved.cleared {
                        self.start_from(&moved, None, done)?;
                    } else {
                        self.move_on(&moved)?;
                    }
                    return Ok(None);
                }
                Page::Behind(behind) => {
                    let has_key = place.key.as_deref().is_some_and(|k| ring.find(k).is_some());
                    if !P::ALL_PRIVATE && !has_key && !behind.cleared {
                        // It cannot bring the server forward. It goes where the server is, with all it has,
                        // and follows the device that does.
                        let parted = Some(behind.spot.generation);
                        self.move_on(&Moved {
                            to: behind.spot,
                            cleared: false,
                            anew: false,
                            parted,
                            steps: Vec::new(),
                        })?;
                    } else {
                        self.bring_forward(cloud, ring, behind, done)?;
                    }
                    return Ok(None);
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
                    self.take_in(ring, &place, &clears, &page.about)?;
                    if place.generation == 0 && !self.untold()?.is_empty() {
                        // A clear from before this device started over goes first, and takes what this is.
                        return Ok(None);
                    }
                    // The history first, then the place in it: killed in between, the same page is read
                    // again.
                    if !page.good.is_empty()
                        && !self.product.apply(&page.good, &clears).map_err(SyncError::Disk)?
                    {
                        return Ok(None);
                    }
                    if page.cursor != place.cursor {
                        self.confirm(&page.good, Some((page.cursor, &page.link)), Some(&page))?;
                    }
                    done.received += page.good.len();
                    if !page.more {
                        return Ok(Some(page.about));
                    }
                }
            }
        }
    }

    /// Keeps what the server says beside the changes: which history and key a device that is new here starts
    /// with, and what the person agreed to, which only the key opens. A choice made here later stands.
    fn take_in(
        &mut self,
        ring: &Ring,
        place: &Place,
        clears: &[String],
        about: &About,
    ) -> Result<(), SyncError> {
        let (there, key) = (&about.spot, about.spot.key.as_deref());
        if place.generation == 0 || place.key != there.key {
            let tx = self.db.transaction()?;
            if place.generation == 0 {
                // A clear made before this device ever asked for the account was of what was on the device,
                // and that is gone. It says nothing about days the person had not seen here.
                for clear in clears {
                    tx.execute("INSERT OR IGNORE INTO told VALUES (?1)", params![clear])?;
                }
            }
            // How the account came here, for the day its server is put back to before this device came.
            for step in &about.steps {
                let generation = step["generation"].as_i64();
                tx.execute(
                    "INSERT OR REPLACE INTO steps VALUES (?1, ?2)",
                    params![generation, step.to_string()],
                )?;
            }
            if about.steps.iter().all(|s| s["generation"] != there.generation) {
                let step =
                    json!({ "generation": there.generation, "step_id": there.step, "key_id": there.key });
                tx.execute(
                    "INSERT OR REPLACE INTO steps VALUES (?1, ?2)",
                    params![there.generation, step.to_string()],
                )?;
            }
            tx.execute(
                "UPDATE place SET generation = ?1, key = ?2, step = ?3",
                params![there.generation, there.key, there.step],
            )?;
            tx.commit()?;
        }
        let Some(key) = key.and_then(|id| ring.find(id)) else {
            return Ok(());
        };
        let sealed = about.sealed_terms.as_deref().ok_or(SyncError::Nonsense)?;
        // Words that do not open say nothing, and what is known here is told instead. A device that was put
        // out can have left such. A device that knows of no choice has notes stay here.
        let theirs = key
            .open_terms(there.generation, &there.step, sealed)
            .unwrap_or_default();
        // What is known here and what is known there come together. Where the server lacks any of it, it is told.
        let all = self.place()?.terms.with(&theirs);
        self.db.execute(
            "UPDATE place SET terms = ?1, server_terms = ?2",
            params![in_words(&all)?, in_words(&theirs)?],
        )?;
        self.product.set_terms(all.text());
        Ok(())
    }

    fn send(
        &mut self,
        cloud: &mut dyn Cloud,
        ring: &Ring,
        items: &[Item],
        done: &mut Synced,
    ) -> Result<(), SyncError> {
        let place = self.place()?;
        let key = place.key.as_deref().and_then(|id| ring.find(id));
        let (mut changes, mut link) = (Vec::new(), place.link.clone());
        for item in items {
            let key = if P::is_private(&item.content) {
                Some(key.ok_or(SyncError::Locked)?)
            } else {
                None
            };
            let change = write(item, key, place.generation)?;
            link = chain(&link, change["id"].as_str().unwrap_or_default());
            changes.push(change);
        }
        let tx = self.db.transaction()?;
        for item in items {
            now_had::<P>(&tx, &item.content)?;
        }
        tx.commit()?;
        let said = self.ask(
            cloud,
            "vault_push",
            json!({ "generation": place.generation, "step": place.step, "changes": changes }),
        )?;
        if said["stale"] == true {
            // Moved on in the meantime. The next read says by whom, and none of this counts as sent.
            return Ok(());
        }
        let (head, sent) = (number(&said, "head")?, items.len() as i64);
        let contents: Vec<Vec<u8>> = items.iter().map(|i| i.content.clone()).collect();
        // Every one was new and nothing of anyone else's came in between, so there is no need to read
        // these back.
        let alone = number(&said, "added")? == sent && head == place.cursor + sent;
        self.confirm(&contents, alone.then_some((head, link.as_str())), None)?;
        done.sent += items.len();
        Ok(())
    }

    /// The server has these. An item that has since become something else here still waits. `page` is where
    /// they were read, with what could not be.
    fn confirm(
        &mut self,
        contents: &[Vec<u8>],
        to: Option<(i64, &str)>,
        page: Option<&Changes>,
    ) -> Result<(), SyncError> {
        let mark = self.new_mark()?;
        let tx = self.db.transaction()?;
        tx.execute("UPDATE place SET mark = ?1", params![mark])?;
        for content in contents {
            now_had::<P>(&tx, content)?;
            if let Some(key) = P::key_of(content) {
                tx.execute(
                    "INSERT OR REPLACE INTO confirmed VALUES (?1, ?2)",
                    params![key, digest(content)],
                )?;
            }
        }
        if let Some(page) = page {
            for (seq, name) in &page.bad {
                tx.execute(
                    "INSERT OR IGNORE INTO damaged VALUES (?1, ?2)",
                    params![seq, name],
                )?;
            }
            for seq in &page.locked {
                tx.execute("INSERT OR IGNORE INTO locked VALUES (?1)", params![seq])?;
            }
            for seq in &page.newer {
                tx.execute("INSERT OR IGNORE INTO newer VALUES (?1)", params![seq])?;
            }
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
        tx.execute_batch(
            "DELETE FROM confirmed; DELETE FROM damaged; DELETE FROM locked; DELETE FROM newer;",
        )?;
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

    /// Puts contents aside for `reason`, beside what is there for it, and says how many were not.
    fn hold(&self, reason: &str, contents: &[Vec<u8>]) -> Result<usize, SyncError> {
        self.sweep()?;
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
        if all.len() > before {
            let text: Vec<String> = all.iter().map(|c| hex(c)).collect();
            write_whole(&file, json!(text).to_string().as_bytes())?;
        }
        Ok(all.len() - before)
    }

    /// Clear All Data takes what was put aside before it too, once. What is put aside afterwards, while the
    /// server is told of it, is what the person had not seen and is not taken.
    fn sweep(&self) -> Result<(), SyncError> {
        let mut swept = self.db.prepare("SELECT 1 FROM swept WHERE clear = ?1")?;
        let mut new = Vec::new();
        for clear in self.untold()? {
            if !swept.exists(params![clear])? {
                new.push(clear);
            }
        }
        if !new.is_empty() {
            for held in self.held()? {
                fs::remove_file(&held.file)?;
            }
        }
        for clear in new {
            self.db.execute("INSERT INTO swept VALUES (?1)", params![clear])?;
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

    /// Takes this device's copy away. With something that is only here it does nothing and says how much,
    /// what the person keeps off the server among it, unless they chose to lose it.
    pub fn remove_this_copy(self, lose_it: bool) -> Result<(), usize> {
        let held = self
            .held()
            .map_or(1, |all| all.iter().map(|h| h.contents.len()).sum());
        let only_here =
            self.only_here().map_or(1, |all| all.len()) + self.untold().map_or(1, |all| all.len());
        if held + only_here > 0 && !lose_it {
            return Err(held + only_here);
        }
        let folder = self.folder.clone();
        drop(self);
        fs::remove_dir_all(folder).map_err(|_| held + only_here)
    }
}

fn in_words(terms: &Terms) -> Result<String, SyncError> {
    serde_json::to_string(terms).map_err(|e| SyncError::Disk(e.to_string()))
}

/// The steps of the history this device is in from now on, in place of those of another it was in.
fn keep_steps(tx: &rusqlite::Transaction<'_>, moved: &Moved) -> rusqlite::Result<()> {
    if let Some(shared) = moved.parted {
        tx.execute("DELETE FROM steps WHERE generation > ?1", params![shared])?;
    }
    for step in &moved.steps {
        let generation = step["generation"].as_i64();
        tx.execute(
            "INSERT OR REPLACE INTO steps VALUES (?1, ?2)",
            params![generation, step.to_string()],
        )?;
    }
    Ok(())
}

/// This device has had a content, and with it the lesser one that other terms would have sent.
fn now_had<P: Product>(tx: &rusqlite::Transaction<'_>, content: &[u8]) -> rusqlite::Result<()> {
    for content in [Some(content.to_vec()), P::lesser(content)].into_iter().flatten() {
        tx.execute("INSERT OR IGNORE INTO had VALUES (?1)", params![digest(&content)])?;
    }
    Ok(())
}

/// One change as the server gets it: sealed with a key, or open where the product says so.
fn write(item: &Item, key: Option<&AccountKey>, generation: i64) -> Result<Value, SyncError> {
    let (name, body) = if let Some(key) = key {
        let name = key.name(generation, &item.content);
        let body = key.seal(generation, &name, &item.content)?;
        (name, body)
    } else {
        let text = std::str::from_utf8(&item.content)
            .map_err(|_| SyncError::Disk("an item that is not text".into()))?;
        (open_name(generation, &item.content), format!("1:{text}"))
    };
    Ok(json!({ "id": name, "sealed": key.is_some(), "body": body }))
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

use std::collections::{HashMap, HashSet};
use std::fs;
use std::io::Write;
use std::path::{Path, PathBuf};

use rusqlite::{Connection, params};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};

use crate::seal::{hex, turn_over, unhex, uuid};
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
    /// The server says the account was cleared or given a new key, and cannot show that a device with the
    /// key did it.
    #[error("the server says this was changed and nothing of yours did that; nothing here was touched")]
    StepNotProven,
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
    /// Someone who was not on a trusted device asked to delete the account, which happens then unless a
    /// trusted device keeps it. The person is always told.
    pub deleting: Option<String>,
}

impl Synced {
    pub fn everything(&self) -> bool {
        self.damaged == 0 && self.locked == 0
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
    /// The key of this generation.
    key: Option<String>,
    /// What the person agreed to, as the server has it, sealed, and as it reads.
    sealed_terms: Option<String>,
    terms: String,
    /// What they chose since, here, that the server does not have yet.
    wanted: Option<String>,
}

/// Why the history is written out again.
struct Rewrite {
    new_key: bool,
    terms: Option<String>,
    /// The server is behind this device, put back from a backup.
    behind: bool,
}

/// What one read of the server came to.
enum Page {
    /// The history has moved on, by steps a device with the key made.
    Moved(Moved),
    /// The server has another history under the same number.
    Another,
    /// The server is in an earlier generation than this device.
    Behind,
    Changes(Changes),
}

struct Moved {
    now: i64,
    cleared: bool,
    key: Option<String>,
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
    about: About,
}

/// What every answer says beside the changes.
#[derive(Default)]
struct About {
    generation: i64,
    key: Option<String>,
    sealed_terms: Option<String>,
    rotate: bool,
    deleting: Option<String>,
}

const PAGE: usize = 200;
const MOST_ROUNDS: usize = 10_000;
/// How far a log may outgrow twice what it says before it is written out again.
const SLACK: i64 = 500;
/// Of the server's log: which of it this device has. Read anew with every generation.
const FORGET: &str = "DELETE FROM confirmed; DELETE FROM damaged; DELETE FROM locked;";
/// Of the history itself: what this device ever had of it. Only a clear ends that.
const FORGET_ALL: &str = "DELETE FROM confirmed; DELETE FROM damaged; DELETE FROM locked; DELETE FROM had;";

impl Place {
    /// What holds here: what the person chose last, or what the server has.
    fn agreed(&self) -> &str {
        self.wanted.as_deref().unwrap_or(&self.terms)
    }

    /// A choice the server does not have yet.
    fn new_terms(&self) -> Option<String> {
        self.wanted.clone().filter(|w| *w != self.terms)
    }
}

fn read_place(db: &Connection) -> rusqlite::Result<Place> {
    db.query_row(
        "SELECT generation, cursor, link, folder, mark, key, sealed_terms, terms, wanted FROM place",
        [],
        |r| {
            Ok(Place {
                generation: r.get(0)?,
                cursor: r.get(1)?,
                link: r.get(2)?,
                folder: r.get(3)?,
                mark: r.get(4)?,
                key: r.get(5)?,
                sealed_terms: r.get(6)?,
                terms: r.get(7)?,
                wanted: r.get(8)?,
            })
        },
    )
}

enum Read {
    Good(Vec<u8>),
    Bad,
    Locked,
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
        // `had`: everything of this history this device sent or read. `steps`: how it came to this one, for a
        // server that forgot.
        db.execute_batch(
            "CREATE TABLE IF NOT EXISTS place (only_row INTEGER PRIMARY KEY CHECK (only_row = 1),
                 generation INTEGER NOT NULL, cursor INTEGER NOT NULL, link TEXT NOT NULL,
                 folder INTEGER NOT NULL, mark TEXT, key TEXT, sealed_terms TEXT, terms TEXT NOT NULL, wanted TEXT);
             INSERT OR IGNORE INTO place VALUES (1, 0, 0, '', 1, NULL, NULL, NULL, '', NULL);
             CREATE TABLE IF NOT EXISTS told (clear TEXT PRIMARY KEY) WITHOUT ROWID;
             CREATE TABLE IF NOT EXISTS confirmed (key TEXT PRIMARY KEY, digest TEXT NOT NULL) WITHOUT ROWID;
             CREATE TABLE IF NOT EXISTS had (digest TEXT PRIMARY KEY) WITHOUT ROWID;
             CREATE TABLE IF NOT EXISTS damaged (seq INTEGER PRIMARY KEY, name TEXT NOT NULL);
             CREATE TABLE IF NOT EXISTS locked (seq INTEGER PRIMARY KEY);
             CREATE TABLE IF NOT EXISTS steps (generation INTEGER PRIMARY KEY, step TEXT NOT NULL);",
        )?;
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
        let product = Self::product_at(&folder, place.folder, place.agreed())?;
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

    /// What the person agreed to have on the server.
    pub fn terms(&self) -> Result<String, SyncError> {
        self.place().map(|p| p.agreed().to_owned())
    }

    /// The person changed what they agree to. Here it holds from now on, with no signal too. On the
    /// server it holds when the next sync is through: the history is written out again under the new
    /// terms, what they no longer agree to is gone with the old one, and a device still on the old
    /// terms can add nothing.
    pub fn agree_to(&mut self, terms: &str) -> Result<(), SyncError> {
        self.db.execute("UPDATE place SET wanted = ?1", params![terms])?;
        self.product.set_terms(terms);
        Ok(())
    }

    /// What is saved here and not confirmed by the server, a clear and a change of terms among it.
    pub fn waiting(&self) -> Result<usize, SyncError> {
        let terms = usize::from(self.place()?.new_terms().is_some());
        Ok(self.unconfirmed()?.len() + self.untold()?.len() + terms)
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
        let (mut done, mut rounds) = (Synced::default(), 0);
        let untold = self.untold()?;
        if !untold.is_empty() {
            self.forget_held_but(&untold)?;
        }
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
            let terms = place.new_terms();
            if unlocked && (about.rotate || terms.is_some()) {
                // Before anything is sent: the old key is known to a device that was put out, and the old
                // terms are not what the person agrees to.
                self.rewrite(
                    cloud,
                    ring,
                    Rewrite {
                        new_key: about.rotate,
                        terms,
                        behind: false,
                    },
                )?;
                continue;
            }
            let mut waiting = self.unconfirmed()?;
            waiting.retain(|i| unlocked || !P::is_private(&i.content));
            if !waiting.is_empty() {
                self.send(cloud, ring, &waiting[..waiting.len().min(PAGE)], &mut done)?;
            } else if unlocked && self.overgrown(&place)? {
                self.rewrite(
                    cloud,
                    ring,
                    Rewrite {
                        new_key: false,
                        terms: None,
                        behind: false,
                    },
                )?;
            } else {
                break about;
            }
        };
        done.damaged = self.count("damaged")?;
        done.locked = self.count("locked")? + self.unconfirmed()?.len();
        done.deleting = about.deleting;
        Ok(done)
    }

    /// Whether most of the log is things that have changed since. One with something in it that this
    /// device could not open is left as it is: another device may be able to.
    fn overgrown(&self, place: &Place) -> Result<bool, SyncError> {
        let now = self.items()?.len() as i64;
        Ok(place.cursor > now * 2 + SLACK && self.count("damaged")? + self.count("locked")? == 0)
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
        let to = place.generation + 1;
        let mut aside = 0;
        loop {
            let moved = match self.page(cloud, ring, &place, cursor, &link)? {
                // Perhaps by this very clear, whose answer was lost. Asking says.
                Page::Moved(moved) => Some(moved),
                Page::Another => {
                    (cursor, link) = (0, String::new());
                    continue;
                }
                Page::Behind => {
                    return self.rewrite(
                        cloud,
                        ring,
                        Rewrite {
                            new_key: true,
                            terms: None,
                            behind: true,
                        },
                    );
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
                        // Read again, the same ones are not counted again.
                        done.set_aside += self.hold(clear, &unseen)? - aside;
                        aside = unseen.len();
                    }
                    None
                }
            };
            let proof = key.step_proof(place.generation, "clear", &name, &key_id);
            let terms = key.seal_terms(to, place.agreed())?;
            let asked = json!({ "generation": place.generation, "reset_id": name, "seen": cursor, "proof": proof, "terms": terms });
            let said = self.ask(cloud, "vault_reset", asked)?;
            if said["behind"] == true {
                continue;
            }
            if said["made"] == to && said["generation"] == to {
                let step = json!({ "generation": to, "kind": "clear", "step_id": name, "key_id": key_id, "proof": proof });
                let tx = self.db.transaction()?;
                tx.execute(
                    "UPDATE place SET generation = ?1, cursor = 0, link = '', sealed_terms = ?2, terms = ?3, wanted = NULL",
                    params![to, terms, place.agreed()],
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
            let overtaken = moved.cleared || said["made"].is_i64();
            return if overtaken {
                self.start_from(&moved, Some(clear), done)
            } else {
                self.move_on(&moved)
            };
        }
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
            "UPDATE place SET generation = ?1, cursor = 0, link = '', key = ?2, sealed_terms = NULL",
            params![moved.now, moved.key],
        )?;
        for step in &moved.steps {
            tx.execute(
                "INSERT OR REPLACE INTO steps VALUES (?1, ?2)",
                params![step["generation"].as_i64(), step.to_string()],
            )?;
        }
        tx.execute_batch(FORGET)?;
        tx.commit()?;
        Ok(())
    }

    /// The account was cleared elsewhere, by a device that has the key. What was never sent is put aside
    /// first, then a new empty history takes this one's place in one step, and only then does the old
    /// one go. `clear` is one made here that this overtook.
    fn start_from(&mut self, moved: &Moved, clear: Option<&str>, done: &mut Synced) -> Result<(), SyncError> {
        let place = self.place()?;
        let unsent: Vec<Vec<u8>> = self.unconfirmed()?.into_iter().map(|i| i.content).collect();
        if !unsent.is_empty() {
            done.set_aside += self.hold(&format!("elsewhere-{}-{}", place.folder, moved.now), &unsent)?;
        }
        let next = Self::product_at(&self.folder, place.folder + 1, place.agreed())?;
        let mark = next.mark().map_err(SyncError::Disk)?;
        let tx = self.db.transaction()?;
        tx.execute(
            "UPDATE place SET generation = ?1, cursor = 0, link = '', key = ?2, sealed_terms = NULL, folder = ?3, mark = ?4",
            params![moved.now, moved.key, place.folder + 1, mark],
        )?;
        if let Some(clear) = clear {
            tx.execute("INSERT OR IGNORE INTO told VALUES (?1)", params![clear])?;
        }
        for step in &moved.steps {
            tx.execute(
                "INSERT OR REPLACE INTO steps VALUES (?1, ?2)",
                params![step["generation"].as_i64(), step.to_string()],
            )?;
        }
        tx.execute_batch(FORGET_ALL)?;
        tx.commit()?;
        self.product = next;
        fs::remove_dir_all(self.folder.join(format!("history-{}", place.folder)))?;
        Ok(())
    }

    /// The way out when this device can no longer follow the account's history and the person has shown
    /// again who they are. What was never sent is put aside, and the rest is read anew.
    pub fn start_over(&mut self) -> Result<usize, SyncError> {
        let mut done = Synced::default();
        self.start_from(
            &Moved {
                now: 0,
                cleared: true,
                key: None,
                steps: Vec::new(),
            },
            None,
            &mut done,
        )?;
        Ok(done.set_aside)
    }

    /// Writes the history out again as it is now and has the server put it in the old one's place, in one
    /// step. This is how a key a lost device knew stops being of use, how what a person no longer agrees
    /// to leaves the server, and how a long history gets short.
    fn rewrite(&mut self, cloud: &mut dyn Cloud, ring: &mut Ring, why: Rewrite) -> Result<(), SyncError> {
        let place = self.place()?;
        let old_id = place.key.clone().ok_or(SyncError::Locked)?;
        let old = ring.find(&old_id).ok_or(SyncError::Locked)?.clone();
        let (key, new) = if why.new_key {
            let Some((key, new)) = turn_over(cloud, ring, &old)? else {
                // Another device just did the same. Its step is read, and this is seen to again.
                return Ok(());
            };
            (key, Some(new))
        } else {
            (old.clone(), None)
        };
        let terms = why.terms.unwrap_or_else(|| place.agreed().to_owned());
        self.product.set_terms(&terms);
        let (items, to) = (self.items()?, place.generation + 1);
        let (draft, mut link) = (uuid()?, String::new());
        for (at, page) in items.chunks(PAGE).enumerate() {
            let mut changes = Vec::new();
            for item in page {
                let change = write(item, P::is_private(&item.content).then_some(&key), to)?;
                link = chain(&link, change["id"].as_str().unwrap_or_default());
                changes.push(change);
            }
            self.ask(
                cloud,
                "vault_draft",
                json!({ "draft_id": draft, "first": at * PAGE + 1, "changes": changes }),
            )?;
        }
        let name = hex(&Sha256::digest(uuid()? + &uuid()?));
        let proof = old.step_proof(place.generation, "rewrite", &name, &key.id());
        let lost: Option<Vec<Value>> = if why.behind {
            let mut statement = self
                .db
                .prepare("SELECT step FROM steps ORDER BY generation DESC LIMIT 10000")?;
            let rows: Vec<String> = statement.query_map([], |r| r.get(0))?.collect::<Result<_, _>>()?;
            Some(rows.iter().filter_map(|s| serde_json::from_str(s).ok()).collect())
        } else {
            None
        };
        let sealed_terms = key.seal_terms(to, &terms)?;
        let asked = json!({ "generation": place.generation, "seen": place.cursor, "step_id": name, "draft_id": draft,
            "many": items.len(), "proof": proof, "terms": sealed_terms, "key": new, "lost": lost });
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
            "UPDATE place SET generation = ?1, cursor = ?2, link = ?3, key = ?4, sealed_terms = ?5, terms = ?6,
                 wanted = CASE WHEN wanted = ?6 THEN NULL ELSE wanted END",
            params![to, items.len() as i64, link, key_id, sealed_terms, terms],
        )?;
        tx.execute(
            "INSERT OR REPLACE INTO steps VALUES (?1, ?2)",
            params![to, step.to_string()],
        )?;
        tx.execute_batch(FORGET)?;
        for item in &items {
            let mark = digest(&item.content);
            tx.execute(
                "INSERT OR REPLACE INTO confirmed VALUES (?1, ?2)",
                params![item.key, mark],
            )?;
            tx.execute("INSERT OR IGNORE INTO had VALUES (?1)", params![mark])?;
        }
        tx.commit()?;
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
        ring: &mut Ring,
        place: &Place,
        cursor: i64,
        link: &str,
    ) -> Result<Page, SyncError> {
        let asked = (place.generation > 0).then_some(place.generation);
        let said = self.ask(
            cloud,
            "vault_pull",
            json!({ "generation": asked, "after": cursor, "most": PAGE }),
        )?;
        let text = |name: &str| said[name].as_str().map(str::to_owned);
        let about = About {
            generation: number(&said, "generation")?,
            key: text("key_id"),
            sealed_terms: text("terms"),
            rotate: said["rotate"] == true,
            deleting: text("deleting"),
        };
        if said["stale"] == true {
            return self.steps(ring, place, about.generation, said["steps"].as_array());
        }
        if place.generation > 0 && about.generation != place.generation {
            return Err(SyncError::Nonsense);
        }
        // A key is changed by a step and never by the server's word. A first one may appear.
        if place.key.is_some() && place.key != about.key {
            return Err(SyncError::StepNotProven);
        }
        ring.catch_up(&said["wraps"]);
        let key = about.key.as_deref().and_then(|id| ring.find(id));
        if key.is_none() && (P::ALL_PRIVATE || (about.key.is_some() && ring.key().is_some())) {
            return Err(KeyError::KeyChanged.into());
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
            cursor,
            link: link.to_owned(),
            more: false,
            about,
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
            match self.read(key, page.about.generation, name, change)? {
                Read::Good(content) => page.good.push(content),
                Read::Locked => page.locked.push(seq),
                Read::Bad => page.bad.push((seq, name.to_owned())),
            }
        }
        if page.cursor > head || (changes.is_empty() && cursor != head) {
            return Err(SyncError::Nonsense);
        }
        page.more = page.cursor < head;
        Ok(Page::Changes(page))
    }

    /// Follows the steps from this device's generation to the server's. Each is signed with the key of
    /// the one before, and a new key comes sealed to this device by a device that had the old one.
    fn steps(
        &self,
        ring: &mut Ring,
        place: &Place,
        now: i64,
        steps: Option<&Vec<Value>>,
    ) -> Result<Page, SyncError> {
        if now < place.generation {
            return Ok(Page::Behind);
        }
        let (mut from, mut key, mut cleared) = (place.generation, place.key.clone(), false);
        let steps = steps.ok_or(SyncError::StepNotProven)?;
        for step in steps {
            let text = |name: &str| step[name].as_str().unwrap_or_default();
            if number(step, "generation")? != from + 1 {
                return Err(SyncError::StepNotProven);
            }
            let next = step["key_id"].as_str().map(str::to_owned);
            match key.as_deref().and_then(|id| ring.find(id)) {
                Some(old) => {
                    let proof = old.step_proof(
                        from,
                        text("kind"),
                        text("step_id"),
                        next.as_deref().unwrap_or_default(),
                    );
                    let next = next.as_deref().ok_or(SyncError::StepNotProven)?;
                    if text("proof") != proof {
                        return Err(SyncError::StepNotProven);
                    }
                    if ring.find(next).is_none() {
                        // This device was not given the new key, so it has to be let in again.
                        let sealed = step["wrap"].as_str().ok_or(SyncError::Locked)?;
                        ring.next(key.as_deref().unwrap_or_default(), sealed, next)?;
                    }
                }
                // A device that is not unlocked cannot check a signature. A rewrite takes nothing from it.
                None if !P::ALL_PRIVATE && step["kind"] == "rewrite" => {}
                None => return Err(SyncError::StepNotProven),
            }
            cleared |= step["kind"] == "clear";
            key = next;
            from += 1;
        }
        if from != now {
            return Err(SyncError::StepNotProven);
        }
        Ok(Page::Moved(Moved {
            now,
            cleared,
            key,
            steps: steps.clone(),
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
            .is_some_and(|v| v > 1)
        {
            return Err(SyncError::NewerApp);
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
            match self.page(cloud, ring, &place, place.cursor, &place.link)? {
                Page::Moved(moved) if moved.cleared => {
                    self.start_from(&moved, None, done)?;
                    return Ok(None);
                }
                Page::Moved(moved) => {
                    self.move_on(&moved)?;
                    return Ok(None);
                }
                Page::Behind => {
                    self.rewrite(
                        cloud,
                        ring,
                        Rewrite {
                            new_key: true,
                            terms: None,
                            behind: true,
                        },
                    )?;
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
                    // The history first, then the place in it: killed in between, the same page is read
                    // again.
                    if !page.good.is_empty()
                        && !self.product.apply(&page.good, &clears).map_err(SyncError::Disk)?
                    {
                        return Ok(None);
                    }
                    if page.cursor != place.cursor {
                        self.confirm(
                            &page.good,
                            Some((page.cursor, &page.link)),
                            &page.bad,
                            &page.locked,
                        )?;
                    }
                    done.received += page.good.len();
                    if !page.more {
                        return Ok(Some(page.about));
                    }
                }
            }
        }
    }

    /// Keeps what the server says beside the changes: which generation and key a device that is new here
    /// starts with, and the terms, which only the key opens.
    fn take_in(
        &mut self,
        ring: &Ring,
        place: &Place,
        clears: &[String],
        about: &About,
    ) -> Result<(), SyncError> {
        if place.generation == 0 {
            // A clear made before this device ever asked for the account was of what was on the device, and
            // that is gone. It says nothing about days the person had not seen here.
            for clear in clears {
                self.db
                    .execute("INSERT OR IGNORE INTO told VALUES (?1)", params![clear])?;
            }
        }
        if place.generation != about.generation || place.key != about.key {
            self.db.execute(
                "UPDATE place SET generation = ?1, key = ?2",
                params![about.generation, about.key],
            )?;
        }
        let Some(key) = about.key.as_deref().and_then(|id| ring.find(id)) else {
            return Ok(());
        };
        if place.sealed_terms == about.sealed_terms && about.sealed_terms.is_some() {
            return Ok(());
        }
        let sealed = about.sealed_terms.as_deref().ok_or(SyncError::Nonsense)?;
        let terms = key.open_terms(about.generation, sealed)?;
        self.db.execute(
            "UPDATE place SET sealed_terms = ?1, terms = ?2",
            params![sealed, terms],
        )?;
        let agreed = self.place()?.agreed().to_owned();
        self.product.set_terms(&agreed);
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
            tx.execute(
                "INSERT OR IGNORE INTO had VALUES (?1)",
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
            // Moved on in the meantime. The next read says by whom, and none of this counts as sent.
            return Ok(());
        }
        let (head, sent) = (number(&said, "head")?, items.len() as i64);
        let contents: Vec<Vec<u8>> = items.iter().map(|i| i.content.clone()).collect();
        // Every one was new and nothing of anyone else's came in between, so there is no need to read
        // these back.
        let alone = number(&said, "added")? == sent && head == place.cursor + sent;
        self.confirm(&contents, alone.then_some((head, link.as_str())), &[], &[])?;
        done.sent += items.len();
        Ok(())
    }

    /// The server has these. An item that has since become something else here still waits.
    fn confirm(
        &mut self,
        contents: &[Vec<u8>],
        to: Option<(i64, &str)>,
        bad: &[(i64, String)],
        locked: &[i64],
    ) -> Result<(), SyncError> {
        let mark = self.new_mark()?;
        let tx = self.db.transaction()?;
        tx.execute("UPDATE place SET mark = ?1", params![mark])?;
        for content in contents {
            tx.execute("INSERT OR IGNORE INTO had VALUES (?1)", params![digest(content)])?;
            if let Some(key) = P::key_of(content) {
                tx.execute(
                    "INSERT OR REPLACE INTO confirmed VALUES (?1, ?2)",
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
        for seq in locked {
            tx.execute("INSERT OR IGNORE INTO locked VALUES (?1)", params![seq])?;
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
        tx.execute_batch("DELETE FROM confirmed; DELETE FROM damaged; DELETE FROM locked;")?;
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

    /// Puts contents aside for `reason`. Asked again after a kill, it is given all of them again.
    fn hold(&self, reason: &str, contents: &[Vec<u8>]) -> Result<usize, SyncError> {
        let text: Vec<String> = contents.iter().map(|c| hex(c)).collect();
        write_whole(
            &self.folder.join(format!("held-{reason}.json")),
            json!(text).to_string().as_bytes(),
        )?;
        Ok(contents.len())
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

//! Keys. The account's key is made on the first device and the server never has it: it holds the key
//! sealed to a recovery key only the person has, and to each device the person approved.

use chacha20poly1305::{
    KeyInit, XChaCha20Poly1305, XNonce,
    aead::{Aead, Payload},
};
use hkdf::Hkdf;
use hmac::{Hmac, Mac};
use hpke::{
    Deserializable, Kem as _, OpModeR, OpModeS, PskBundle, Serializable, aead::ChaCha20Poly1305,
    kdf::HkdfSha256, kem::X25519HkdfSha256,
};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::collections::{BTreeMap, BTreeSet};
use zeroize::Zeroizing;

use crate::{Cloud, CloudError};

type Kem = X25519HkdfSha256;

#[derive(Debug, thiserror::Error, PartialEq, Eq)]
pub enum KeyError {
    #[error("that recovery key was not typed correctly")]
    Mistyped,
    #[error("that is not this account's recovery key")]
    WrongRecoveryKey,
    /// Another device set the account up first. Its keys stand and these were thrown away.
    #[error("this account is already protected; unlock it with a trusted device or the recovery key")]
    AlreadySetUp,
    #[error("the account's key changed; nothing was sent or read")]
    KeyChanged,
    /// The key offered is not the one the trusted device holds. It was thrown away.
    #[error("that code does not match; nothing was unlocked")]
    WrongCode,
    /// A device was put out and a trusted one has not made the new key yet. Until then only the recovery
    /// key lets a device in.
    #[error("the account is getting a new key; open the app on a trusted device, or use the recovery key")]
    NewKeyComing,
    #[error("this was changed too many times")]
    TooManyChoices,
    #[error("this device could not keep the key; nothing changed")]
    NotSaved,
    #[error("this could not be opened")]
    CannotOpen,
    #[error("this device could not make a key")]
    NoRandomness,
    #[error(transparent)]
    Cloud(#[from] CloudError),
}

/// Which history something belongs to. It is part of every seal, so nothing sealed for one app,
/// person or purpose opens as another.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Scope {
    pub app: String,
    pub person: String,
}

impl Scope {
    fn bound(&self, purpose: &str, more: &[&str]) -> Vec<u8> {
        // JSON of the parts: no two different lists read the same.
        json!([self.app, self.person, purpose, more])
            .to_string()
            .into_bytes()
    }
}

pub(crate) fn hex(bytes: &[u8]) -> String {
    bytes.iter().map(|b| format!("{b:02x}")).collect()
}

pub(crate) fn unhex(text: &str) -> Option<Vec<u8>> {
    if !text.len().is_multiple_of(2) || !text.bytes().all(|b| b.is_ascii_hexdigit()) {
        return None;
    }
    (0..text.len())
        .step_by(2)
        .map(|i| u8::from_str_radix(&text[i..i + 2], 16).ok())
        .collect()
}

fn random<const N: usize>() -> Result<Zeroizing<[u8; N]>, KeyError> {
    let mut out = Zeroizing::new([0u8; N]);
    getrandom::fill(out.as_mut_slice()).map_err(|_| KeyError::NoRandomness)?;
    Ok(out)
}

fn derive(secret: &[u8], purpose: &str) -> Zeroizing<[u8; 32]> {
    let mut out = Zeroizing::new([0u8; 32]);
    // Fails only for outputs over 8,160 bytes.
    let _ = Hkdf::<Sha256>::new(None, secret).expand(purpose.as_bytes(), out.as_mut_slice());
    out
}

fn seal(key: &[u8; 32], words: &[u8], bound: &[u8]) -> Result<Vec<u8>, KeyError> {
    let nonce = random::<24>()?;
    let sealed = XChaCha20Poly1305::new(key.into())
        .encrypt(
            &XNonce::from(*nonce),
            Payload {
                msg: words,
                aad: bound,
            },
        )
        .map_err(|_| KeyError::CannotOpen)?;
    Ok([nonce.as_slice(), &sealed].concat())
}

fn open(key: &[u8; 32], sealed: &[u8], bound: &[u8]) -> Result<Zeroizing<Vec<u8>>, KeyError> {
    let (nonce, words) = sealed.split_at_checked(24).ok_or(KeyError::CannotOpen)?;
    let nonce: [u8; 24] = nonce.try_into().map_err(|_| KeyError::CannotOpen)?;
    XChaCha20Poly1305::new(key.into())
        .decrypt(
            &XNonce::from(nonce),
            Payload {
                msg: words,
                aad: bound,
            },
        )
        .map(Zeroizing::new)
        .map_err(|_| KeyError::CannotOpen)
}

/// The key everything private on the account is sealed with.
#[derive(Clone)]
pub struct AccountKey {
    secret: Zeroizing<[u8; 32]>,
    scope: Scope,
}

impl std::fmt::Debug for AccountKey {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "AccountKey({})", self.id())
    }
}

/// Changes are sealed in steps of this many bytes, so their size says less about what is in them.
const STEP: usize = 256;

impl AccountKey {
    /// Names the key without saying anything about it.
    pub fn id(&self) -> String {
        hex(&derive(self.secret.as_slice(), "vault/key-id/v1")[..16])
    }

    pub fn scope(&self) -> &Scope {
        &self.scope
    }

    fn mac(&self, purpose: &str, parts: &Value) -> Vec<u8> {
        let key = derive(self.secret.as_slice(), purpose);
        // Any length of key will do for HMAC.
        let Ok(mut mac) = <Hmac<Sha256> as hmac::KeyInit>::new_from_slice(key.as_slice()) else {
            return Vec::new();
        };
        mac.update(parts.to_string().as_bytes());
        mac.finalize().into_bytes().to_vec()
    }

    /// Shows a server that this device holds the key.
    fn proof(&self) -> String {
        hex(&self.mac(
            "vault/device-proof/v1",
            &json!([self.scope.app, self.scope.person]),
        ))
    }

    /// Signs one step from a generation to the next, with the key of the one before. Only a device with
    /// that key can make a clear or a new key that others follow.
    pub(crate) fn step_proof(&self, from: i64, kind: &str, name: &str, key_id: &str) -> String {
        let step = json!([self.scope.app, self.scope.person, from, kind, name, key_id]);
        hex(&self.mac("vault/step/v1", &step))
    }

    /// Says that a device with this number and public key was let in by someone with the account's key.
    fn member(&self, device_id: &str, public_key: &str) -> String {
        hex(&self.mac("vault/member/v1", &json!([device_id, public_key])))
    }

    fn terms_bound(&self, generation: i64, step: &str) -> Vec<u8> {
        self.scope.bound("terms/v1", &[&generation.to_string(), step])
    }

    /// What the person agreed to have on the server, and when. It belongs to one step: words sealed for
    /// one that never came to be are of no use for another.
    pub(crate) fn seal_terms(&self, generation: i64, step: &str, terms: &Terms) -> Result<String, KeyError> {
        let key = derive(self.secret.as_slice(), "vault/terms/v1");
        let bound = self.terms_bound(generation, step);
        Ok(hex(&seal(
            &key,
            serde_json::to_string(terms)
                .map_err(|_| KeyError::CannotOpen)?
                .as_bytes(),
            &bound,
        )?))
    }

    pub(crate) fn open_terms(&self, generation: i64, step: &str, sealed: &str) -> Result<Terms, KeyError> {
        let key = derive(self.secret.as_slice(), "vault/terms/v1");
        let bound = self.terms_bound(generation, step);
        let words = open(&key, &unhex(sealed).ok_or(KeyError::CannotOpen)?, &bound)?;
        serde_json::from_slice(&words).map_err(|_| KeyError::CannotOpen)
    }

    /// What the trusted device shows and the new one is told. A server that offers a key of its own
    /// cannot know it.
    fn offer_code(&self, device_id: &str, public_key: &str) -> String {
        letters(&self.mac("vault/offer/v1", &json!([device_id, public_key]))[..10])
    }

    /// For the device's own keychain.
    pub fn to_keychain(&self) -> Zeroizing<Vec<u8>> {
        Zeroizing::new(self.secret.to_vec())
    }

    pub fn from_keychain(bytes: &[u8], scope: Scope) -> Option<AccountKey> {
        Some(AccountKey {
            secret: Zeroizing::new(bytes.try_into().ok()?),
            scope,
        })
    }

    /// The same content always has the same name, so sending it twice adds it once. Without the key the
    /// name says nothing, not even whether a guess at the content is right.
    pub(crate) fn name(&self, generation: i64, content: &[u8]) -> String {
        let key = derive(self.secret.as_slice(), "vault/change-name/v1");
        let Ok(mut mac) = <Hmac<Sha256> as hmac::KeyInit>::new_from_slice(key.as_slice()) else {
            return String::new();
        };
        mac.update(&generation.to_be_bytes());
        mac.update(content);
        hex(&mac.finalize().into_bytes())
    }

    pub(crate) fn seal(&self, generation: i64, name: &str, content: &[u8]) -> Result<String, KeyError> {
        let mut padded = Zeroizing::new(content.to_vec());
        padded.push(0x80);
        let steps = padded.len().next_multiple_of(STEP);
        padded.resize(steps, 0);
        let key = derive(self.secret.as_slice(), "vault/change/v1");
        let bound = self.scope.bound("change/v1", &[&generation.to_string(), name]);
        Ok(format!("1:{}", hex(&seal(&key, &padded, &bound)?)))
    }

    pub(crate) fn open(
        &self,
        generation: i64,
        name: &str,
        body: &str,
    ) -> Result<Zeroizing<Vec<u8>>, KeyError> {
        let sealed = body
            .strip_prefix("1:")
            .and_then(unhex)
            .ok_or(KeyError::CannotOpen)?;
        let key = derive(self.secret.as_slice(), "vault/change/v1");
        let bound = self.scope.bound("change/v1", &[&generation.to_string(), name]);
        let mut words = open(&key, &sealed, &bound)?;
        let end = words
            .iter()
            .rposition(|b| *b != 0)
            .filter(|at| words[*at] == 0x80)
            .ok_or(KeyError::CannotOpen)?;
        words.truncate(end);
        // The name was made from the content, so a name moved to other content is noticed.
        if self.name(generation, &words) != name {
            return Err(KeyError::CannotOpen);
        }
        Ok(words)
    }
}

// Crockford's alphabet: no I, L, O or U to misread.
const LETTERS: &[u8; 32] = b"0123456789ABCDEFGHJKMNPQRSTVWXYZ";

fn letters(bytes: &[u8]) -> String {
    let (mut out, mut held, mut bits) = (String::new(), 0u32, 0u32);
    for b in bytes {
        held = (held << 8) | u32::from(*b);
        bits += 8;
        while bits >= 5 {
            bits -= 5;
            out.push(LETTERS[(held >> bits) as usize & 31] as char);
        }
        held &= (1 << bits) - 1;
    }
    if bits > 0 {
        out.push(LETTERS[(held << (5 - bits)) as usize & 31] as char);
    }
    out.as_bytes()
        .chunks(4)
        .map(|c| String::from_utf8_lossy(c).into_owned())
        .collect::<Vec<_>>()
        .join("-")
}

fn unletters(text: &str) -> Option<Vec<u8>> {
    let (mut out, mut held, mut bits) = (Vec::new(), 0u32, 0u32);
    for c in text.chars().filter(|c| !c.is_whitespace() && *c != '-') {
        let c = match c.to_ascii_uppercase() {
            'O' => '0',
            'I' | 'L' => '1',
            c => c,
        };
        held = (held << 5) | LETTERS.iter().position(|l| *l as char == c)? as u32;
        bits += 5;
        if bits >= 8 {
            bits -= 8;
            out.push((held >> bits) as u8);
            held &= (1 << bits) - 1;
        }
    }
    (held == 0).then_some(out)
}

/// Shows a server that whoever asks has the recovery key itself, which no device keeps.
fn paper_word(recovery: &[u8]) -> String {
    hex(derive(recovery, "vault/paper-proof/v1").as_slice())
}

fn read_recovery(text: &str) -> Result<Zeroizing<Vec<u8>>, KeyError> {
    let all = Zeroizing::new(unletters(text).ok_or(KeyError::Mistyped)?);
    let (secret, check) = all.split_at_checked(32).ok_or(KeyError::Mistyped)?;
    if check != &Sha256::digest(secret)[..3] {
        return Err(KeyError::Mistyped);
    }
    Ok(Zeroizing::new(secret.to_vec()))
}

/// What the person agreed to have on the server, as the choices that stand. No clock is asked. A choice takes
/// the place of every one its device knew of. Two made without knowing of each other both stand, and then
/// the one that says less is what holds.
#[derive(Debug, Clone, PartialEq, Eq, Default, serde::Serialize, serde::Deserialize)]
pub(crate) struct Terms {
    stand: BTreeMap<Choice, String>,
    /// Every choice once made. One that is in here and does not stand was replaced. None is forgotten: a
    /// device that still has it standing would bring it back.
    made: BTreeSet<Choice>,
}

type Choice = String;
/// Nobody makes this many. Past it only a choice that says less is taken, so the list stays short.
const MOST_CHOICES: usize = 100;

impl Terms {
    pub fn first(text: &str) -> Terms {
        let mut terms = Terms::default();
        terms.stand.insert("first".into(), text.to_owned());
        terms.made.extend(terms.stand.keys().cloned());
        terms
    }

    /// The product's own words for what holds.
    pub fn text(&self) -> &str {
        self.stand
            .values()
            .min_by_key(|t| (t.len(), *t))
            .map_or("", String::as_str)
    }

    pub fn is_empty(&self) -> bool {
        self.made.is_empty()
    }

    /// With one more choice, made by someone who knows of all in here. A yes said again makes none.
    pub fn and_then(&self, text: &str) -> Result<Terms, KeyError> {
        let full = self.made.len() >= MOST_CHOICES;
        // A no said again is a new one: another device may have said yes to the last without this one
        // having heard.
        if self.stand.len() == 1 && self.text() == text && (full || !text.is_empty()) {
            return Ok(self.clone());
        }
        if full && text.len() >= self.text().len() {
            return Err(KeyError::TooManyChoices);
        }
        let choice = uuid()?;
        let mut made = self.made.clone();
        made.insert(choice.clone());
        Ok(Terms {
            stand: BTreeMap::from([(choice, text.to_owned())]),
            made,
        })
    }

    /// What is known when both are. The same whichever comes first, and however often.
    pub fn with(&self, other: &Terms) -> Terms {
        let mut stand = BTreeMap::new();
        for (one, another) in [(self, other), (other, self)] {
            for (choice, text) in &one.stand {
                if another.stand.contains_key(choice) || !another.made.contains(choice) {
                    stand.insert(choice.clone(), text.clone());
                }
            }
        }
        Terms {
            stand,
            made: self.made.union(&other.made).cloned().collect(),
        }
    }
}

/// The public half of a recovery key and a word only its holder and trusted devices know. With it a
/// device can seal a later account key to the same recovery key, which the person does not have to type
/// again, and whoever recovers can tell that key from one the server made up.
struct Card {
    public: Vec<u8>,
    word: Zeroizing<[u8; 32]>,
}

impl Card {
    fn of(recovery: &[u8]) -> (Card, <Kem as hpke::Kem>::PrivateKey) {
        let (private, public) = Kem::derive_keypair(derive(recovery, "vault/recovery-pair/v1").as_slice());
        let word = derive(recovery, "vault/recovery-word/v1");
        (
            Card {
                public: public.to_bytes().to_vec(),
                word,
            },
            private,
        )
    }

    fn seal(&self, key: &AccountKey) -> Result<String, KeyError> {
        let words = Zeroizing::new([self.public.as_slice(), self.word.as_slice()].concat());
        let with = derive(key.secret.as_slice(), "vault/card/v1");
        Ok(hex(&seal(
            &with,
            &words,
            &key.scope.bound("card/v1", &[&key.id()]),
        )?))
    }

    fn open(key: &AccountKey, sealed: &str) -> Result<Card, KeyError> {
        let with = derive(key.secret.as_slice(), "vault/card/v1");
        let bound = key.scope.bound("card/v1", &[&key.id()]);
        let words = open(&with, &unhex(sealed).ok_or(KeyError::CannotOpen)?, &bound)?;
        let (public, word) = words.split_at_checked(32).ok_or(KeyError::CannotOpen)?;
        let word = word.try_into().map_err(|_| KeyError::CannotOpen)?;
        Ok(Card {
            public: public.to_vec(),
            word: Zeroizing::new(word),
        })
    }

    /// The account key, for whoever holds the recovery key.
    fn wrap(&self, key: &AccountKey) -> Result<String, KeyError> {
        wrap_to(
            &self.public,
            &self.word,
            &key.scope.bound("recovery/v2", &[&key.id()]),
            key,
        )
    }
}

/// Seals a key to a public key, together with a word the other side already has: it opens only there,
/// and it opens only if whoever sealed it had the word too (HPKE's PSK mode, RFC 9180).
fn wrap_to(public: &[u8], word: &[u8; 32], bound: &[u8], key: &AccountKey) -> Result<String, KeyError> {
    let to = <Kem as hpke::Kem>::PublicKey::from_bytes(public).map_err(|_| KeyError::CannotOpen)?;
    let known = PskBundle::new(word, b"vault").map_err(|_| KeyError::CannotOpen)?;
    let mode = OpModeS::Psk(known);
    let (encapped, words) = hpke::single_shot_seal::<ChaCha20Poly1305, HkdfSha256, Kem>(
        &mode,
        &to,
        bound,
        key.secret.as_slice(),
        b"",
    )
    .map_err(|_| KeyError::CannotOpen)?;
    Ok(hex(&[encapped.to_bytes().as_slice(), &words].concat()))
}

fn unwrap_from(
    private: &<Kem as hpke::Kem>::PrivateKey,
    mode: &OpModeR<'_, Kem>,
    bound: &[u8],
    sealed: &str,
    scope: &Scope,
) -> Result<AccountKey, KeyError> {
    let bytes = unhex(sealed).ok_or(KeyError::CannotOpen)?;
    let (encapped, words) = bytes.split_at_checked(32).ok_or(KeyError::CannotOpen)?;
    let encapped = Deserializable::from_bytes(encapped).map_err(|_| KeyError::CannotOpen)?;
    let secret = hpke::single_shot_open::<ChaCha20Poly1305, HkdfSha256, Kem>(
        mode, private, &encapped, bound, words, b"",
    )
    .map(Zeroizing::new)
    .map_err(|_| KeyError::CannotOpen)?;
    AccountKey::from_keychain(&secret, scope.clone()).ok_or(KeyError::CannotOpen)
}

/// Keys made on the first device, before anything depends on them. They become the account's only when
/// the person has typed the recovery key back.
pub struct NewKeys {
    key: AccountKey,
    recovery: Zeroizing<String>,
}

impl NewKeys {
    pub fn make(scope: Scope) -> Result<NewKeys, KeyError> {
        let recovery = random::<32>()?;
        let check = Sha256::digest(recovery.as_slice());
        let words = letters(&[recovery.as_slice(), &check[..3]].concat());
        Ok(NewKeys {
            key: AccountKey {
                secret: random()?,
                scope,
            },
            recovery: Zeroizing::new(words),
        })
    }

    pub fn recovery_key(&self) -> &str {
        &self.recovery
    }

    /// `terms` is what the person agreed to have on the server, in the product's own words.
    pub fn set_up(
        self,
        cloud: &mut dyn Cloud,
        ring: &mut Ring,
        typed_back: &str,
        terms: &str,
    ) -> Result<(), KeyError> {
        let secret = read_recovery(typed_back)?;
        if *secret != *read_recovery(&self.recovery)? {
            return Err(KeyError::WrongRecoveryKey);
        }
        let (card, _) = Card::of(&secret);
        let asked = json!({ "key_id": self.key.id(), "recovery": card.wrap(&self.key)?, "card": card.seal(&self.key)?,
            "proof_hash": hex(&Sha256::digest(self.key.proof())), "paper_hash": hex(&Sha256::digest(paper_word(&secret))),
            "terms": self.key.seal_terms(1, "", &Terms::first(terms))? });
        let stands = cloud.call("vault_set_keys", asked)?;
        if stands["key_id"] != self.key.id() {
            return Err(KeyError::AlreadySetUp);
        }
        prove(cloud, &ring.device, &self.key, &paper_word(&secret))?;
        ring.keep(self.key)
    }
}

/// What this device holds: its own pair, and every key the account has had while it was on it. An older
/// key is still needed, to check a step that was signed with it.
pub struct Ring {
    pub device: Device,
    keys: Vec<AccountKey>,
    save: Save,
}

/// Puts a key in the device's keychain, for good, before anything depends on it.
pub type Save = Box<dyn FnMut(&[AccountKey]) -> Result<(), String> + Send>;

impl Ring {
    pub fn new(device: Device, keys: Vec<AccountKey>, save: Save) -> Ring {
        Ring { device, keys, save }
    }

    pub fn key(&self) -> Option<&AccountKey> {
        self.keys.last()
    }

    pub(crate) fn find(&self, id: &str) -> Option<&AccountKey> {
        self.keys.iter().find(|k| k.id() == id)
    }

    pub(crate) fn keep(&mut self, key: AccountKey) -> Result<(), KeyError> {
        let mut keys = self.keys.clone();
        keys.retain(|k| k.id() != key.id());
        keys.push(key);
        self.have(keys)
    }

    /// One from before the present key, for what was sealed with it.
    fn keep_older(&mut self, key: AccountKey) -> Result<(), KeyError> {
        if self.find(&key.id()).is_some() {
            return Ok(());
        }
        let mut keys = self.keys.clone();
        keys.insert(0, key);
        self.have(keys)
    }

    fn have(&mut self, keys: Vec<AccountKey>) -> Result<(), KeyError> {
        (self.save)(&keys).map_err(|_| KeyError::NotSaved)?;
        self.keys = keys;
        Ok(())
    }

    /// Opens the keys that were made while this device was away, each with the one before. One that does
    /// not open is passed over: whether the ring has what it needs is asked afterwards.
    pub(crate) fn catch_up(&mut self, wraps: &Value) {
        let Some(mut at) = self.key().map(AccountKey::id) else {
            return;
        };
        for step in wraps.as_array().into_iter().flatten() {
            if let (Some(id), Some(sealed)) = (step["key_id"].as_str(), step["wrap"].as_str())
                && self.next(&at, sealed, id).is_ok()
            {
                at = id.to_owned();
            }
        }
    }

    /// Opens the key that came after `old`, sealed to this device by one that had `old`.
    pub(crate) fn next(&mut self, old: &str, sealed: &str, id: &str) -> Result<(), KeyError> {
        if self.find(id).is_some() {
            return Ok(());
        }
        let old = self.find(old).ok_or(KeyError::KeyChanged)?;
        let word = derive(old.secret.as_slice(), "vault/next-key/v1");
        let known = PskBundle::new(word.as_slice(), b"vault").map_err(|_| KeyError::CannotOpen)?;
        let bound = old.scope.bound("next-key/v1", &[&self.device.id, id]);
        let key = unwrap_from(
            &self.device.secret,
            &OpModeR::Psk(known),
            &bound,
            sealed,
            &old.scope,
        )?;
        if key.id() != id {
            return Err(KeyError::KeyChanged);
        }
        self.keep(key)
    }
}

/// A key to take the place of `old`, and what the server needs so that every device that keeps its
/// place, and the recovery key, can open it. A device the server names without a word from someone who
/// had the old key is left out. None when the server already has a key that this ring does not.
pub(crate) fn turn_over(
    cloud: &mut dyn Cloud,
    ring: &Ring,
    old: &AccountKey,
) -> Result<Option<(AccountKey, Value)>, KeyError> {
    // The key the server's list and card were made with. After a restored backup that is an older one.
    let said = cloud.call("vault_card", json!({}))?;
    let Some(held) = ring.find(said["key_id"].as_str().unwrap_or_default()) else {
        return Ok(None);
    };
    let new = AccountKey {
        secret: random()?,
        scope: old.scope.clone(),
    };
    let word = derive(old.secret.as_slice(), "vault/next-key/v1");
    let mut devices = serde_json::Map::new();
    let listed = cloud.call("vault_devices", json!({}))?;
    for device in listed
        .as_array()
        .into_iter()
        .flatten()
        .filter(|d| d["proven"] == true)
    {
        let text = |name: &str| device[name].as_str().unwrap_or_default();
        let (id, public) = (text("device_id"), text("public_key"));
        if text("member") != held.member(id, public) {
            continue;
        }
        let bound = old.scope.bound("next-key/v1", &[id, &new.id()]);
        let sealed = wrap_to(&unhex(public).ok_or(KeyError::CannotOpen)?, &word, &bound, &new)?;
        devices.insert(
            id.to_owned(),
            json!({ "sealed": sealed, "member": new.member(id, public) }),
        );
    }
    let card = Card::open(held, said["card"].as_str().unwrap_or_default())?;
    let key = json!({ "key_id": new.id(), "recovery": card.wrap(&new)?, "card": card.seal(&new)?,
        "proof_hash": hex(&Sha256::digest(new.proof())), "devices": devices });
    Ok(Some((new, key)))
}

/// A random number in the form Postgres takes.
pub(crate) fn uuid() -> Result<String, KeyError> {
    let id = hex(random::<16>()?.as_slice());
    Ok(format!(
        "{}-{}-4{}-8{}-{}",
        &id[..8],
        &id[8..12],
        &id[13..16],
        &id[17..20],
        &id[20..32]
    ))
}

/// This device's own pair. The secret half stays in its keychain.
pub struct Device {
    pub id: String,
    secret: <Kem as hpke::Kem>::PrivateKey,
}

impl Device {
    pub fn make() -> Result<Device, KeyError> {
        Ok(Device {
            id: uuid()?,
            secret: Kem::gen_keypair().0,
        })
    }

    pub fn to_keychain(&self) -> Zeroizing<Vec<u8>> {
        Zeroizing::new(self.secret.to_bytes().to_vec())
    }

    pub fn from_keychain(id: &str, bytes: &[u8]) -> Option<Device> {
        Some(Device {
            id: id.to_owned(),
            secret: Deserializable::from_bytes(bytes).ok()?,
        })
    }

    /// Only this device can make it, so its place on the account is nobody else's to take.
    fn word(&self) -> String {
        hex(derive(self.secret.to_bytes().as_slice(), "vault/device-word/v1").as_slice())
    }

    pub fn public_key(&self) -> String {
        hex(&Kem::sk_to_pk(&self.secret).to_bytes())
    }
}

/// What both screens show while one device approves another. 80 bits: a server that puts its own key
/// in between would have to try about a septillion of them to find one that reads the same.
pub fn spoken_code(public_key: &str) -> String {
    letters(&Sha256::digest(format!("vault/code/v1 {public_key}"))[..10])
}

#[derive(Debug)]
pub enum Joined {
    /// Nobody has protected this account yet.
    New,
    /// There is a key and this device does not have it. Never answered by making another.
    Locked { recovery: String, key_id: String },
    /// A trusted device approved this one. The key is not used until the person typed that device's code.
    Offered(Offer),
    /// The ring holds the account's key.
    Unlocked,
}

/// A key that came through the server and may be the server's own.
#[derive(Debug)]
pub struct Offer {
    key: AccountKey,
    code: String,
}

impl Offer {
    pub fn accept(self, cloud: &mut dyn Cloud, ring: &mut Ring, typed: &str) -> Result<(), KeyError> {
        if unletters(typed).ok_or(KeyError::Mistyped)? != unletters(&self.code).ok_or(KeyError::Mistyped)? {
            return Err(KeyError::WrongCode);
        }
        prove(cloud, &ring.device, &self.key, "")?;
        ring.keep(self.key)
    }
}

fn prove(cloud: &mut dyn Cloud, device: &Device, key: &AccountKey, paper: &str) -> Result<(), KeyError> {
    let member = key.member(&device.id, &device.public_key());
    let said = cloud.call(
        "vault_prove",
        json!({ "proof": key.proof(), "member": member, "paper": paper }),
    )?;
    if said["proven"] == true {
        Ok(())
    } else if said["rotate"] == true {
        Err(KeyError::NewKeyComing)
    } else {
        Err(KeyError::KeyChanged)
    }
}

/// Puts this device on the account, or finds its place again, and says whether it can read it.
pub fn join(cloud: &mut dyn Cloud, scope: &Scope, ring: &mut Ring) -> Result<Joined, KeyError> {
    let device = &ring.device;
    let asked = json!({ "device_id": device.id, "public_key": device.public_key(), "word": device.word() });
    let said = cloud.call("vault_join", asked)?;
    let text = |name: &str| said.get(name).and_then(Value::as_str);
    let Some(key_id) = text("key_id") else {
        // A key here and none there is a server that lost them, not a new account.
        return if ring.key().is_some() {
            Err(KeyError::KeyChanged)
        } else {
            Ok(Joined::New)
        };
    };
    ring.catch_up(&said["wraps"]);
    if let Some(key) = ring.find(key_id).cloned() {
        let proven = said["proven"] == true;
        match if proven {
            Ok(())
        } else {
            prove(cloud, &ring.device, &key, "")
        } {
            Ok(()) => return Ok(Joined::Unlocked),
            // A revoke waits for its new key, so the one here shows nothing. The recovery key still does.
            Err(KeyError::NewKeyComing) => {}
            Err(other) => return Err(other),
        }
    }
    // One sealed with a key that has changed since is no use, and must not stand in the recovery key's way.
    if let Some(sealed) = text("sealed_key") {
        let bound = scope.bound("device/v1", &[&ring.device.id, key_id]);
        if let Ok(key) = unwrap_from(&ring.device.secret, &OpModeR::Base, &bound, sealed, scope)
            && key.id() == key_id
        {
            let code = key.offer_code(&ring.device.id, &ring.device.public_key());
            return Ok(Joined::Offered(Offer { key, code }));
        }
    }
    let recovery = text("recovery").unwrap_or_default().to_owned();
    Ok(Joined::Locked {
        recovery,
        key_id: key_id.to_owned(),
    })
}

/// Reads, with the recovery key, older keys that something beside the history is sealed with. A device that
/// was let in since has none of those, and `Synced::older` says so. How many it did not have.
pub fn open_older(
    cloud: &mut dyn Cloud,
    scope: &Scope,
    ring: &mut Ring,
    typed: &str,
) -> Result<usize, KeyError> {
    let (card, private) = Card::of(&read_recovery(typed)?);
    let (mut opened, mut wrong) = (0, false);
    for old in cloud.call("vault_olds", json!({}))?["olds"]
        .as_array()
        .into_iter()
        .flatten()
    {
        if let (Some(id), Some(sealed)) = (old["key_id"].as_str(), old["recovery"].as_str())
            && ring.find(id).is_none()
        {
            match from_paper(scope, &card, &private, id, sealed) {
                Ok(older) => {
                    ring.keep_older(older)?;
                    opened += 1;
                }
                Err(_) => wrong = true,
            }
        }
    }
    if wrong && opened == 0 {
        Err(KeyError::WrongRecoveryKey)
    } else {
        Ok(opened)
    }
}

fn from_paper(
    scope: &Scope,
    card: &Card,
    private: &<Kem as hpke::Kem>::PrivateKey,
    key_id: &str,
    sealed: &str,
) -> Result<AccountKey, KeyError> {
    let known = PskBundle::new(card.word.as_slice(), b"vault").map_err(|_| KeyError::CannotOpen)?;
    let bound = scope.bound("recovery/v2", &[key_id]);
    let key = unwrap_from(private, &OpModeR::Psk(known), &bound, sealed, scope)
        .map_err(|_| KeyError::WrongRecoveryKey)?;
    if key.id() == key_id {
        Ok(key)
    } else {
        Err(KeyError::KeyChanged)
    }
}

/// Opens a locked account with the recovery key alone.
pub fn recover(
    cloud: &mut dyn Cloud,
    scope: &Scope,
    ring: &mut Ring,
    recovery: &str,
    key_id: &str,
    typed: &str,
) -> Result<(), KeyError> {
    let secret = read_recovery(typed)?;
    let (card, private) = Card::of(&secret);
    let key = from_paper(scope, &card, &private, key_id, recovery)?;
    prove(cloud, &ring.device, &key, &paper_word(&secret))?;
    ring.keep(key)?;
    match open_older(cloud, scope, ring, typed) {
        // Something beside the history that this paper does not open holds nobody up. A sync says so.
        Ok(_) | Err(KeyError::WrongRecoveryKey) => Ok(()),
        Err(other) => Err(other),
    }
}

/// Gives the account's key to another device, after the person compared `spoken_code` on both screens.
/// `public_key` is the one that code was shown for. Gives back the code to type on the new device, which
/// only this account's key makes, or none when that device is no longer waiting or `key` is no longer the
/// account's: then this device has to sync first.
pub fn approve(
    cloud: &mut dyn Cloud,
    key: &AccountKey,
    device_id: &str,
    public_key: &str,
) -> Result<Option<String>, KeyError> {
    let to = unhex(public_key).ok_or(KeyError::CannotOpen)?;
    let to = <Kem as hpke::Kem>::PublicKey::from_bytes(&to).map_err(|_| KeyError::CannotOpen)?;
    let bound = key.scope.bound("device/v1", &[device_id, &key.id()]);
    let (encapped, words) = hpke::single_shot_seal::<ChaCha20Poly1305, HkdfSha256, Kem>(
        &OpModeS::Base,
        &to,
        &bound,
        key.secret.as_slice(),
        b"",
    )
    .map_err(|_| KeyError::CannotOpen)?;
    let sealed = hex(&[encapped.to_bytes().as_slice(), &words].concat());
    let asked =
        json!({ "device_id": device_id, "public_key": public_key, "sealed_key": sealed, "key_id": key.id() });
    let said = cloud.call("vault_approve", asked)?;
    Ok((said["approved"] == true).then(|| key.offer_code(device_id, public_key)))
}

#[cfg(test)]
mod tests {
    #![allow(clippy::unwrap_used)]
    use super::*;

    fn scope(person: &str) -> Scope {
        Scope {
            app: "kairo".into(),
            person: person.into(),
        }
    }

    /// A signature is of one step and one key, and a choice opens for the one step it went with.
    #[test]
    fn a_step_and_a_choice_are_of_one_moment() {
        let key = NewKeys::make(scope("a")).unwrap().key;
        let (one, two) = ("1".repeat(32), "2".repeat(32));
        let proof = key.step_proof(3, "rewrite", "s", &one);
        assert_eq!(proof, key.step_proof(3, "rewrite", "s", &one));
        for other in [
            key.step_proof(3, "rewrite", "s", &two),
            key.step_proof(4, "rewrite", "s", &one),
            key.step_proof(3, "clear", "s", &one),
            key.step_proof(3, "rewrite", "t", &one),
        ] {
            assert_ne!(proof, other);
        }
        let terms = Terms::first("notes");
        let sealed = key.seal_terms(3, "s", &terms).unwrap();
        assert_eq!(key.open_terms(3, "s", &sealed), Ok(terms));
        assert_eq!(key.open_terms(3, "t", &sealed), Err(KeyError::CannotOpen));
        assert_eq!(key.open_terms(4, "s", &sealed), Err(KeyError::CannotOpen));
    }

    /// A later no is undone only by a yes that knew of it, however many yeses there were.
    #[test]
    fn a_no_stands_until_a_yes_that_knows_of_it() {
        let start = Terms::first("notes");
        let yes = start
            .and_then("notes")
            .unwrap()
            .and_then("")
            .unwrap()
            .and_then("notes")
            .unwrap();
        let no = start.and_then("").unwrap();
        let both = yes.with(&no);
        assert_eq!((yes.text(), both.text()), ("notes", ""));
        assert_eq!(
            (&no.with(&yes), &both.with(&yes), &both.with(&both)),
            (&both, &both, &both)
        );
        let after = both.and_then("notes").unwrap();
        assert_eq!(after.with(&no).with(&yes), after);
        assert_eq!(after.text(), "notes");
        // An old no does not come back, however long ago it was replaced.
        let mut many = after;
        let end = loop {
            match many.and_then(if many.text().is_empty() { "notes" } else { "" }) {
                Ok(more) => many = more,
                Err(e) => break e,
            }
        };
        assert_eq!(end, KeyError::TooManyChoices);
        assert_eq!((many.with(&no), many.text()), (many.clone(), ""));
        assert!(many.and_then("").is_ok() && serde_json::to_string(&many).unwrap().len() < 7_000);
    }

    #[test]
    fn a_change_opens_only_as_what_it_was_sealed_as() {
        let key = NewKeys::make(scope("a")).unwrap().key;
        let words = b"a quiet day";
        let name = key.name(3, words);
        let body = key.seal(3, &name, words).unwrap();
        assert_eq!(*key.open(3, &name, &body).unwrap(), words);
        assert!(!body.contains(&hex(b"quiet")));
        let moved = AccountKey {
            secret: key.secret.clone(),
            scope: scope("b"),
        };
        let other = NewKeys::make(scope("a")).unwrap().key;
        assert_eq!(moved.open(3, &name, &body), Err(KeyError::CannotOpen));
        assert_eq!(other.open(3, &name, &body), Err(KeyError::CannotOpen));
        assert_eq!(key.open(4, &name, &body), Err(KeyError::CannotOpen));
        assert_eq!(
            key.open(3, &key.name(3, b"other"), &body),
            Err(KeyError::CannotOpen)
        );
        let mut flipped = body.clone().into_bytes();
        for at in 2..flipped.len() {
            let was = flipped[at];
            flipped[at] = if was == b'0' { b'1' } else { b'0' };
            assert!(
                key.open(3, &name, std::str::from_utf8(&flipped).unwrap())
                    .is_err(),
                "byte {at}"
            );
            flipped[at] = was;
        }
    }

    #[test]
    fn sizes_come_in_steps() {
        let key = NewKeys::make(scope("a")).unwrap().key;
        let size = |n: usize| key.seal(1, "x", &vec![7; n]).unwrap().len();
        assert_eq!(size(1), size(255));
        assert!(size(255) < size(256));
    }

    #[test]
    fn a_recovery_key_reads_back_and_a_slip_is_noticed() {
        let new = NewKeys::make(scope("a")).unwrap();
        let text = new.recovery_key().to_owned();
        assert_eq!(
            read_recovery(&text).unwrap(),
            read_recovery(&text.to_lowercase().replace('-', " ").replace('0', "o")).unwrap()
        );
        for at in text.char_indices().filter(|(_, c)| *c != '-').map(|(i, _)| i) {
            let mut wrong = text.clone().into_bytes();
            wrong[at] = if wrong[at] == b'7' { b'8' } else { b'7' };
            assert_eq!(
                read_recovery(std::str::from_utf8(&wrong).unwrap()),
                Err(KeyError::Mistyped),
                "letter {at}"
            );
        }
    }
}

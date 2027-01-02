//! One person's history on several devices through an account.
//!
//! The server keeps a numbered list of changes for each account and merges nothing. A product (Kairo,
//! Course Hub) says what it holds now as items and how to merge an item in; everything between is here.
//!
//! What waits to be sent is never written down. It is worked out: what the product holds now, less what
//! the server confirmed. So there is no queue to lose, to fall behind the store, or to outlive a clear.

mod account;
mod cloud;
mod seal;

pub use account::{Account, Held, Item, Product, SyncError, Synced};
pub use cloud::{Cloud, CloudError, Http};
pub use seal::{
    AccountKey, Device, Joined, KeyError, NewKeys, Offer, Ring, Save, Scope, approve, join, open_older,
    recover, spoken_code,
};

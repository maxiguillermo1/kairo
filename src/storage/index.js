/**
 * @fileoverview Storage layer public surface (local persistence).
 * @module storage
 *
 * All exports resolve through **`src/data/repositories`** so call sites stay stable while
 * implementations remain swappable (AsyncStorage today → SQLite/remote later).
 *
 * - AsyncStorage is only touched inside `src/data/storage/asyncStorage.ts` and migrations’ {@link KeyValueStore}.
 * - Prefer named functions (`getAllEntries`, …) from this module. Lint keeps UI off the calls that write
 *   a screen's old copy, by import and by property (audit rows 65 and 66).
 */
export * from '../data/repositories';
export * from './userDataTransfer';
/** Decision D1: "Sync journal notes" (Account). Also re-queues entries so the cloud matches. */
export { setSyncJournalNotes } from '../data/sync/journalNoteSync';

/**
 * @fileoverview Sync journal notes (`docs/DECISIONS.md` § 20, decision D1 in
 * docs/engineering/SYNC_DESIGN.md): note text leaves a phone only while the account's switch is on.
 * Off is the default. The switch is one setting for the account and syncs like the others.
 * @module data/sync/journalNoteSync
 */
import { getSettings, setSyncJournalNotesSetting } from '../storage/settingsStorage';
import { getAllEntries } from '../storage/moodStorage';
import { notifyJournalNotesRemoved, notifyMoodEntriesUpserted } from './syncBridge';

/** Read by push and pull through the cloud note policy. Throws if settings can't be read. */
export async function journalNotesSyncEnabled() {
    return (await getSettings()).syncJournalNotes === true;
}

/**
 * Makes the cloud follow a change of the switch, made here or brought by a pull. On: every mood
 * entry is queued, so each note uploads and the cloud keeps each day's newest. Off: one removal of
 * every note in the cloud is queued. The phone keeps every note either way.
 */
export async function applyJournalNotesSwitch(before, after) {
    if (before === after)
        return;
    if (after)
        notifyMoodEntriesUpserted(Object.values(await getAllEntries()).filter(Boolean));
    else
        notifyJournalNotesRemoved();
}

/** The person turns the switch on or off on this phone. */
export async function setSyncJournalNotes(enabled) {
    const { before, after } = await setSyncJournalNotesSetting(enabled);
    await applyJournalNotesSwitch(before, after);
}

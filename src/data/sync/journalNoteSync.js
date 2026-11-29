/**
 * @fileoverview Decision D1, option B (docs/engineering/SYNC_DESIGN.md §5): journal notes upload
 * only while "Sync journal notes" is on. Off is the default.
 * @module data/sync/journalNoteSync
 */
import { getSettings, setSyncJournalNotesSetting } from '../storage/settingsStorage';
import { getAllEntries } from '../storage/moodStorage';
import { notifyMoodEntriesUpserted } from './syncBridge';

/** Read by push and pull through the cloud note policy. Throws if settings can't be read. */
export async function journalNotesSyncEnabled() {
    return (await getSettings()).syncJournalNotes === true;
}

/**
 * Changes the setting, then queues every mood entry so the cloud matches it: turning it on uploads
 * existing notes, turning it off replaces them in the cloud with ''. The device keeps every note.
 */
export async function setSyncJournalNotes(enabled) {
    const before = await journalNotesSyncEnabled();
    await setSyncJournalNotesSetting(enabled);
    if (before === (enabled === true))
        return;
    notifyMoodEntriesUpserted(Object.values(await getAllEntries()).filter(Boolean));
}

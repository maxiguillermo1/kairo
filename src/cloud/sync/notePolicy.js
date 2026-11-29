/**
 * @fileoverview Whether journal note text may leave the device (decision D1). The data layer
 * registers the reader with the pull applier; push and pull ask here.
 * @module cloud/sync/notePolicy
 */
let reader = async () => false;

export function registerJournalNotePolicy(fn) {
    reader = fn ?? (async () => false);
}

/** False until a reader is registered. A reader that throws fails the caller, so nothing is sent. */
export async function journalNotesSyncEnabled() {
    return (await reader()) === true;
}

/**
 * @fileoverview The save a Journal edit makes.
 * @module features/journal/journalEditSave
 */
/**
 * The day as edited, with the text the editor opened with: the note changes only if the person
 * changed it, so a newer note a sync brought while the sheet was open stays (audit row 54).
 */
export function journalEditSave(editingEntry, mood, note) {
    return {
        ...editingEntry,
        mood,
        note: note.trim(),
        updatedAt: Date.now(),
        baseNote: editingEntry.note,
    };
}

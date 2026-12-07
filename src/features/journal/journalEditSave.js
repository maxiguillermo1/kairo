/**
 * @fileoverview The save a Journal edit makes.
 * @module features/journal/journalEditSave
 */
/**
 * The day as edited, with the grade and text the editor opened with: each changes only if the person
 * changed it, so a newer grade or note a sync brought while the sheet was open stays (audit rows 54, 64).
 */
export function journalEditSave(editingEntry, mood, note) {
    return {
        ...editingEntry,
        mood,
        note: note.trim(),
        updatedAt: Date.now(),
        baseMood: editingEntry.mood,
        baseNote: editingEntry.note,
    };
}

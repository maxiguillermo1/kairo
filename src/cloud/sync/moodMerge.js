/**
 * @fileoverview Mood merge for cloud pull (docs/engineering/SYNC_DESIGN.md §3 and §15). A day has two
 * parts, each with its own time: the grade (mood, or deleted) at `updatedAt`, and the note at
 * `noteAt` (`docs/DECISIONS.md` § 20). Each part keeps its newer value. A delete sets both parts: the
 * day is gone and its note is '' as of the delete. A date with a queued op is decided against that op
 * (audit rows 34, 35): only a strictly newer cloud part overrides it.
 * @module cloud/sync/moodMerge
 */
import { noteTimeOf } from '../../data/model/entry';

/** The cloud's note for a date, with its time: a tombstone clears the note as of the delete. */
function cloudNote(cloud, cloudDeletes, date) {
    if (cloud[date])
        return { note: cloud[date].note, at: noteTimeOf(cloud[date]) };
    if (cloudDeletes[date] != null)
        return { note: '', at: cloudDeletes[date] };
    return null;
}

/**
 * @param {Record<string, object>} local
 * @param {Record<string, object>} cloud live cloud rows by date
 * @param {{ pending?: Record<string, number>, pendingNotes?: Record<string, number>, cloudDeletes?: Record<string, number> }} [options]
 *   `pending`: dates with a queued upsert or delete on this device, and when it happened.
 *   `pendingNotes`: when the queued op's note changed; a save queued after a delete keeps the delete's
 *   clearing of the note (`syncOutbox.js`). `cloudDeletes`: cloud tombstones by date. Without a queued
 *   op, a live cloud row wins a tie and a tombstone loses one.
 */
export function mergeMoodEntries(local, cloud, { pending = {}, pendingNotes = {}, cloudDeletes = {} } = {}) {
    const out = { ...local };
    for (const date of new Set([...Object.keys(cloud), ...Object.keys(cloudDeletes)])) {
        const queuedAt = pending[date];
        const localEntry = local[date];
        if (!localEntry && queuedAt == null) {
            if (cloud[date])
                out[date] = cloud[date];
            continue;
        }
        // The local grade: the entry, or a queued delete (no entry) at its time.
        const localGradeAt = localEntry ? localEntry.updatedAt : queuedAt;
        const liveAt = cloud[date]?.updatedAt ?? -Infinity;
        const deletedAt = cloudDeletes[date] ?? -Infinity;
        const cloudGradeAt = Math.max(liveAt, deletedAt);
        const gradeFromCloud = queuedAt != null
            ? cloudGradeAt > queuedAt
            : liveAt >= deletedAt ? liveAt >= localGradeAt : deletedAt > localGradeAt;
        const grade = gradeFromCloud ? (liveAt >= deletedAt ? cloud[date] : null) : localEntry;
        if (!grade) {
            delete out[date];
            continue;
        }
        const localNote = localEntry
            ? { note: localEntry.note, at: Math.max(noteTimeOf(localEntry), pendingNotes[date] ?? 0) }
            : { note: '', at: queuedAt };
        const fromCloud = cloudNote(cloud, cloudDeletes, date);
        const note = queuedAt != null ? (fromCloud.at > localNote.at ? fromCloud : localNote) : (fromCloud.at >= localNote.at ? fromCloud : localNote);
        if (grade === localEntry && note === localNote)
            continue;
        out[date] = { date, mood: grade.mood, note: note.note, createdAt: grade.createdAt, updatedAt: grade.updatedAt, noteAt: note.at };
    }
    return out;
}

/**
 * Dates whose queued op lost both parts to the cloud: a strictly newer grade or delete, and a note
 * at least as new as the op's. Those ops must not be pushed. An op with a newer note still uploads it.
 * @param {Record<string, number>} pending date → when the queued op happened
 * @param {Record<string, number>} pendingNotes date → when the queued op's note changed
 */
export function supersededPendingDates(pending, pendingNotes, cloud, cloudDeletes) {
    return Object.keys(pending).filter((date) => {
        const cloudGradeAt = Math.max(cloud[date]?.updatedAt ?? -Infinity, cloudDeletes[date] ?? -Infinity);
        const note = cloudNote(cloud, cloudDeletes, date);
        return cloudGradeAt > pending[date] && note !== null && note.at >= pendingNotes[date];
    });
}

/**
 * Dates where this phone holds a newer note than the cloud row it just read: with note sync on, they
 * upload again (decision 20), for example after another phone removed the notes and sync came back on.
 */
export function notesNewerThanCloud(merged, cloud, cloudDeletes, pending) {
    return Object.keys(merged).filter((date) => {
        if (pending[date] != null)
            return false;
        const note = cloudNote(cloud, cloudDeletes, date);
        return note !== null && noteTimeOf(merged[date]) > note.at;
    });
}

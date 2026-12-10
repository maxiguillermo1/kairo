/**
 * @fileoverview Mood merge for cloud pull (docs/engineering/SYNC_DESIGN.md §3, §15 and §21). A day has
 * three parts, each with its own time: the grade (mood, createdAt) at `moodAt` (row 71), the note at
 * `noteAt` (`docs/DECISIONS.md` § 20), and whether the day exists, at `updatedAt`, the time of its
 * newest change or delete. Each part keeps its newer value. A delete clears the note as of the delete
 * and keeps the grade it removed, so a later change from another phone brings the day back with its
 * newest grade. A date with a queued op is decided against that op (audit rows 34, 35): only a
 * strictly newer cloud part overrides it.
 * @module cloud/sync/moodMerge
 */
import { moodTimeOf, noteTimeOf } from '../../data/model/entry';

/** A day as the merge sees it: deleted or not as of `at`, its grade (or none), and its note. */
function liveDay(entry, noteAt = noteTimeOf(entry)) {
    return {
        deleted: false,
        at: entry.updatedAt,
        grade: { mood: entry.mood, createdAt: entry.createdAt, at: moodTimeOf(entry) },
        note: { text: entry.note, at: noteAt },
    };
}

function deletedDay(at, grade) {
    return { deleted: true, at, grade: grade ?? null, note: { text: '', at } };
}

/** The cloud's copy of a date: its live row, or its tombstone with the grade it keeps. */
function cloudDay(cloud, cloudDeletes, cloudDeletedGrades, date) {
    if (cloud[date])
        return liveDay(cloud[date]);
    if (cloudDeletes[date] != null)
        return deletedDay(cloudDeletes[date], cloudDeletedGrades[date]);
    return null;
}

/**
 * The phone's copy of a date: its entry, or a queued delete with the grade it removed. A queued op's
 * note can be newer than the entry's: a save queued after a delete keeps the delete's clearing
 * (`syncOutbox.js`).
 */
function localDay(entry, queuedAt, queuedNoteAt, queuedGrade) {
    if (entry)
        return liveDay(entry, Math.max(noteTimeOf(entry), queuedNoteAt ?? 0));
    return deletedDay(queuedAt, queuedGrade);
}

const gradeTime = (grade) => grade?.at ?? -Infinity;

/**
 * Each part takes the newer copy. The cloud wins a tie of the grade or the note. A live cloud row
 * wins a tie of the day, and a tombstone loses one. With an op queued, only a strictly newer cloud
 * part wins.
 */
function mergeDay(here, there, queued) {
    const cloudWins = (cloudAt, localAt) => (queued ? cloudAt > localAt : cloudAt >= localAt);
    const dayFromCloud = queued || there.deleted ? there.at > here.at : there.at >= here.at;
    const gradeFromCloud = there.grade !== null && (here.grade === null || cloudWins(there.grade.at, here.grade.at));
    return {
        deleted: dayFromCloud ? there.deleted : here.deleted,
        at: Math.max(here.at, there.at),
        grade: gradeFromCloud ? there.grade : here.grade,
        note: cloudWins(there.note.at, here.note.at) ? there.note : here.note,
    };
}

function sameEntry(entry, next) {
    return entry.mood === next.mood
        && entry.note === next.note
        && entry.createdAt === next.createdAt
        && entry.updatedAt === next.updatedAt
        && noteTimeOf(entry) === next.noteAt
        && moodTimeOf(entry) === next.moodAt;
}

/**
 * @param {Record<string, object>} local
 * @param {Record<string, object>} cloud live cloud rows by date
 * @param {{ pending?: Record<string, number>, pendingNotes?: Record<string, number>, pendingGrades?: Record<string, object|null>, cloudDeletes?: Record<string, number>, cloudDeletedGrades?: Record<string, object> }} [options]
 *   `pending`: dates with a queued upsert or delete on this device, and when it happened.
 *   `pendingNotes`: when the queued op's note changed; a save queued after a delete keeps the delete's
 *   clearing of the note (`syncOutbox.js`). `pendingGrades`: the grade the queued op uploads,
 *   `{ mood, createdAt, at }`, which for a delete is the grade it removed. `cloudDeletes`: cloud
 *   tombstones by date, and `cloudDeletedGrades` the grade each one keeps. Without a queued op, a live
 *   cloud row wins a tie and a tombstone loses one.
 */
export function mergeMoodEntries(local, cloud, { pending = {}, pendingNotes = {}, pendingGrades = {}, cloudDeletes = {}, cloudDeletedGrades = {} } = {}) {
    const out = { ...local };
    for (const date of new Set([...Object.keys(cloud), ...Object.keys(cloudDeletes)])) {
        const queuedAt = pending[date];
        const localEntry = local[date];
        if (!localEntry && queuedAt == null) {
            if (cloud[date])
                out[date] = cloud[date];
            continue;
        }
        const here = localDay(localEntry, queuedAt, pendingNotes[date], pendingGrades[date]);
        const day = mergeDay(here, cloudDay(cloud, cloudDeletes, cloudDeletedGrades, date), queuedAt != null);
        if (day.deleted) {
            delete out[date];
            continue;
        }
        const next = {
            date,
            mood: day.grade.mood,
            note: day.note.text,
            createdAt: day.grade.createdAt,
            updatedAt: day.at,
            noteAt: day.note.at,
            moodAt: day.grade.at,
        };
        if (!localEntry || !sameEntry(localEntry, next))
            out[date] = next;
    }
    return out;
}

/**
 * Dates whose queued op lost every part to the cloud: a strictly newer day, and a grade and a note at
 * least as new as the op's. Those ops must not be pushed. An op with a newer part still uploads it.
 * @param {Record<string, number>} pending date → when the queued op happened
 * @param {Record<string, number>} pendingNotes date → when the queued op's note changed
 * @param {{ pendingGrades?: Record<string, object|null>, cloudDeletedGrades?: Record<string, object> }} [grades]
 */
export function supersededPendingDates(pending, pendingNotes, cloud, cloudDeletes, { pendingGrades = {}, cloudDeletedGrades = {} } = {}) {
    return Object.keys(pending).filter((date) => {
        const there = cloudDay(cloud, cloudDeletes, cloudDeletedGrades, date);
        return there !== null
            && there.at > pending[date]
            && gradeTime(there.grade) >= gradeTime(pendingGrades[date])
            && there.note.at >= pendingNotes[date];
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
        const there = cloudDay(cloud, cloudDeletes, {}, date);
        return there !== null && noteTimeOf(merged[date]) > there.note.at;
    });
}

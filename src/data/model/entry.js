/**
 * @fileoverview Canonical domain model helpers for Kairo entries.
 * @module data/model/entry
 *
 * This module is designed for analytics/ML readiness:
 * - deterministic transforms
 * - runtime validation at boundaries
 * - normalization of text inputs
 */
import { isValidLocalCalendarDayKey } from '../../lib/utils/date';
export const VALID_MOOD_GRADES = ['A+', 'A', 'B', 'C', 'D', 'F'];
export const VALID_MOOD_SET = new Set(VALID_MOOD_GRADES);
export const MAX_NOTE_LEN = 200; // must stay aligned with UI maxLength (does not change semantics)
/**
 * Validate a YYYY-MM-DD key (local date semantics).
 * This is the canonical date validator for storage + analytics.
 */
export function isValidISODateKey(date) {
    return isValidLocalCalendarDayKey(date);
}
export function normalizeNote(note) {
    // Normalize whitespace for analytics/ML while preserving user meaning.
    const s = String(note ?? '');
    // Collapse whitespace runs; keep newlines as single spaces (simpler for downstream).
    const collapsed = s.replace(/\s+/g, ' ').trim();
    return collapsed.slice(0, MAX_NOTE_LEN);
}
/**
 * When the entry's note last changed (`docs/DECISIONS.md` § 20). A day's grade and note each keep
 * their own time. An entry without a valid `noteAt` (written before notes had their own time) counts
 * its note as written at the entry's time, and an empty one as never written (0).
 */
export function noteTimeOf(entry) {
    const at = entry.noteAt;
    if (Number.isFinite(at) && at >= 0 && at <= entry.updatedAt)
        return at;
    return entry.note ? entry.updatedAt : 0;
}
/**
 * When the entry's grade last changed (audit row 71). The grade keeps its own time, as the note does,
 * so a save that changes only the note can't make the phone's older grade the newer one. `updatedAt`
 * stays the day's time: its newest change of either part. An entry without a valid `moodAt` (written
 * before grades had their own time, or uploaded by a build from before) counts its grade as written
 * at the entry's time. A grade is always written at some time, so 0 is no time.
 */
/**
 * The grade time a save gives a grade it didn't change, on a day this phone no longer holds: a sync
 * removed the day while the editor still showed it (audit row 75). It is earlier than any grade written,
 * so a grade the other phone's delete carried wins when the two meet.
 */
export const UNCHANGED_GRADE_TIME = 1;
export function moodTimeOf(entry) {
    const at = entry.moodAt;
    if (Number.isFinite(at) && at > 0 && at <= entry.updatedAt)
        return at;
    return entry.updatedAt;
}
export function isValidMoodEntry(v) {
    const e = v;
    return (!!e &&
        typeof e === 'object' &&
        typeof e.date === 'string' &&
        isValidISODateKey(e.date) &&
        typeof e.note === 'string' &&
        typeof e.createdAt === 'number' &&
        typeof e.updatedAt === 'number' &&
        typeof e.mood === 'string' &&
        VALID_MOOD_SET.has(e.mood) &&
        e.createdAt <= e.updatedAt);
}
/**
 * Validate a full entries record.
 * - Ensures keys are valid ISO date keys
 * - Ensures values are valid MoodEntry
 * - Ensures record key matches entry.date
 */
export function validateEntriesRecord(raw) {
    const out = {};
    if (!raw || typeof raw !== 'object' || Array.isArray(raw))
        return out;
    for (const [k, v] of Object.entries(raw)) {
        if (!isValidISODateKey(k))
            continue;
        if (!isValidMoodEntry(v))
            continue;
        const e = v;
        if (e.date !== k)
            continue;
        out[k] = { ...e, noteAt: noteTimeOf(e), moodAt: moodTimeOf(e) };
    }
    return out;
}

/**
 * @fileoverview A reminder's parts and their times (audit row 74, docs/engineering/SYNC_DESIGN.md §23).
 * Whether a reminder is done, its time of day and its place in the day's order each change on their
 * own, so each keeps the time it last changed: two phones can change different parts of one reminder
 * and keep both. A reminder without a part's time (made before row 74) reads it as set when the
 * reminder was made.
 * @module lib/todos/reminderParts
 */
export const REMINDER_PARTS = [
    { key: 'done', at: 'doneAt' },
    { key: 'reminderMinutes', at: 'remindAt' },
    { key: 'sortIndex', at: 'orderAt' },
];

/** When `part` of the reminder last changed. */
export function reminderPartTime(item, part) {
    const at = item?.[part.at];
    if (Number.isFinite(at) && at > 0)
        return at;
    return Number.isFinite(item?.createdAt) ? item.createdAt : 0;
}

/**
 * When the reminder last changed in a way that keeps it: made, marked done or open, or given a time.
 * Its place in the order doesn't count, so a reorder on a phone that missed a delete can't bring the
 * reminder back.
 */
export function reminderLiveAt(item) {
    return Math.max(Number.isFinite(item?.createdAt) ? item.createdAt : 0, reminderPartTime(item, REMINDER_PARTS[0]), reminderPartTime(item, REMINDER_PARTS[1]));
}

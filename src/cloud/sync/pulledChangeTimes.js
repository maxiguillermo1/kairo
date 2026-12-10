/**
 * @fileoverview Every change time a pull takes in (audit row 86, docs/engineering/SYNC_DESIGN.md §34).
 * The phone's next change must order after each, so these are the times the merges order by: a mood
 * day's own, its grade's and its note's, a goal's own, its fields' and each part's inside the goal, a
 * reminder's own and each part's inside the item (with the time it was made, which a part without a
 * time reads as its own), a check-off's, a logged day's, a setting's and each tracked habit's switch.
 * @module cloud/sync/pulledChangeTimes
 */
import { GOAL_PARTS } from '../../data/model/goal';
import { REMINDER_PARTS } from '../../lib/todos/reminderParts';

const ROW_TIMES = {
    mood_entries: (row) => [row.updated_at_ms, row.mood_at_ms, row.note_at_ms],
    habit_selections: (row) => [row.updated_at_ms],
    goals: (row) => [row.updated_at_ms, row.fields_at_ms, ...GOAL_PARTS.map((part) => row.payload_json?.[part.at])],
    goal_progress: (row) => [row.updated_at_ms],
    reminder_items: (row) => [row.updated_at_ms, row.item_json?.createdAt, ...REMINDER_PARTS.map((part) => row.item_json?.[part.at])],
    setting_items: (row) => [row.updated_at_ms],
};

/**
 * The change times in `rowsByTable` (rows read from each table named in it) and in `trackedRow`, the
 * account's tracked habits row. Values come as the cloud sent them; the change clock checks each.
 */
export function* pulledChangeTimes(rowsByTable, trackedRow) {
    for (const [table, rows] of Object.entries(rowsByTable)) {
        const times = ROW_TIMES[table];
        if (!times)
            throw new Error(`pulledChangeTimes: no change times listed for ${table}`);
        for (const row of rows ?? [])
            yield* times(row);
    }
    const habitTimes = trackedRow?.habit_times;
    if (habitTimes && typeof habitTimes === 'object')
        yield* Object.values(habitTimes);
}

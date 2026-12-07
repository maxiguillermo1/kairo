/**
 * @fileoverview Pull's merge for habit check-offs, which sync as records: one cloud row per
 * check-off, a cleared one kept as a tombstone (docs/engineering/SYNC_DESIGN.md §10, audit row 44).
 * @module cloud/sync/habitMerge
 */
import { isHabitId } from '../../lib/constants/habitsCatalog';
import { isValidISODateKey } from '../../data/model/entry';

export const habitKey = (date, habitId) => `${date}|${habitId}`;

/** Cloud rows by check-off: whether it is set, and when it last changed. */
export function parseHabitRows(rows) {
    const out = new Map();
    for (const row of rows ?? []) {
        if (!isValidISODateKey(row.date) || !isHabitId(row.habit_id))
            continue;
        out.set(habitKey(row.date, row.habit_id), {
            date: row.date,
            habitId: row.habit_id,
            checked: !row.deleted_at,
            at: Number(row.updated_at_ms) || 0,
        });
    }
    return out;
}

/** Queued habit changes by check-off: when the latest one happened, and its op id. */
export function queuedHabitChanges(ops) {
    const out = new Map();
    for (const op of ops) {
        if (op.kind !== 'habit_change')
            continue;
        const key = habitKey(op.date, op.habitId);
        if (!out.has(key) || out.get(key).at <= op.at)
            out.set(key, { at: op.at, id: op.id });
    }
    return out;
}

/**
 * The phone's check-offs after a pull. A cloud row wins unless this phone changed the check-off at
 * the same time or later, in a queued change or earlier this session (`changedAt`). A check-off
 * with no cloud row stays as the phone has it.
 */
export function mergeHabitSelections(local, cloud, queued, changedAt = new Map()) {
    const days = {};
    for (const [date, ids] of Object.entries(local ?? {}))
        days[date] = new Set(ids);
    for (const [key, row] of cloud) {
        const mine = Math.max(queued.get(key)?.at ?? -Infinity, changedAt.get(key) ?? -Infinity);
        if (mine >= row.at)
            continue;
        const ids = (days[row.date] ??= new Set());
        if (row.checked)
            ids.add(row.habitId);
        else
            ids.delete(row.habitId);
    }
    const out = {};
    for (const [date, ids] of Object.entries(days)) {
        if (ids.size > 0)
            out[date] = [...ids];
    }
    return out;
}

/** Ids of queued changes the cloud already has a newer row for: those must not be pushed. */
export function supersededHabitChanges(cloud, queued) {
    const ids = [];
    for (const [key, op] of queued) {
        if ((cloud.get(key)?.at ?? -Infinity) > op.at)
            ids.push(op.id);
    }
    return ids;
}

/**
 * @fileoverview Pull's patch for goals (gate 8, docs/engineering/SYNC_DESIGN.md §14). The pull reads
 * only the goal and progress rows changed since its cursor and applies each to the phone's goals: a
 * goal row sets the goal's fields and keeps its history, a progress row sets or clears one day, and
 * a tombstone removes the goal or the day. It runs only while the phone has no goal change of its own
 * waiting (audit row 45), when the cloud holds everything the phone made.
 * @module cloud/sync/goalMerge
 */
import { isValidISODateKey } from '../../data/model/entry';

const byDate = (a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0);

/** The phone's goals by id after `goalRows` and `progressRows` from the cloud are applied. */
export function applyGoalRows(goalsById, goalRows, progressRows) {
    const out = { ...goalsById };
    for (const row of goalRows ?? []) {
        if (row.deleted_at) {
            delete out[row.id];
            continue;
        }
        const base = row.payload_json;
        if (!base?.id || base.id !== row.id)
            continue;
        // Row 72: the database keeps a goal's fields and its activity apart, so the row's time can be a
        // later log from another phone than the fields' own. The goal keeps the later activity time.
        out[row.id] = {
            ...base,
            history: out[row.id]?.history ?? [],
            updatedAt: Math.max(Number(base.updatedAt) || 0, Number(row.updated_at_ms) || 0),
        };
    }
    for (const row of progressRows ?? []) {
        const goal = out[row.goal_id];
        if (!goal || !isValidISODateKey(row.date))
            continue;
        const history = goal.history.filter((h) => h.date !== row.date);
        if (!row.deleted_at)
            history.push({ id: `${row.goal_id}:${row.date}`, date: row.date, value: row.value, note: row.note ?? '', createdAt: row.created_at_ms });
        out[row.goal_id] = { ...goal, history: history.sort(byDate) };
    }
    return out;
}

/**
 * @fileoverview Pull's merge for reminders, which sync as items: one cloud row per reminder, a
 * deleted one kept as a tombstone (docs/engineering/SYNC_DESIGN.md §12, audit row 46). Outbox ops
 * name the reminder `itemId`, because `id` is the op's own id.
 * @module cloud/sync/reminderMerge
 */
import { isValidISODateKey } from '../../data/model/entry';

/** Cloud rows by reminder id: its day, the item, whether it was deleted, and when it last changed. */
export function parseReminderRows(rows) {
    const out = new Map();
    for (const row of rows ?? []) {
        const deleted = Boolean(row.deleted_at);
        if (!row.id || !isValidISODateKey(row.date) || (!deleted && row.item_json?.id !== row.id))
            continue;
        out.set(row.id, { itemId: row.id, date: row.date, item: row.item_json, deleted, at: Number(row.updated_at_ms) || 0 });
    }
    return out;
}

/** Queued reminder changes by reminder id: when the latest one happened, and its op id. */
export function queuedReminderChanges(ops) {
    const out = new Map();
    for (const op of ops) {
        if (op.kind !== 'reminder_change')
            continue;
        if (!out.has(op.itemId) || out.get(op.itemId).at <= op.at)
            out.set(op.itemId, { at: op.at, id: op.id });
    }
    return out;
}

/**
 * One day's reminders after a pull. A cloud row wins unless this phone changed that reminder at the
 * same time or later, in a queued change or earlier this session (`changedAt`). A reminder with no
 * cloud row stays as the phone has it.
 */
export function mergeReminderDay(local, rows, queued, changedAt = new Map()) {
    const byId = new Map((local ?? []).map((item) => [item.id, item]));
    for (const row of rows) {
        const mine = Math.max(queued.get(row.itemId)?.at ?? -Infinity, changedAt.get(row.itemId) ?? -Infinity);
        if (mine >= row.at)
            continue;
        if (row.deleted)
            byId.delete(row.itemId);
        else
            byId.set(row.itemId, row.item);
    }
    return [...byId.values()];
}

/** Op ids of queued changes the cloud already has a newer row for: those must not be pushed. */
export function supersededReminderChanges(cloud, queued) {
    const ids = [];
    for (const [itemId, op] of queued) {
        if ((cloud.get(itemId)?.at ?? -Infinity) > op.at)
            ids.push(op.id);
    }
    return ids;
}

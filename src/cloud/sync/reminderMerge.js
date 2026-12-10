/**
 * @fileoverview Pull's merge for reminders, which sync as items: one cloud row per reminder, a
 * deleted one kept as a tombstone (docs/engineering/SYNC_DESIGN.md §12, audit row 46). Each part of a
 * reminder, done or not, its time of day and its place in the order, keeps its newer value by its own
 * time, and whether it exists goes with the later of its last change that keeps it and its delete
 * (§23, audit row 74). Outbox ops name the reminder `itemId`, because `id` is the op's own id.
 * @module cloud/sync/reminderMerge
 */
import { isValidISODateKey } from '../../data/model/entry';
import { REMINDER_PARTS, reminderLiveAt, reminderPartTime } from '../../lib/todos/reminderParts';

/** Cloud rows by reminder id: its day, the item, whether it was deleted, and when it last changed in a way that keeps it. */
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

/** Queued reminder changes by reminder id: the latest one's time, op id, and what it uploads. */
export function queuedReminderChanges(ops) {
    const out = new Map();
    for (const op of ops) {
        if (op.kind !== 'reminder_change')
            continue;
        if (!out.has(op.itemId) || out.get(op.itemId).at <= op.at)
            out.set(op.itemId, { at: op.at, id: op.id, deleted: op.deleted === true, item: op.item ?? null });
    }
    return out;
}

const hasPart = (item, part) => item != null && part.key in item;

/**
 * The newer of two copies of a reminder, part by part. Without a change of this phone's waiting, the
 * cloud wins a tie of a part, and a live cloud row wins a tie of whether the reminder exists while a
 * tombstone loses one; with one waiting, only a strictly newer cloud part wins.
 */
function mergeReminder(here, there, pending) {
    const cloudWins = (cloudAt, localAt) => (pending ? cloudAt > localAt : cloudAt >= localAt);
    const dayFromCloud = pending || there.deleted ? there.at > here.at : there.at >= here.at;
    if (dayFromCloud ? there.deleted : here.deleted)
        return null;
    const base = here.deleted ? there.item : there.deleted ? here.item : dayFromCloud ? there.item : here.item;
    const next = { ...base };
    for (const part of REMINDER_PARTS) {
        const fromCloud = hasPart(there.item, part) && (!hasPart(here.item, part) || cloudWins(reminderPartTime(there.item, part), reminderPartTime(here.item, part)));
        const source = fromCloud ? there.item : here.item;
        if (hasPart(source, part)) {
            next[part.key] = source[part.key];
            next[part.at] = reminderPartTime(source, part);
        }
    }
    return next;
}

/**
 * One day's reminders after a pull. A reminder this phone changed (`queued`, or earlier this session in
 * `changedAt`) but no longer holds was deleted here. A reminder with no cloud row stays as the phone has it.
 */
export function mergeReminderDay(local, rows, queued, changedAt = new Map()) {
    const byId = new Map((local ?? []).map((item) => [item.id, item]));
    for (const row of rows) {
        const op = queued.get(row.itemId);
        const pendingAt = Math.max(op?.at ?? -Infinity, changedAt.get(row.itemId) ?? -Infinity);
        const mine = byId.get(row.itemId);
        const here = mine
            ? { deleted: false, at: reminderLiveAt(mine), item: mine }
            : pendingAt > -Infinity ? { deleted: true, at: pendingAt, item: op?.deleted ? op.item : null } : null;
        if (!here) {
            if (!row.deleted)
                byId.set(row.itemId, row.item);
            continue;
        }
        const merged = mergeReminder(here, row, pendingAt > -Infinity);
        if (merged)
            byId.set(row.itemId, merged);
        else
            byId.delete(row.itemId);
    }
    return [...byId.values()];
}

/**
 * Op ids of queued changes the cloud already has everything of, strictly newer: whether the reminder
 * exists and each part the op uploads. Those must not be pushed. An op with a newer part still uploads it.
 */
export function supersededReminderChanges(cloud, queued) {
    const ids = [];
    for (const [itemId, op] of queued) {
        const row = cloud.get(itemId);
        if (!row)
            continue;
        const opAt = op.deleted || !op.item ? op.at : reminderLiveAt(op.item);
        const partsOlder = REMINDER_PARTS.every((part) => !hasPart(op.item, part) || (hasPart(row.item, part) && reminderPartTime(row.item, part) > reminderPartTime(op.item, part)));
        if (row.at > opAt && partsOlder)
            ids.push(op.id);
    }
    return ids;
}

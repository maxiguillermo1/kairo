/**
 * @fileoverview Mood merge for cloud pull: last write wins, deletes included, and a date with a
 * queued op is decided against that op (docs/engineering/SYNC_DESIGN.md §3; audit rows 34, 35).
 * @module cloud/sync/moodMerge
 */
/**
 * @param {Record<string, object>} local
 * @param {Record<string, object>} cloud live cloud rows by date
 * @param {{ pending?: Record<string, number>, cloudDeletes?: Record<string, number> }} [options]
 *   `pending`: dates with a queued upsert or delete on this device, and when it happened. Only a
 *   strictly newer cloud row or tombstone overrides one. `cloudDeletes`: cloud tombstones by date.
 *   Other dates: newer wins, cloud wins ties.
 */
export function mergeMoodEntries(local, cloud, { pending = {}, cloudDeletes = {} } = {}) {
    const out = { ...local };
    for (const [date, cloudEntry] of Object.entries(cloud)) {
        const queuedAt = pending[date];
        if (queuedAt != null) {
            if (cloudEntry.updatedAt > queuedAt)
                out[date] = cloudEntry;
            continue;
        }
        const localEntry = local[date];
        if (!localEntry || cloudEntry.updatedAt >= localEntry.updatedAt)
            out[date] = cloudEntry;
    }
    for (const [date, deletedAt] of Object.entries(cloudDeletes)) {
        const queuedAt = pending[date];
        const newerThanLocal = queuedAt != null ? deletedAt > queuedAt : out[date] && out[date].updatedAt < deletedAt;
        if (newerThanLocal)
            delete out[date];
    }
    return out;
}
/** Dates whose queued op lost to a newer cloud row or tombstone: those ops must not be pushed. */
export function supersededPendingDates(pending, cloud, cloudDeletes) {
    return Object.keys(pending).filter((date) => (cloud[date]?.updatedAt ?? -Infinity) > pending[date] || (cloudDeletes[date] ?? -Infinity) > pending[date]);
}

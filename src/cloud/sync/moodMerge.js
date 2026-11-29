/**
 * @fileoverview Last-write-wins mood merge for cloud pull, with deletes (audit row 35).
 * @module cloud/sync/moodMerge
 */
/**
 * Merge cloud moods into local by `updatedAt` (cloud wins ties; local-only dates kept).
 * @param {Record<string, object>} local
 * @param {Record<string, object>} cloud live cloud rows by date
 * @param {{ localDeletes?: Record<string, number>, cloudDeletes?: Record<string, number> }} [deletes]
 *   `localDeletes`: deletes queued on this device and not yet confirmed by the cloud (date → ms).
 *   A cloud row no newer than one is not brought back. `cloudDeletes`: cloud tombstones (date → ms),
 *   which remove a local entry older than them.
 */
export function mergeMoodEntries(local, cloud, { localDeletes = {}, cloudDeletes = {} } = {}) {
    const out = { ...local };
    for (const [date, cloudEntry] of Object.entries(cloud)) {
        const deletedAt = localDeletes[date];
        if (deletedAt != null && cloudEntry.updatedAt <= deletedAt)
            continue;
        const localEntry = local[date];
        if (!localEntry || cloudEntry.updatedAt >= localEntry.updatedAt) {
            out[date] = cloudEntry;
        }
    }
    for (const [date, deletedAt] of Object.entries(cloudDeletes)) {
        if (out[date] && out[date].updatedAt < deletedAt)
            delete out[date];
    }
    return out;
}

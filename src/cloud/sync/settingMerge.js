/**
 * @fileoverview Pull's merge for shared settings, which sync as records: one cloud row per setting,
 * with the time it last changed (docs/engineering/SYNC_DESIGN.md §13, audit row 50).
 * @module cloud/sync/settingMerge
 */

/** Cloud rows by setting key: the value and when it last changed. */
export function parseSettingRows(rows) {
    const out = new Map();
    for (const row of rows ?? []) {
        if (typeof row.key !== 'string' || row.value_json === undefined || row.value_json === null)
            continue;
        out.set(row.key, { value: row.value_json, at: Number(row.updated_at_ms) || 0 });
    }
    return out;
}

/**
 * The phone's settings after a pull, with the time each last changed. A cloud row at the same time or
 * later than the phone's own change wins: an equal time is this phone's own upload, or a tie the cloud
 * has settled. Otherwise the phone keeps its value, which it has queued or will upload.
 */
export function mergeSettings({ values, times }, cloud) {
    const next = { values: { ...values }, times: { ...times } };
    for (const [key, row] of cloud) {
        if (row.at < (times[key] ?? 0))
            continue;
        next.values[key] = row.value;
        next.times[key] = row.at;
    }
    return next;
}

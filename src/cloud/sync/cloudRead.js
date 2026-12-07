/**
 * @fileoverview The only way sync code reads Supabase tables (audit row 37). A Supabase project
 * returns at most `max_rows` rows per request, 1,000 by default, and drops the rest without an
 * error. selectAllRows reads a user's rows a page at a time, in primary-key order, until the server
 * counts none left. ESLint rejects a bare `.from(...).select(...)` elsewhere in src/cloud.
 * @module cloud/sync/cloudRead
 */
export const PAGE_SIZE = 1000;

/** A PostgREST filter value in double quotes, so `,` `.` `:` `(` `)` stay part of the value. */
function quoted(value) {
    return `"${String(value).replace(/["\\]/g, (c) => `\\${c}`)}"`;
}

/**
 * The PostgREST `or` filter for rows strictly after `row` in `key` order, such as
 * `date.gt."2026-01-01",and(date.eq."2026-01-01",habit_id.gt."workout")`.
 */
export function rowsAfterFilter(key, row) {
    return key
        .map((column, i) => {
            const after = `${column}.gt.${quoted(row[column])}`;
            if (i === 0)
                return after;
            const same = key.slice(0, i).map((c) => `${c}.eq.${quoted(row[c])}`);
            return `and(${[...same, after].join(',')})`;
        })
        .join(',');
}

const sameKey = (key, a, b) => key.every((column) => a[column] === b[column]);

/**
 * Every row of `table` that belongs to `userId`. `key` is the table's primary key after `user_id`,
 * and `columns` must include it. Keyset paging (rows after the last key read, not an offset) stays
 * complete when the server returns fewer rows than asked, and when another device adds or deletes
 * rows during the read.
 */
/**
 * Gate 8: the server's watermark, read before a pull's first page (docs/engineering/SYNC_DESIGN.md
 * §14). Null when the server has no such function yet; the pull then reads every row, as before.
 */
export async function readSyncWatermark(client) {
    const { data, error } = await client.rpc('sync_watermark');
    return error || data == null ? null : String(data);
}
/**
 * `since`, when given, keeps only rows changed at or after that watermark (gate 8).
 */
export async function selectAllRows(client, table, { userId, columns, key, since, pageSize = PAGE_SIZE }) {
    const selected = new Set(columns.split(',').map((c) => c.trim()));
    const missing = key.filter((column) => !selected.has(column));
    if (missing.length > 0)
        throw new Error(`selectAllRows(${table}): columns must include the key (${missing.join(', ')})`);
    const rows = [];
    let last = null;
    for (;;) {
        let query = client.from(table).select(columns, { count: 'exact' }).eq('user_id', userId);
        if (since != null)
            query = query.gte('changed_xid', since);
        if (last)
            query = key.length === 1 ? query.gt(key[0], last[key[0]]) : query.or(rowsAfterFilter(key, last));
        for (const column of key)
            query = query.order(column, { ascending: true });
        const { data, count, error } = await query.limit(pageSize);
        if (error)
            throw error;
        const page = data ?? [];
        rows.push(...page);
        // `count` is how many rows were left from this page on. Without one, an empty page ends it.
        if (count == null ? page.length === 0 : page.length >= count)
            return rows;
        const next = page[page.length - 1];
        if (!next || (last && sameKey(key, last, next)))
            throw new Error(`selectAllRows(${table}): the server counted ${count} rows left but the read did not advance`);
        last = next;
    }
}

/** The one row a per-user table keeps (settings, tracked habits and the like), or null. */
export async function selectUserRow(client, table, { userId, columns }) {
    const { data, error } = await client.from(table).select(columns).eq('user_id', userId).maybeSingle();
    if (error)
        throw error;
    return data;
}

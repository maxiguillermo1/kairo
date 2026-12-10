/**
 * @fileoverview In-memory Supabase (PostgREST) for sync tests. It keeps what sync depends on:
 * - A select returns at most `limits.maxRows` rows, like a project on default settings (audit row 37).
 * - eq, neq, in, gt, gte, lt, lte and or filters, order, limit, range and exact counts behave as
 *   PostgREST documents them. Without an order, rows come back in insertion order, like a heap scan.
 * - A select returns only the columns it names. An upsert merges into the row it conflicts with.
 * - An upsert older than the row it conflicts with in `KEEP_NEWER_TABLES` leaves that row alone, as
 *   the database's keep-newer trigger does (audit rows 43 to 46, `supabase/migrations/`). A mood row
 *   keeps the newer of each part instead: whether the day exists by `updated_at_ms`, the grade by
 *   `mood_at_ms` (row 71), the note by `note_at_ms` (decision 20). A goal row keeps whether it exists
 *   by `updated_at_ms` and its fields by `fields_at_ms` (row 72). A column an upsert leaves out keeps
 *   its value, or gets its default on insert.
 *   `rpc('remove_journal_notes')` clears every note in the table, as the database function does for
 *   its caller's rows (a fake holds one account's rows; row-level security is checked against Postgres).
 * - Each write is one transaction. It takes the next transaction id when its request starts, and
 *   its rows land, stamped with that id in `changed_xid`, when it ends; until then it is in progress.
 *   `rpc('sync_watermark')` returns the oldest id still in progress, or the next id when none is,
 *   like `pg_snapshot_xmin(pg_current_snapshot())` (gate 8).
 * Tests can hold a read open, run code right after each read, fail the next read or write of a
 * table, and order every request through a gate.
 * @module cloud/sync/testing/fakePostgrest
 */
export const SUPABASE_DEFAULT_MAX_ROWS = 1000;
/** Column defaults a new row gets when a write leaves the column out, as the schema declares them. */
const COLUMN_DEFAULTS = { mood_entries: { note: '', note_at_ms: 0, mood_at_ms: 0 }, goals: { fields_at_ms: 0 }, tracked_habits: { habit_times: {} } };
const MOOD_DAY = ['updated_at_ms', 'deleted_at'];
const MOOD_GRADE = ['mood', 'created_at_ms', 'mood_at_ms'];
const MOOD_NOTE = ['note', 'note_at_ms'];
/**
 * `keep_newer_mood_parts()` (`supabase/migrations/20261210010000_mood_grade_time.sql`): each part keeps
 * its newer value, equal times keep the incoming one, and a write that changes nothing is skipped.
 */
function mergeMoodRow(stored, incoming) {
    const next = { ...stored, ...incoming };
    const keepStored = (columns) => {
        for (const column of columns)
            next[column] = stored[column];
    };
    if (next.updated_at_ms < stored.updated_at_ms)
        keepStored(MOOD_DAY);
    if (next.mood_at_ms < stored.mood_at_ms)
        keepStored(MOOD_GRADE);
    if (next.note_at_ms < stored.note_at_ms)
        keepStored(MOOD_NOTE);
    return [...MOOD_DAY, ...MOOD_GRADE, ...MOOD_NOTE].every((column) => next[column] === stored[column]) ? null : next;
}
const GOAL_DAY = ['updated_at_ms', 'deleted_at'];
const GOAL_FIELDS = ['payload_json', 'fields_at_ms'];
const sameValue = (a, b) => a === b || JSON.stringify(a) === JSON.stringify(b);
/**
 * `keep_newer_goal_parts()` (`supabase/migrations/20261210020000_goal_fields_time.sql`, row 72): whether
 * the goal exists keeps its newer value by `updated_at_ms`, its fields by `fields_at_ms`. Equal times
 * keep the incoming part, and a write that changes nothing is skipped.
 */
const GOAL_PARTS = [
    [['status', 'completedAt', 'archivedAt'], 'statusAt'],
    [['durationDays'], 'lengthAt'],
    [['type', 'title', 'category', 'customCategory', 'accentColor', 'progress', 'reminder', 'milestones', 'notes'], 'detailsAt'],
];
/** A part's time inside a goal payload; without one, when the goal's fields last changed (row 77). */
function goalPartTime(payload, at, fieldsAt) {
    const t = Number(payload?.[at]);
    return Number.isFinite(t) && t > 0 ? t : Number(fieldsAt) || 0;
}
function mergeGoalRow(stored, incoming) {
    const next = { ...stored, ...incoming };
    const keepStored = (columns) => {
        for (const column of columns)
            next[column] = stored[column];
    };
    if (next.updated_at_ms < stored.updated_at_ms)
        keepStored(GOAL_DAY);
    const oldPayload = stored.payload_json ?? {};
    const newPayload = next.payload_json ?? {};
    const oldFields = stored.fields_at_ms;
    const newFields = next.fields_at_ms;
    if (newFields < oldFields)
        keepStored(GOAL_FIELDS);
    // Row 77: each part takes the newer side's values and time, whichever side the other fields came from.
    const payload = { ...next.payload_json };
    for (const [keys, at] of GOAL_PARTS) {
        const oldHas = keys.some((key) => key in oldPayload);
        const newHas = keys.some((key) => key in newPayload);
        if (!oldHas && !newHas)
            continue;
        const oldAt = oldHas ? goalPartTime(oldPayload, at, oldFields) : 0;
        const newAt = newHas ? goalPartTime(newPayload, at, newFields) : 0;
        const source = newHas && (!oldHas || newAt >= oldAt) ? newPayload : oldPayload;
        for (const key of keys) {
            if (key in source)
                payload[key] = source[key];
        }
        payload[at] = Math.max(oldAt, newAt);
    }
    next.payload_json = payload;
    return [...GOAL_DAY, ...GOAL_FIELDS].every((column) => sameValue(next[column], stored[column])) ? null : next;
}
const REMINDER_PARTS = [['done', 'doneAt'], ['reminderMinutes', 'remindAt'], ['sortIndex', 'orderAt']];
/** A part's time inside a reminder item; without one, the reminder's creation (row 74). */
function reminderPartTime(item, at) {
    const t = Number(item?.[at]);
    return Number.isFinite(t) && t > 0 ? t : Number(item?.createdAt) || 0;
}
/**
 * `keep_newer_reminder_parts()` (`supabase/migrations/20261210030000_reminder_parts_time.sql`, row 74):
 * whether the reminder exists keeps its newer value by `updated_at_ms`, the item's other fields come
 * from that newer side, and each part of the item keeps its newer value by its own time. Equal times
 * keep the incoming part, and a write that changes nothing is skipped.
 */
function mergeReminderRow(stored, incoming) {
    const next = { ...stored, ...incoming };
    const oldItem = stored.item_json ?? {};
    const newItem = incoming.item_json ?? {};
    const incomingOlder = next.updated_at_ms < stored.updated_at_ms;
    if (incomingOlder) {
        next.updated_at_ms = stored.updated_at_ms;
        next.deleted_at = stored.deleted_at;
    }
    const item = incomingOlder ? { ...newItem, ...oldItem } : { ...oldItem, ...newItem };
    // Each part takes the newer side's value and time, whichever side the other fields came from.
    for (const [key, at] of REMINDER_PARTS) {
        const source = key in oldItem && (!(key in newItem) || reminderPartTime(newItem, at) < reminderPartTime(oldItem, at)) ? oldItem : key in newItem ? newItem : null;
        if (source) {
            item[key] = source[key];
            item[at] = source[at] ?? null;
        }
    }
    next.item_json = item;
    return ['updated_at_ms', 'deleted_at', 'date', 'item_json'].every((column) => sameValue(next[column], stored[column])) ? null : next;
}
/**
 * `keep_newer_tracked_habits()` (`supabase/migrations/20261210040000_tracked_habit_times.sql`): each
 * habit takes the side with the newer switch time, equal times keep the incoming one, and an upload that
 * changes no habit is skipped. An upload without `habit_times` keeps the stored times, as PostgREST does
 * with a column the request leaves out, so it replaces the list as before.
 */
function mergeTrackedHabitsRow(stored, incoming) {
    const next = { ...stored, ...incoming };
    const oldIds = stored.habit_ids ?? [];
    const newIds = next.habit_ids ?? [];
    const oldTimes = stored.habit_times ?? {};
    const newTimes = next.habit_times ?? {};
    const habits = [...new Set([...Object.keys(oldTimes), ...Object.keys(newTimes), ...oldIds, ...newIds])].sort();
    const ids = [];
    const times = {};
    for (const id of habits) {
        const oldAt = Number(oldTimes[id] ?? 0);
        const newAt = Number(newTimes[id] ?? 0);
        if (newAt >= oldAt ? newIds.includes(id) : oldIds.includes(id))
            ids.push(id);
        if (Math.max(oldAt, newAt) > 0)
            times[id] = Math.max(oldAt, newAt);
    }
    const sortedEntries = (times) => Object.entries(times).sort(([a], [b]) => (a < b ? -1 : 1));
    if (sameValue(ids, [...oldIds].sort()) && sameValue(sortedEntries(times), sortedEntries(oldTimes)))
        return null;
    next.habit_ids = ids;
    next.habit_times = times;
    next.updated_at_ms = Math.max(stored.updated_at_ms ?? 0, next.updated_at_ms ?? 0);
    return next;
}
/** Tables whose database trigger keeps the stored row when an upsert carries an older `updated_at_ms`. Mood, goal and reminder rows keep each part instead (`mergeMoodRow`, `mergeGoalRow`, `mergeReminderRow`). */
export const KEEP_NEWER_TABLES = new Set(['habit_selections', 'goal_progress', 'setting_items']);

/** PostgREST sends filter values as text, and Postgres compares them as the column's type. */
function compare(rowValue, value) {
    if (typeof rowValue === 'number')
        return rowValue - Number(value);
    const a = String(rowValue);
    const b = String(value);
    return a < b ? -1 : a > b ? 1 : 0;
}

const OPERATORS = {
    eq: (c) => c === 0,
    neq: (c) => c !== 0,
    gt: (c) => c > 0,
    gte: (c) => c >= 0,
    lt: (c) => c < 0,
    lte: (c) => c <= 0,
};

function condition(column, operator, value) {
    const test = OPERATORS[operator];
    if (!test)
        throw new Error(`fakePostgrest: unsupported operator "${operator}"`);
    // As in SQL, a comparison with NULL is never true.
    return (row) => row[column] != null && test(compare(row[column], value));
}

function membership(column, values) {
    const allowed = [...values];
    return (row) => allowed.includes(row[column]);
}

/**
 * Parses the argument of `.or()`, such as `a.gt."x",and(a.eq."x",b.gt."y")`, into a row test.
 * Values may be bare or in double quotes, where a backslash escapes the next character.
 */
function parseLogicTree(text) {
    let i = 0;
    const fail = () => {
        throw new Error(`fakePostgrest: cannot parse or filter "${text}" at ${i}`);
    };
    const readName = () => {
        const start = i;
        while (i < text.length && text[i] !== '.')
            i += 1;
        if (i === start || i === text.length)
            fail();
        i += 1;
        return text.slice(start, i - 1);
    };
    const readValue = () => {
        if (text[i] !== '"') {
            const start = i;
            while (i < text.length && text[i] !== ',' && text[i] !== ')')
                i += 1;
            return text.slice(start, i);
        }
        let out = '';
        i += 1;
        while (i < text.length && text[i] !== '"') {
            if (text[i] === '\\')
                i += 1;
            out += text[i];
            i += 1;
        }
        if (text[i] !== '"')
            fail();
        i += 1;
        return out;
    };
    const list = (close) => {
        const parts = [];
        for (;;) {
            parts.push(node());
            if (text[i] === ',') {
                i += 1;
                continue;
            }
            if (close === null ? i === text.length : text[i] === close) {
                i += close === null ? 0 : 1;
                return parts;
            }
            fail();
        }
    };
    const node = () => {
        if (text.startsWith('and(', i)) {
            i += 4;
            const parts = list(')');
            return (row) => parts.every((p) => p(row));
        }
        if (text.startsWith('or(', i)) {
            i += 3;
            const parts = list(')');
            return (row) => parts.some((p) => p(row));
        }
        const column = readName();
        const operator = readName();
        return condition(column, operator, readValue());
    };
    const parts = list(null);
    return (row) => parts.some((p) => p(row));
}

function project(row, columns) {
    if (columns === undefined || columns.trim() === '*')
        return { ...row };
    const out = {};
    for (const raw of columns.split(',')) {
        const column = raw.trim();
        if (column in row)
            out[column] = row[column];
    }
    return out;
}

/**
 * What Postgres refuses in a bulk upsert before writing any of it. postgrest-js sends a batch with the
 * union of its rows' columns, and PostgREST gives a column a row lacks null (postgrest-js `upsert`,
 * `defaultToNull`), which breaks a not-null column and erases a nullable one; Kairo's uploads never
 * mean that, so the fake refuses any batch whose rows name different columns. And one statement may
 * not update the same row twice (`ON CONFLICT DO UPDATE`, SQLSTATE 21000).
 */
function refusedBatch(rows, keys) {
    const columns = (row) => Object.keys(row).sort().join(',');
    if (rows.some((row) => columns(row) !== columns(rows[0])))
        return { code: '23502', message: 'fakePostgrest: rows in one upsert name different columns, so PostgREST would give the missing ones null' };
    const seen = new Set();
    for (const row of rows) {
        const key = keys.map((k) => row[k]).join('|');
        if (seen.has(key))
            return { code: '21000', message: 'ON CONFLICT DO UPDATE command cannot affect row a second time' };
        seen.add(key);
    }
    return null;
}

export function createFakePostgrest() {
    const tables = {};
    const limits = { maxRows: SUPABASE_DEFAULT_MAX_ROWS };
    const failWriteOnce = new Set();
    const failReadOnce = new Set();
    /** Phones whose access token the server has expired: their requests are turned away until they refresh (row 87). */
    const loginExpired = new Set();
    /** PostgREST's answer to an expired token. */
    const turnedAway = (from) => loginExpired.has(from) && { code: 'PGRST303', details: null, hint: null, message: 'JWT expired' };
    const reads = {};
    /** Rows served so far, by table: what sync downloaded (gate 8). */
    const rowsServed = {};
    const heldReads = {};
    const readHooks = {};
    const rows = (table) => (tables[table] ??= []);
    /** When set, every request waits on `gate({ op, table, from })` first, so a test can order them. */
    let gate = null;
    let writeObserver = null;
    let nextXid = 1;
    const inProgress = new Set();

    async function read(table, compute, from) {
        if (gate)
            await gate({ op: 'select', table, from });
        const hold = heldReads[table]?.shift();
        if (hold)
            await hold;
        reads[table] = (reads[table] ?? 0) + 1;
        if (turnedAway(from))
            return { data: null, count: null, error: turnedAway(from) };
        if (failReadOnce.delete(table))
            return { data: null, count: null, error: new Error(`read of ${table} failed`) };
        const result = compute();
        readHooks[table]?.(reads[table]);
        return result;
    }

    function select(table, columns, { count } = {}, from = null) {
        const filters = [];
        const orders = [];
        let offset = 0;
        let limit = Infinity;
        const run = () => read(table, () => {
            const matched = rows(table).filter((row) => filters.every((f) => f(row)));
            if (orders.length > 0) {
                matched.sort((a, b) => {
                    for (const [column, direction] of orders) {
                        const c = compare(a[column], b[column]);
                        if (c !== 0)
                            return c * direction;
                    }
                    return 0;
                });
            }
            const page = matched.slice(offset, offset + Math.min(limit, limits.maxRows));
            rowsServed[table] = (rowsServed[table] ?? 0) + page.length;
            return {
                data: page.map((row) => project(row, columns)),
                count: count === 'exact' ? matched.length : null,
                error: null,
            };
        }, from);
        const query = {
            in: (column, values) => (filters.push(membership(column, values)), query),
            or: (text) => (filters.push(parseLogicTree(text)), query),
            order: (column, { ascending = true } = {}) => (orders.push([column, ascending ? 1 : -1]), query),
            limit: (n) => ((limit = n), query),
            range: (from, to) => ((offset = from), (limit = to - from + 1), query),
            maybeSingle: async () => {
                const { data, error } = await run();
                return { data: data?.[0] ?? null, error };
            },
            then: (onFulfilled, onRejected) => run().then(onFulfilled, onRejected),
        };
        for (const operator of Object.keys(OPERATORS))
            query[operator] = (column, value) => (filters.push(condition(column, operator, value)), query);
        return query;
    }

    function remove(table, from = null) {
        const filters = [];
        let returning = null;
        const run = () => {
            if (turnedAway(from))
                return { data: null, error: turnedAway(from) };
            const hit = (row) => filters.every((f) => f(row));
            const removed = rows(table).filter(hit);
            tables[table] = rows(table).filter((row) => !hit(row));
            return { data: returning === null ? null : removed.map((row) => project(row, returning)), error: null };
        };
        const query = {
            in: (column, values) => (filters.push(membership(column, values)), query),
            // Like `Prefer: return=representation`: the response lists the deleted rows.
            select: (columns = '*') => ((returning = columns), query),
            then: (onFulfilled, onRejected) => (gate ? Promise.resolve(gate({ op: 'delete', table, from })).then(run) : Promise.resolve(run()))
                .then(onFulfilled, onRejected),
        };
        for (const operator of Object.keys(OPERATORS))
            query[operator] = (column, value) => (filters.push(condition(column, operator, value)), query);
        return query;
    }

    const failed = (table, from = null) => (turnedAway(from) && { error: turnedAway(from) }) || (failWriteOnce.delete(table) && { error: new Error(`write to ${table} failed`) });

    /** A client whose requests name `from` (a device) to the gate. Every client shares the tables. */
    const clientFor = (from = null) => ({
        auth: {
            /** A new token from the refresh token, which the server takes again. */
            refreshSession: async () => {
                loginExpired.delete(from);
                const session = { access_token: `renewed-${from}`, refresh_token: `refresh-${from}`, user: { id: 'user-1' } };
                return { data: { session, user: session.user }, error: null };
            },
        },
        rpc: async (name) => {
            if (name === 'remove_journal_notes') {
                const xid = nextXid++;
                inProgress.add(xid);
                try {
                    if (gate)
                        await gate({ op: 'rpc', table: name, from });
                    const failure = failed('mood_entries', from);
                    if (failure)
                        return failure;
                    const list = rows('mood_entries');
                    for (let i = 0; i < list.length; i += 1) {
                        if (list[i].note)
                            list[i] = { ...list[i], note: '', note_at_ms: 0, changed_xid: xid };
                    }
                    return { data: null, error: null };
                }
                finally {
                    inProgress.delete(xid);
                }
            }
            if (gate)
                await gate({ op: 'rpc', table: name, from });
            if (turnedAway(from))
                return { data: null, error: turnedAway(from) };
            if (name !== 'sync_watermark')
                return { data: null, error: new Error(`fakePostgrest: no function ${name}`) };
            return { data: String(inProgress.size > 0 ? Math.min(...inProgress) : nextXid), error: null };
        },
        from: (table) => ({
            select: (columns, options) => select(table, columns, options, from),
            upsert: async (input, { onConflict }) => {
                const xid = nextXid++;
                inProgress.add(xid);
                try {
                    if (gate)
                        await gate({ op: 'upsert', table, from });
                    const failure = failed(table, from);
                    if (failure)
                        return failure;
                    const keys = onConflict.split(',');
                    const refused = refusedBatch(Array.isArray(input) ? input : [input], keys);
                    if (refused)
                        return { error: refused };
                    for (const row of Array.isArray(input) ? input : [input]) {
                        const list = rows(table);
                        const i = list.findIndex((r) => keys.every((k) => r[k] === row[k]));
                        const partsRule = { mood_entries: mergeMoodRow, goals: mergeGoalRow, reminder_items: mergeReminderRow, tracked_habits: mergeTrackedHabitsRow }[table];
                        if (i >= 0 && partsRule) {
                            const merged = partsRule(list[i], row);
                            if (merged)
                                list[i] = { ...merged, changed_xid: xid };
                            continue;
                        }
                        if (i >= 0 && KEEP_NEWER_TABLES.has(table) && row.updated_at_ms < list[i].updated_at_ms)
                            continue;
                        if (i >= 0)
                            list[i] = { ...list[i], ...row, changed_xid: xid };
                        else
                            list.push({ ...COLUMN_DEFAULTS[table], ...row, changed_xid: xid });
                    }
                    writeObserver?.({ table, rows: Array.isArray(input) ? input : [input], from });
                    return { error: null };
                }
                finally {
                    inProgress.delete(xid);
                }
            },
            insert: async (newRows) => {
                const xid = nextXid++;
                inProgress.add(xid);
                try {
                    if (gate)
                        await gate({ op: 'insert', table, from });
                    const failure = failed(table, from);
                    if (failure)
                        return failure;
                    rows(table).push(...newRows.map((r) => ({ ...r, changed_xid: xid })));
                    return { error: null };
                }
                finally {
                    inProgress.delete(xid);
                }
            },
            delete: () => remove(table, from),
        }),
    });

    return {
        client: clientFor(),
        clientFor,
        /** Every request then awaits `fn({ op, table, from })` before it runs; `null` turns it off. */
        setRequestGate(fn) {
            gate = fn;
        },
        /** Calls `fn({ table, rows, from })` after each upsert lands; `null` turns it off. */
        setWriteObserver(fn) {
            writeObserver = fn;
        },
        tables,
        limits,
        failWriteOnce,
        failReadOnce,
        loginExpired,
        /** Reads served so far, by table. */
        reads,
        rowsServed,
        /** Holds the next read of `table` open until the returned function is called. */
        holdNextRead(table) {
            let release;
            (heldReads[table] ??= []).push(new Promise((resolve) => (release = resolve)));
            return release;
        },
        /** Calls `fn(readNumber)` right after each read of `table` has taken its rows. */
        afterEachRead(table, fn) {
            readHooks[table] = fn;
        },
        reset() {
            for (const store of [tables, reads, rowsServed, heldReads, readHooks]) {
                for (const key of Object.keys(store))
                    delete store[key];
            }
            failWriteOnce.clear();
            failReadOnce.clear();
            loginExpired.clear();
            gate = null;
            writeObserver = null;
            nextXid = 1;
            inProgress.clear();
            limits.maxRows = SUPABASE_DEFAULT_MAX_ROWS;
        },
    };
}

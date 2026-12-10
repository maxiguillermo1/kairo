/**
 * @fileoverview In-memory SQLite stand-in for Jest (no native expo-sqlite).
 * @module data/persistence/sqlite/testInMemoryDatabase
 */
function splitParams(source, params) {
    const named = params.length === 1 && params[0] != null && typeof params[0] === 'object' && !Array.isArray(params[0]);
    if (named) {
        const obj = params[0];
        return source.match(/\$\w+/g)?.map((token) => obj[token] ?? obj[token.slice(1)]) ?? [];
    }
    if (params.length === 1 && Array.isArray(params[0]))
        return params[0];
    return params;
}
function placeholderCount(source) {
    return (source.match(/\?/g) ?? []).length;
}
/**
 * The primary key a `CREATE TABLE` statement declares: `PRIMARY KEY (a, b)`, or a column declared
 * `PRIMARY KEY`. INSERT OR REPLACE replaces the row with the same key, as SQLite does, so the fake
 * keys each table as the migrations do and can't drift from them.
 */
function declaredPrimaryKey(statement) {
    const composite = statement.match(/PRIMARY KEY\s*\(([^)]+)\)/i);
    if (composite)
        return composite[1].split(',').map((column) => column.trim());
    const column = statement.match(/[(,]\s*(\w+)\s+\w+[^,()]*?\bPRIMARY KEY\b/i);
    return column ? [column[1]] : null;
}
export function createInMemoryKairoDatabase() {
    const tables = new Map();
    const keys = new Map();
    const meta = new Map();
    const ensureTable = (name) => {
        if (!tables.has(name))
            tables.set(name, []);
        return tables.get(name);
    };
    const upsertRow = (tableName, row) => {
        const key = keys.get(tableName);
        if (!key)
            throw new Error(`[testInMemoryDatabase] INSERT OR REPLACE into ${tableName}, which no CREATE TABLE gave a primary key`);
        const table = ensureTable(tableName);
        const same = (r) => key.every((column) => String(r[column]) === String(row[column]));
        const i = table.findIndex(same);
        if (i >= 0)
            table[i] = row;
        else
            table.push(row);
    };
    let txDepth = 0;
    const db = {
        async execAsync(source) {
            const statements = source
                .split(';')
                .map((s) => s.trim())
                .filter(Boolean);
            for (const stmt of statements) {
                if (/^PRAGMA\s+journal_mode/i.test(stmt))
                    continue;
                const userVersion = stmt.match(/PRAGMA\s+user_version\s*=\s*(\d+)/i);
                if (userVersion) {
                    meta.set('user_version', Number(userVersion[1]));
                    continue;
                }
                const create = stmt.match(/CREATE TABLE IF NOT EXISTS\s+(\w+)/i);
                if (create) {
                    ensureTable(create[1]);
                    const key = declaredPrimaryKey(stmt);
                    if (key)
                        keys.set(create[1], key);
                    continue;
                }
                if (/^CREATE INDEX/i.test(stmt))
                    continue;
            }
        },
        async runAsync(source, ...params) {
            const bound = splitParams(source, params);
            const normalized = source.trim();
            const insertMatch = normalized.match(/^INSERT(?: OR REPLACE)? INTO\s+(\w+)\s*\(([^)]+)\)\s*VALUES\s*\(([^)]+)\)\s*$/is);
            if (insertMatch) {
                const tableName = insertMatch[1];
                const cols = insertMatch[2].split(',').map((c) => c.trim());
                const qCount = placeholderCount(insertMatch[3]);
                const vals = qCount > 0 ? bound.slice(0, qCount) : insertMatch[3].split(',').map((v) => v.trim().replace(/^'|'$/g, ''));
                const row = {};
                cols.forEach((c, idx) => {
                    row[c] = vals[idx];
                });
                if (/INSERT OR REPLACE/i.test(normalized)) {
                    upsertRow(tableName, row);
                }
                else {
                    ensureTable(tableName).push(row);
                }
                return { changes: 1, lastInsertRowId: ensureTable(tableName).length };
            }
            if (/^DELETE FROM\s+(\w+)\s*$/i.test(normalized)) {
                const tableName = normalized.match(/^DELETE FROM\s+(\w+)\s*$/i)[1];
                const n = ensureTable(tableName).length;
                tables.set(tableName, []);
                return { changes: n, lastInsertRowId: 0 };
            }
            const delWhere = normalized.match(/^DELETE FROM\s+(\w+)\s+WHERE\s+(\w+)\s*=\s*\?\s*$/i);
            if (delWhere) {
                const tableName = delWhere[1];
                const col = delWhere[2];
                const val = bound[0];
                const table = ensureTable(tableName);
                const before = table.length;
                const next = table.filter((r) => r[col] !== val);
                tables.set(tableName, next);
                return { changes: before - next.length, lastInsertRowId: 0 };
            }
            return { changes: 0, lastInsertRowId: 0 };
        },
        async getFirstAsync(source, ...params) {
            const rows = await db.getAllAsync(source, ...params);
            return rows[0] ?? null;
        },
        async getAllAsync(source, ...params) {
            const bound = splitParams(source, params);
            const normalized = source.trim();
            if (/^PRAGMA\s+user_version\s*$/i.test(normalized)) {
                return [{ user_version: meta.get('user_version') ?? 0 }];
            }
            const countMatch = normalized.match(/^SELECT COUNT\(\*\)\s+as\s+cnt\s+FROM\s+(\w+)\s*$/i);
            if (countMatch) {
                return [{ cnt: ensureTable(countMatch[1]).length }];
            }
            const metaMatch = normalized.match(/^SELECT value FROM kairo_meta WHERE key = \?\s*$/i);
            if (metaMatch) {
                const key = bound[0];
                const row = ensureTable('kairo_meta').find((r) => r.key === key);
                return row ? [{ value: row.value }] : [];
            }
            const selectPartial = normalized.match(/^SELECT (.+) FROM\s+(\w+)(?:\s+ORDER BY\s+(.+))?$/i);
            if (selectPartial && !/^SELECT \*/i.test(normalized)) {
                const tableName = selectPartial[2];
                const rows = [...ensureTable(tableName)];
                if (selectPartial[3]) {
                    const desc = /DESC/i.test(selectPartial[3]);
                    const col = selectPartial[3].split(/\s+/)[0];
                    rows.sort((a, b) => {
                        const av = a[col];
                        const bv = b[col];
                        if (av === bv)
                            return 0;
                        if (av == null)
                            return 1;
                        if (bv == null)
                            return -1;
                        const cmp = av < bv ? -1 : 1;
                        return desc ? -cmp : cmp;
                    });
                }
                return rows;
            }
            const selectAll = normalized.match(/^SELECT \* FROM\s+(\w+)\s*$/i);
            if (selectAll) {
                return [...ensureTable(selectAll[1])];
            }
            return [];
        },
        async withTransactionAsync(task) {
            if (txDepth > 0) {
                throw new Error('cannot start a transaction within a transaction');
            }
            txDepth += 1;
            try {
                await task();
            }
            finally {
                txDepth -= 1;
            }
        },
    };
    return db;
}
/** @internal Resets module singleton between tests. */
let sharedTestDb = null;
export function getSharedInMemoryKairoDatabase() {
    if (!sharedTestDb)
        sharedTestDb = createInMemoryKairoDatabase();
    return sharedTestDb;
}
export function resetSharedInMemoryKairoDatabase() {
    sharedTestDb = createInMemoryKairoDatabase();
}

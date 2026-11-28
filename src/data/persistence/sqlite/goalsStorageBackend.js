/**
 * @fileoverview SQLite meta + import for goals.
 * @module data/persistence/sqlite/goalsStorageBackend
 */
import { quarantineUnreadableLegacyBlob } from './importFromAsyncStorage';
import { ensureKairoSqliteReady } from './database';
import { countGoalsSqlite, importGoalsRecordToSqlite } from './goalsStore';
import { readSqliteMeta, writeSqliteMeta } from './sqliteMeta';
import { SQL_META_GOALS_BACKEND, SQL_META_GOALS_IMPORTED } from './schemaConstants';
import { normalizeGoal } from '../../model/goal';
const GOALS_STORAGE_KEY = 'kairo.goals';
const BACKEND_FLAG_KEY = 'kairo.goals.backend';
let resolvedBackend = null;
export function resetGoalsBackendCacheForTests() {
    resolvedBackend = null;
}
export async function resolveGoalsBackend(store) {
    if (resolvedBackend)
        return resolvedBackend;
    const flag = await store.getItem(BACKEND_FLAG_KEY);
    if (flag === 'sqlite') {
        resolvedBackend = 'sqlite';
        return 'sqlite';
    }
    try {
        const db = await ensureKairoSqliteReady();
        if ((await readSqliteMeta(db, SQL_META_GOALS_BACKEND)) === 'sqlite') {
            await store.setItem(BACKEND_FLAG_KEY, 'sqlite');
            resolvedBackend = 'sqlite';
            return 'sqlite';
        }
    }
    catch {
        resolvedBackend = 'async';
        return 'async';
    }
    resolvedBackend = 'async';
    return 'async';
}
/** Same normalization as runtime reads: fills timestamps that v1 goals lack (SQLite columns are NOT NULL). */
function parseGoalsForImport(raw) {
    if (!raw)
        return null;
    let parsed;
    try {
        parsed = JSON.parse(raw);
    }
    catch {
        return null;
    }
    const goalsById = {};
    for (const [id, goalRaw] of Object.entries(parsed?.goalsById ?? {})) {
        const goal = normalizeGoal({ ...goalRaw, id });
        if (goal)
            goalsById[goal.id] = goal;
    }
    return { version: 2, goalsById };
}
export async function ensureGoalsImportedFromAsyncStorage(store) {
    let db;
    try {
        db = await ensureKairoSqliteReady();
    }
    catch {
        return;
    }
    if ((await readSqliteMeta(db, SQL_META_GOALS_IMPORTED)) === '1') {
        await writeSqliteMeta(db, SQL_META_GOALS_BACKEND, 'sqlite');
        await store.setItem(BACKEND_FLAG_KEY, 'sqlite');
        resolvedBackend = 'sqlite';
        return;
    }
    if ((await countGoalsSqlite(db)) > 0) {
        await writeSqliteMeta(db, SQL_META_GOALS_IMPORTED, '1');
        await writeSqliteMeta(db, SQL_META_GOALS_BACKEND, 'sqlite');
        await store.setItem(BACKEND_FLAG_KEY, 'sqlite');
        resolvedBackend = 'sqlite';
        return;
    }
    const raw = await store.getItem(GOALS_STORAGE_KEY);
    await quarantineUnreadableLegacyBlob(store, GOALS_STORAGE_KEY, raw);
    const record = parseGoalsForImport(raw);
    if (record && Object.keys(record.goalsById ?? {}).length > 0) {
        await importGoalsRecordToSqlite(db, record);
    }
    await writeSqliteMeta(db, SQL_META_GOALS_IMPORTED, '1');
    await writeSqliteMeta(db, SQL_META_GOALS_BACKEND, 'sqlite');
    await store.setItem(BACKEND_FLAG_KEY, 'sqlite');
    resolvedBackend = 'sqlite';
}
export async function resetGoalsSqliteImportState(db) {
    await db.runAsync('DELETE FROM goal_progress');
    await db.runAsync('DELETE FROM goals');
    await writeSqliteMeta(db, SQL_META_GOALS_IMPORTED, '0');
    await writeSqliteMeta(db, SQL_META_GOALS_BACKEND, '');
}

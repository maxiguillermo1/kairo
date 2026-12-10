/**
 * @fileoverview Normalized mood_entries CRUD (SQLite backend).
 * @module data/persistence/sqlite/moodEntriesStore
 */
import { isValidISODateKey, moodTimeOf, noteTimeOf, VALID_MOOD_SET } from '../../model/entry';
import { runInKairoSqliteTransaction } from './sqliteWriteLock';
/**
 * `note_at_ms` is NULL on rows written before schema 5, and `mood_at_ms` on rows written before
 * schema 6; `noteTimeOf` and `moodTimeOf` read those as before.
 */
function rowToEntry(row) {
    if (!isValidISODateKey(row.date))
        return null;
    if (!VALID_MOOD_SET.has(row.mood))
        return null;
    if (!Number.isFinite(row.created_at_ms) || !Number.isFinite(row.updated_at_ms))
        return null;
    const entry = {
        date: row.date,
        mood: row.mood,
        note: typeof row.note === 'string' ? row.note : '',
        createdAt: row.created_at_ms,
        updatedAt: row.updated_at_ms,
    };
    return {
        ...entry,
        noteAt: noteTimeOf({ ...entry, noteAt: row.note_at_ms }),
        moodAt: moodTimeOf({ ...entry, moodAt: row.mood_at_ms }),
    };
}
/** An entry as a row, for `rowToEntry` to check. */
function entryToRow(entry) {
    return {
        date: entry.date,
        mood: entry.mood,
        note: entry.note,
        created_at_ms: entry.createdAt,
        updated_at_ms: entry.updatedAt,
        note_at_ms: entry.noteAt,
        mood_at_ms: entry.moodAt,
    };
}
export async function countMoodEntries(db) {
    const row = await db.getFirstAsync('SELECT COUNT(*) as cnt FROM mood_entries');
    return row?.cnt ?? 0;
}
export async function loadAllMoodEntriesFromSqlite(db) {
    const rows = await db.getAllAsync('SELECT * FROM mood_entries');
    const out = {};
    for (const row of rows) {
        const entry = rowToEntry(row);
        if (entry)
            out[entry.date] = entry;
    }
    return out;
}
export async function upsertMoodEntrySqlite(db, entry) {
    await db.runAsync(`INSERT OR REPLACE INTO mood_entries (date, mood, note, created_at_ms, updated_at_ms, note_at_ms, mood_at_ms)
     VALUES (?, ?, ?, ?, ?, ?, ?)`, entry.date, entry.mood, entry.note, entry.createdAt, entry.updatedAt, noteTimeOf(entry), moodTimeOf(entry));
}
export async function deleteMoodEntrySqlite(db, date) {
    await db.runAsync('DELETE FROM mood_entries WHERE date = ?', date);
}
export async function clearMoodEntriesSqlite(db) {
    await db.runAsync('DELETE FROM mood_entries');
}
export async function importMoodEntriesToSqlite(db, record) {
    let imported = 0;
    await runInKairoSqliteTransaction(db, async () => {
        for (const entry of Object.values(record)) {
            if (!entry)
                continue;
            const normalized = rowToEntry(entryToRow(entry));
            if (!normalized)
                continue;
            await upsertMoodEntrySqlite(db, normalized);
            imported += 1;
        }
    });
    return imported;
}
/** Atomically replace all mood rows (cloud pull / setAllEntries). */
export async function replaceAllMoodEntriesInSqlite(db, record) {
    let imported = 0;
    await runInKairoSqliteTransaction(db, async () => {
        await clearMoodEntriesSqlite(db);
        for (const entry of Object.values(record)) {
            if (!entry)
                continue;
            const normalized = rowToEntry(entryToRow(entry));
            if (!normalized)
                continue;
            await upsertMoodEntrySqlite(db, normalized);
            imported += 1;
        }
    });
    return imported;
}

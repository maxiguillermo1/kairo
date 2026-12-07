/**
 * @fileoverview Where each table's download starts (gate 8, docs/engineering/SYNC_DESIGN.md §14).
 * A cursor is the server watermark read at the start of the last pull that finished; the next pull
 * reads only rows changed at or after it. Cursors belong to one account and to the local data they
 * describe: anything that removes or replaces local synced data clears them, so the next pull reads
 * everything again. Kept in AsyncStorage at `kairo.sync.cursors.v1`.
 * @module cloud/sync/syncCursors
 */
import { storage } from '../../data/storage/asyncStorage';
import { logger } from '../../lib/security/logger';

export const SYNC_CURSORS_KEY = 'kairo.sync.cursors.v1';

/** Bumps on every clear, so a pull that began before a clear doesn't save over it. */
let generation = 0;

async function readStored() {
    try {
        const raw = JSON.parse((await storage.getItem(SYNC_CURSORS_KEY)) ?? 'null');
        return raw && typeof raw === 'object' && raw.tables && typeof raw.tables === 'object' ? raw : null;
    }
    catch (error) {
        logger.warn('cloud.sync.cursors.unreadable', { error });
        return null;
    }
}

/**
 * Each table's cursor for `userId` (none for another account), and the generation to hand back to
 * `saveSyncCursors`.
 */
export async function loadSyncCursors(userId) {
    const at = generation;
    const stored = await readStored();
    const cursors = stored?.userId === userId
        ? Object.fromEntries(Object.entries(stored.tables).filter(([, cursor]) => typeof cursor === 'string' && /^\d+$/.test(cursor)))
        : {};
    return { cursors, generation: at };
}

/** Saves cursors after a pull, unless something cleared them since that pull loaded them. */
export async function saveSyncCursors(userId, cursors, sinceGeneration) {
    if (sinceGeneration !== generation)
        return false;
    await storage.setItem(SYNC_CURSORS_KEY, JSON.stringify({ userId, tables: cursors }));
    return true;
}

/** The next pull reads `tables` (every table when omitted) from the start. */
export async function clearSyncCursors(tables) {
    generation += 1;
    if (!tables) {
        await storage.removeItem(SYNC_CURSORS_KEY);
        return;
    }
    const stored = await readStored();
    if (!stored)
        return;
    const kept = Object.fromEntries(Object.entries(stored.tables).filter(([table]) => !tables.includes(table)));
    await storage.setItem(SYNC_CURSORS_KEY, JSON.stringify({ ...stored, tables: kept }));
}

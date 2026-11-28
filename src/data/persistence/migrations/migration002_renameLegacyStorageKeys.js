/**
 * @fileoverview v1 → v2: rename legacy `moodly.*` AsyncStorage keys to `kairo.*`.
 * @module data/persistence/migrations/migration002_renameLegacyStorageKeys
 */
const LEGACY_PREFIX = 'moodly.';
const NEW_PREFIX = 'kairo.';
/**
 * Where a legacy value goes when a different `kairo.*` value already exists. Under the migration
 * backup prefix, so it is kept for recovery and removed by the full local wipe like other backups.
 */
export const MOODLY_CONFLICT_BACKUP_PREFIX = 'kairo.migrationBackup.moodlyConflict.';
/**
 * v1 → v2: Moodly → Kairo storage key prefix (preserves existing user data).
 * An existing `kairo.*` value is newer than its `moodly.*` twin, so it wins; the legacy value is
 * kept in a backup key instead of overwriting it. Re-running after a crash is safe.
 */
export const migration002_renameLegacyStorageKeys = async ({ store }) => {
    const keyed = store;
    if (typeof keyed.getAllKeys !== 'function')
        return;
    const allKeys = await keyed.getAllKeys();
    const legacyKeys = allKeys.filter((k) => typeof k === 'string' && k.startsWith(LEGACY_PREFIX));
    if (legacyKeys.length === 0)
        return;
    const suffixes = legacyKeys.map((k) => k.slice(LEGACY_PREFIX.length));
    const legacyPairs = await store.multiGet(legacyKeys);
    const currentPairs = await store.multiGet(suffixes.map((s) => `${NEW_PREFIX}${s}`));
    const next = [];
    for (let i = 0; i < legacyKeys.length; i += 1) {
        const value = legacyPairs[i]?.[1];
        if (value == null)
            continue;
        const current = currentPairs[i]?.[1];
        if (current == null)
            next.push([`${NEW_PREFIX}${suffixes[i]}`, value]);
        else if (current !== value)
            next.push([`${MOODLY_CONFLICT_BACKUP_PREFIX}${suffixes[i]}`, value]);
    }
    if (next.length > 0)
        await store.multiSet(next);
    await store.multiRemove(legacyKeys);
};

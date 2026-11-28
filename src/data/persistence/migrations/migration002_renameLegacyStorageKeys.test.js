/**
 * @fileoverview v1 → v2 legacy key rename: moves `moodly.*` to `kairo.*` without losing either copy.
 */
import { migration002_renameLegacyStorageKeys, MOODLY_CONFLICT_BACKUP_PREFIX } from './migration002_renameLegacyStorageKeys';
function createMemoryStore(initial = {}) {
    const m = { ...initial };
    return {
        data: m,
        getItem: async (key) => (Object.prototype.hasOwnProperty.call(m, key) ? m[key] : null),
        setItem: async (key, value) => {
            m[key] = value;
        },
        multiGet: async (keys) => keys.map((key) => [key, Object.prototype.hasOwnProperty.call(m, key) ? m[key] : null]),
        multiSet: async (pairs) => {
            for (const [k, v] of pairs)
                m[k] = v;
        },
        multiRemove: async (keys) => {
            for (const k of keys)
                delete m[k];
        },
        getAllKeys: async () => Object.keys(m),
    };
}
const run = (store) => migration002_renameLegacyStorageKeys({ store, fromVersion: 1, toVersion: 2 });
describe('migration002_renameLegacyStorageKeys', () => {
    it('renames moodly.* keys to kairo.* when no kairo.* copy exists', async () => {
        const store = createMemoryStore({ 'moodly.entries': '{"2026-01-01":{}}', 'moodly.settings': '{"a":1}' });
        await run(store);
        expect(store.data).toEqual({ 'kairo.entries': '{"2026-01-01":{}}', 'kairo.settings': '{"a":1}' });
    });
    it('keeps an existing kairo.* value and preserves the legacy value in a backup key', async () => {
        const store = createMemoryStore({ 'moodly.entries': 'legacy', 'kairo.entries': 'current' });
        await run(store);
        expect(store.data['kairo.entries']).toBe('current');
        expect(store.data['moodly.entries']).toBeUndefined();
        const backups = Object.keys(store.data).filter((k) => k === `${MOODLY_CONFLICT_BACKUP_PREFIX}entries`);
        expect(backups).toHaveLength(1);
        expect(store.data[backups[0]]).toBe('legacy');
    });
    it('is idempotent when re-run after a crash between copy and remove', async () => {
        const store = createMemoryStore({ 'moodly.entries': 'same', 'kairo.entries': 'same' });
        await run(store);
        expect(store.data).toEqual({ 'kairo.entries': 'same' });
    });
});

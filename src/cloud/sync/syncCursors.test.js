/**
 * @fileoverview Where each table's download starts (gate 8, SYNC_DESIGN.md §14).
 */
import { clearSyncCursors, loadSyncCursors, saveSyncCursors, SYNC_CURSORS_KEY } from './syncCursors';

const storage = () => {
    const mod = require('@react-native-async-storage/async-storage');
    return mod.default ?? mod;
};

describe('syncCursors', () => {
    beforeEach(async () => {
        await storage().clear();
    });
    it('keeps each table\'s cursor for the account that saved it, and none for another', async () => {
        const { generation } = await loadSyncCursors('user-1');
        expect(await saveSyncCursors('user-1', { mood_entries: '42', setting_items: '42' }, generation)).toBe(true);
        expect((await loadSyncCursors('user-1')).cursors).toEqual({ mood_entries: '42', setting_items: '42' });
        expect((await loadSyncCursors('user-2')).cursors).toEqual({});
    });
    it('clears one table or all of them', async () => {
        await saveSyncCursors('user-1', { mood_entries: '42', setting_items: '42' }, (await loadSyncCursors('user-1')).generation);
        await clearSyncCursors(['mood_entries']);
        expect((await loadSyncCursors('user-1')).cursors).toEqual({ setting_items: '42' });
        await clearSyncCursors();
        expect((await loadSyncCursors('user-1')).cursors).toEqual({});
    });
    it('does not save over a clear that came after the pull loaded its cursors', async () => {
        const { generation } = await loadSyncCursors('user-1');
        await clearSyncCursors();
        expect(await saveSyncCursors('user-1', { mood_entries: '42' }, generation)).toBe(false);
        expect((await loadSyncCursors('user-1')).cursors).toEqual({});
    });
    it('ignores an unreadable value and a cursor that is not a whole number', async () => {
        await storage().setItem(SYNC_CURSORS_KEY, '{not json');
        expect((await loadSyncCursors('user-1')).cursors).toEqual({});
        await storage().setItem(SYNC_CURSORS_KEY, JSON.stringify({ userId: 'user-1', tables: { mood_entries: '12a', setting_items: 7, habit_selections: '9' } }));
        expect((await loadSyncCursors('user-1')).cursors).toEqual({ habit_selections: '9' });
    });
});

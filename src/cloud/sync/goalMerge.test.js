/**
 * @fileoverview Pull's patch for goals (gate 8, SYNC_DESIGN.md §14).
 */
import { applyGoalRows } from './goalMerge';

const goal = (id, title, history = []) => ({ id, type: 'habit', title, updatedAt: 1, history });
const day = (goalId, date, value) => ({ id: `${goalId}:${date}`, date, value, note: '', createdAt: 1 });

describe('applyGoalRows', () => {
    it('sets a goal\'s fields from its row and keeps the history the phone has', () => {
        const local = { g1: goal('g1', 'Run', [day('g1', '2026-05-01', 1)]) };
        const out = applyGoalRows(local, [{ id: 'g1', payload_json: { id: 'g1', type: 'habit', title: 'Run 5k', updatedAt: 5 }, updated_at_ms: 5, deleted_at: null }], []);
        expect(out.g1).toEqual({ id: 'g1', type: 'habit', title: 'Run 5k', updatedAt: 5, history: [day('g1', '2026-05-01', 1)] });
    });
    // Row 72: the database keeps the newer fields and the newer activity of a goal apart, so the row
    // can carry fields from one phone and a later log's time from the other. The goal takes both.
    it("keeps the fields' own time, and the later of the row's and the fields' activity times", () => {
        const local = { g1: goal('g1', 'Run') };
        const row = { id: 'g1', payload_json: { id: 'g1', type: 'habit', title: 'Run 5k', updatedAt: 2000, fieldsAt: 2000 }, fields_at_ms: 2000, updated_at_ms: 3000, deleted_at: null };
        expect(applyGoalRows(local, [row], []).g1).toMatchObject({ title: 'Run 5k', fieldsAt: 2000, updatedAt: 3000 });
    });
    it('adds a goal the phone lacks, and its days, and keeps goals the rows do not mention', () => {
        const local = { g2: goal('g2', 'Read') };
        const out = applyGoalRows(local,
            [{ id: 'g1', payload_json: { id: 'g1', type: 'habit', title: 'Run', updatedAt: 5 }, updated_at_ms: 5, deleted_at: null }],
            [{ goal_id: 'g1', date: '2026-05-02', value: 2, note: 'ok', created_at_ms: 7, updated_at_ms: 7, deleted_at: null }]);
        expect(Object.keys(out).sort()).toEqual(['g1', 'g2']);
        expect(out.g1.history).toEqual([{ id: 'g1:2026-05-02', date: '2026-05-02', value: 2, note: 'ok', createdAt: 7 }]);
    });
    it('sets or clears one day at a time, in date order', () => {
        const local = { g1: goal('g1', 'Run', [day('g1', '2026-05-01', 1), day('g1', '2026-05-03', 3)]) };
        const out = applyGoalRows(local, [], [
            { goal_id: 'g1', date: '2026-05-03', value: 0, note: '', created_at_ms: 9, updated_at_ms: 9, deleted_at: '2026-05-03T00:00:00Z' },
            { goal_id: 'g1', date: '2026-05-02', value: 2, note: '', created_at_ms: 8, updated_at_ms: 8, deleted_at: null },
            { goal_id: 'g1', date: '2026-05-01', value: 4, note: '', created_at_ms: 8, updated_at_ms: 8, deleted_at: null },
        ]);
        expect(out.g1.history.map((h) => `${h.date} ${h.value}`)).toEqual(['2026-05-01 4', '2026-05-02 2']);
    });
    it('removes a goal for a tombstone, and skips days of a goal the phone does not have and rows it cannot read', () => {
        const local = { g1: goal('g1', 'Run') };
        const out = applyGoalRows(local,
            [{ id: 'g1', payload_json: { id: 'g1' }, updated_at_ms: 9, deleted_at: '2026-05-03T00:00:00Z' }, { id: 'g3', payload_json: null, updated_at_ms: 9, deleted_at: null }],
            [{ goal_id: 'g1', date: '2026-05-01', value: 1, note: '', created_at_ms: 1, updated_at_ms: 1, deleted_at: null }, { goal_id: 'g9', date: 'not a date', value: 1 }]);
        expect(out).toEqual({});
    });
});

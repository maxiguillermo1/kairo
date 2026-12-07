/**
 * @fileoverview Pull's reminder merge (audit row 46): a cloud row wins unless this phone changed the
 * reminder at the same time or later.
 */
import { mergeReminderDay, parseReminderRows, queuedReminderChanges, supersededReminderChanges } from './reminderMerge';

const item = (id, title, done = false) => ({ id, title, done, createdAt: 1, sortIndex: 0, reminderMinutes: null });
const row = (id, at, { deleted = false, title = 'Pay rent' } = {}) => ({
    id, date: '2026-05-01', item_json: deleted ? { id } : item(id, title), updated_at_ms: at, deleted_at: deleted ? new Date(at).toISOString() : null,
});

describe('reminderMerge', () => {
    it('applies newer cloud rows: an item is added or replaced, a tombstone removes it', () => {
        const cloud = parseReminderRows([row('a', 20, { title: 'Pay rent today' }), row('b', 20, { deleted: true }), row('c', 20)]);
        const merged = mergeReminderDay([item('a', 'Pay rent'), item('b', 'Call mum')], [...cloud.values()], new Map());
        expect(merged.map((i) => `${i.id} ${i.title}`).sort()).toEqual(['a Pay rent today', 'c Pay rent']);
    });

    it('keeps a reminder changed here at the same time or later, queued or earlier this session', () => {
        const cloud = parseReminderRows([row('a', 20, { deleted: true }), row('b', 20, { deleted: true }), row('c', 30, { title: 'cloud' })]);
        const queued = queuedReminderChanges([
            { id: 'op-a', kind: 'reminder_change', itemId: 'a', at: 20 },
            { id: 'op-c', kind: 'reminder_change', itemId: 'c', at: 25 },
        ]);
        const changedAt = new Map([['b', 21]]);
        const merged = mergeReminderDay([item('a', 'here'), item('b', 'here'), item('c', 'here')], [...cloud.values()], queued, changedAt);
        expect(merged.map((i) => `${i.id} ${i.title}`).sort()).toEqual(['a here', 'b here', 'c cloud']);
        expect(supersededReminderChanges(cloud, queued)).toEqual(['op-c']);
    });

    it('skips rows it cannot read and leaves a reminder with no cloud row as it is', () => {
        const cloud = parseReminderRows([{ id: 'x', date: 'not-a-date', item_json: item('x', 'x'), updated_at_ms: 1 }, { id: 'y', date: '2026-05-01', item_json: item('z', 'wrong id'), updated_at_ms: 1 }]);
        expect(cloud.size).toBe(0);
        expect(mergeReminderDay([item('d', 'keep')], [], new Map())).toEqual([item('d', 'keep')]);
    });
});

/**
 * @fileoverview Pull's reminder merge (audit rows 46 and 74): each part of a reminder keeps its newer
 * value by its own time, a cloud part wins unless this phone changed that part at the same time or
 * later, and a reorder can't bring back a deleted reminder.
 */
import { mergeReminderDay, parseReminderRows, queuedReminderChanges, supersededReminderChanges } from './reminderMerge';

const item = (id, title, { done = false, at = 1, doneAt = at, remindAt = at, orderAt = at, sortIndex = 0, reminderMinutes = null } = {}) => ({
    id, title, done, createdAt: 1, sortIndex, reminderMinutes, doneAt, remindAt, orderAt,
});
const row = (id, at, { deleted = false, title = 'Pay rent', ...parts } = {}) => ({
    id, date: '2026-05-01', item_json: deleted ? { id } : item(id, title, { at, ...parts }), updated_at_ms: at, deleted_at: deleted ? new Date(at).toISOString() : null,
});
const merge = (local, rows, queued = new Map(), changedAt = new Map()) => mergeReminderDay(local, [...parseReminderRows(rows).values()], queued, changedAt);

describe('reminderMerge', () => {
    it('applies newer cloud rows: an item is added or replaced, a tombstone removes it', () => {
        const merged = merge([item('a', 'Pay rent'), item('b', 'Call mum')], [row('a', 20, { title: 'Pay rent today' }), row('b', 20, { deleted: true }), row('c', 20)]);
        expect(merged.map((i) => `${i.id} ${i.title}`).sort()).toEqual(['a Pay rent today', 'c Pay rent']);
    });

    it('keeps a part changed here at the same time or later, queued or earlier this session', () => {
        const queued = queuedReminderChanges([
            { id: 'op-a', kind: 'reminder_change', itemId: 'a', at: 20, item: item('a', 'here', { done: true, doneAt: 20 }) },
            { id: 'op-c', kind: 'reminder_change', itemId: 'c', at: 25, item: item('c', 'here', { done: true, doneAt: 25 }) },
        ]);
        const merged = merge(
            [item('a', 'here', { done: true, doneAt: 20 }), item('b', 'here', { done: true, doneAt: 21 }), item('c', 'here', { done: true, doneAt: 25 })],
            [row('a', 20, { done: false }), row('b', 20, { done: false }), row('c', 30, { done: false })],
            queued, new Map([['b', 21]]));
        expect(merged.map((i) => `${i.id} ${i.done ? 'done' : 'open'}`).sort()).toEqual(['a done', 'b done', 'c open']);
        expect(supersededReminderChanges(parseReminderRows([row('a', 20, { done: false }), row('c', 30, { done: false })]), queued)).toEqual(['op-c']);
    });

    // Row 74: B reordered the day after A marked a reminder done. Each part keeps its own newer value.
    it("keeps the cloud's newer done under this phone's newer place in the order, and the reverse", () => {
        const here = item('a', 'Pay rent', { sortIndex: 1, orderAt: 30 });
        const cloud = row('a', 20, { done: true, doneAt: 20, sortIndex: 0, orderAt: 1 });
        const [merged] = merge([here], [cloud], queuedReminderChanges([{ id: 'op', kind: 'reminder_change', itemId: 'a', at: 30, item: here }]));
        expect(merged).toMatchObject({ done: true, doneAt: 20, sortIndex: 1, orderAt: 30 });
    });

    it("a reorder here doesn't keep a reminder the cloud deleted after its last change, and a later done does", () => {
        const reordered = item('a', 'Pay rent', { at: 5, sortIndex: 2, orderAt: 30 });
        expect(merge([reordered], [row('a', 20, { deleted: true })], queuedReminderChanges([{ id: 'op', kind: 'reminder_change', itemId: 'a', at: 30, item: reordered }]))).toEqual([]);
        const marked = item('a', 'Pay rent', { at: 5, done: true, doneAt: 30 });
        expect(merge([marked], [row('a', 20, { deleted: true })], queuedReminderChanges([{ id: 'op', kind: 'reminder_change', itemId: 'a', at: 30, item: marked }])))
            .toEqual([expect.objectContaining({ id: 'a', done: true })]);
    });

    it('a reminder deleted here with a change still waiting stays deleted against an older cloud row', () => {
        expect(merge([], [row('a', 20)], new Map(), new Map([['a', 25]]))).toEqual([]);
        expect(merge([], [row('a', 30)], new Map(), new Map([['a', 25]]))).toEqual([expect.objectContaining({ id: 'a' })]);
    });

    it('a queued op with a part newer than the cloud is not superseded', () => {
        const op = { id: 'op', kind: 'reminder_change', itemId: 'a', at: 30, item: item('a', 'Pay rent', { at: 5, orderAt: 30 }) };
        expect(supersededReminderChanges(parseReminderRows([row('a', 20, { orderAt: 1 })]), queuedReminderChanges([op]))).toEqual([]);
    });

    it('skips rows it cannot read and leaves a reminder with no cloud row as it is', () => {
        const cloud = parseReminderRows([{ id: 'x', date: 'not-a-date', item_json: item('x', 'x'), updated_at_ms: 1 }, { id: 'y', date: '2026-05-01', item_json: item('z', 'wrong id'), updated_at_ms: 1 }]);
        expect(cloud.size).toBe(0);
        expect(mergeReminderDay([item('d', 'keep')], [], new Map())).toEqual([item('d', 'keep')]);
    });
});

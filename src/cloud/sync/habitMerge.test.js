/**
 * @fileoverview Pull's habit merge (audit row 44): cloud rows win unless this phone changed the
 * check-off at the same time or later.
 */
import { mergeHabitSelections, parseHabitRows, queuedHabitChanges, supersededHabitChanges } from './habitMerge';

const row = (date, habit_id, updated_at_ms, deleted = false) => ({
    date, habit_id, updated_at_ms, deleted_at: deleted ? new Date(updated_at_ms).toISOString() : null,
});

describe('habitMerge', () => {
    it('applies newer cloud rows: a set one adds the check-off, a tombstone clears it', () => {
        const cloud = parseHabitRows([row('2026-05-01', 'workout', 20), row('2026-05-02', 'workout', 20, true)]);
        const merged = mergeHabitSelections({ '2026-05-02': ['workout'] }, cloud, new Map());
        expect(merged).toEqual({ '2026-05-01': ['workout'] });
    });

    it('keeps a queued change at the same time or later, and drops only queued changes the cloud beats', () => {
        const cloud = parseHabitRows([row('2026-05-01', 'workout', 20), row('2026-05-02', 'workout', 20), row('2026-05-03', 'workout', 30)]);
        const queued = queuedHabitChanges([
            { id: 'tie', kind: 'habit_change', date: '2026-05-01', habitId: 'workout', checked: false, at: 20 },
            { id: 'newer', kind: 'habit_change', date: '2026-05-02', habitId: 'workout', checked: false, at: 25 },
            { id: 'older', kind: 'habit_change', date: '2026-05-03', habitId: 'workout', checked: false, at: 25 },
        ]);
        expect(mergeHabitSelections({}, cloud, queued)).toEqual({ '2026-05-03': ['workout'] });
        expect(supersededHabitChanges(cloud, queued)).toEqual(['older']);
    });

    it('treats a change made this session as queued, before its outbox write lands', () => {
        const cloud = parseHabitRows([row('2026-05-01', 'workout', 20)]);
        const changedAt = new Map([['2026-05-01|workout', 21]]);
        expect(mergeHabitSelections({}, cloud, new Map(), changedAt)).toEqual({});
    });

    it('leaves a check-off with no cloud row as the phone has it, and skips rows it cannot read', () => {
        const cloud = parseHabitRows([row('not-a-date', 'workout', 20), row('2026-05-01', 'no_such_habit', 20)]);
        expect(cloud.size).toBe(0);
        expect(mergeHabitSelections({ '2026-05-04': ['workout'] }, cloud, new Map())).toEqual({ '2026-05-04': ['workout'] });
    });

    // A mutation scan on 2026-12-10 flipped this tie with every test still passing.
    it('keeps the later of two queued changes of a check-off made at the same time', () => {
        const queued = queuedHabitChanges([
            { id: 'first', kind: 'habit_change', date: '2026-05-01', habitId: 'workout', checked: true, at: 20 },
            { id: 'second', kind: 'habit_change', date: '2026-05-01', habitId: 'workout', checked: false, at: 20 },
        ]);
        expect(queued.get('2026-05-01|workout').id).toBe('second');
    });
});

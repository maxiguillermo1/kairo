/**
 * Audit row 86: a pull takes in every time its merges order by, so the phone's next change orders
 * after each of them.
 */
import { MULTI_ROW_TABLES } from './cloudTables';
import { pulledChangeTimes } from './pulledChangeTimes';

describe('pulledChangeTimes', () => {
    it('lists the times of every table a pull reads row by row', () => {
        for (const table of Object.keys(MULTI_ROW_TABLES))
            expect(() => [...pulledChangeTimes({ [table]: [{}] }, null)]).not.toThrow();
        expect(() => [...pulledChangeTimes({ some_new_table: [] }, null)]).toThrow('no change times listed for some_new_table');
    });

    it("takes each row's own time and each part's, inside goals and reminders too", () => {
        const times = [...pulledChangeTimes({
            mood_entries: [{ date: '2026-03-01', updated_at_ms: 1, mood_at_ms: 2, note_at_ms: 3, created_at_ms: 999 }],
            habit_selections: [{ updated_at_ms: 4 }],
            goals: [{ updated_at_ms: 5, fields_at_ms: 6, payload_json: { statusAt: 7, lengthAt: 8, detailsAt: 9, completedAt: 999 } }],
            goal_progress: [{ updated_at_ms: 10, created_at_ms: 999 }],
            reminder_items: [{ updated_at_ms: 11, item_json: { createdAt: 12, doneAt: 13, remindAt: 14, orderAt: 15 } }],
            setting_items: [{ updated_at_ms: 16 }],
        }, { habit_ids: ['read_book'], habit_times: { read_book: 17, workout: 18 } })];
        expect(times.filter((t) => t !== undefined).sort((a, b) => a - b)).toEqual(Array.from({ length: 18 }, (_, i) => i + 1));
    });

    it('reads a row without its JSON parts, and a tracked habits row without times', () => {
        const times = [...pulledChangeTimes({ goals: [{ updated_at_ms: 5, fields_at_ms: 6, payload_json: null }], reminder_items: [{ updated_at_ms: 7 }] }, { habit_ids: [] })];
        expect(times.filter((t) => t !== undefined)).toEqual([5, 6, 7]);
        expect([...pulledChangeTimes({}, null)]).toEqual([]);
        // A column left null reads as no times, not as a failed pull.
        expect([...pulledChangeTimes({}, { habit_ids: [], habit_times: null })]).toEqual([]);
    });
});

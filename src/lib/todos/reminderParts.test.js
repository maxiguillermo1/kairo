import { REMINDER_PARTS, reminderLiveAt, reminderPartTime } from './reminderParts';

const [DONE, TIME, ORDER] = REMINDER_PARTS;

describe('reminder parts (audit row 74)', () => {
    it("reads a part's own time, and one without a valid time as set when the reminder was made", () => {
        expect(reminderPartTime({ createdAt: 10, doneAt: 30 }, DONE)).toBe(30);
        expect(reminderPartTime({ createdAt: 10 }, DONE)).toBe(10);
        expect(reminderPartTime({ createdAt: 10, doneAt: 0 }, DONE)).toBe(10);
        expect(reminderPartTime({ createdAt: 10, doneAt: null }, DONE)).toBe(10);
        expect(reminderPartTime(null, TIME)).toBe(0);
    });
    it('a reminder is kept by its newest change of done or time, not by a reorder', () => {
        expect(reminderLiveAt({ createdAt: 10, doneAt: 30, remindAt: 20, orderAt: 90 })).toBe(30);
        expect(reminderLiveAt({ createdAt: 10, orderAt: 90 })).toBe(10);
        expect(reminderPartTime({ createdAt: 10, orderAt: 90 }, ORDER)).toBe(90);
    });
});

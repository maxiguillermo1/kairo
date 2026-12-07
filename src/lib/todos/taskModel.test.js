/**
 * @fileoverview Tests for task recurrence helpers.
 * @module lib/todos/taskModel.test
 */
import { nextRecurrenceDate } from './taskModel';
function monthly(interval, startDate, endDate = null) {
    return {
        id: 'm',
        frequency: 'monthly',
        interval,
        startDate,
        endDate,
        weekdays: [],
        lastGeneratedDate: null,
    };
}
describe('nextRecurrenceDate', () => {
    it('clamps Jan 31 + 1 month to Feb last day (non-leap)', () => {
        const r = monthly(1, '2025-01-31', null);
        expect(nextRecurrenceDate(r, '2025-01-31')).toBe('2025-02-28');
    });
    it('Jan 31 + 1 month in leap year clamps to Feb 29', () => {
        const r = monthly(1, '2024-01-31', null);
        expect(nextRecurrenceDate(r, '2024-01-31')).toBe('2024-02-29');
    });
    // Audit row 27: each step clamps the start's day, not the previous occurrence's.
    it('keeps the start day after a short month, step after step', () => {
        const r = monthly(1, '2026-01-31', null);
        const steps = [];
        for (let from = '2026-01-31'; steps.length < 4; from = steps[steps.length - 1])
            steps.push(nextRecurrenceDate(r, from));
        expect(steps).toEqual(['2026-02-28', '2026-03-31', '2026-04-30', '2026-05-31']);
    });
    it('keeps the start day with an interval, across a year and a leap February', () => {
        const r = monthly(3, '2027-11-30', null);
        const steps = [];
        for (let from = '2027-11-30'; steps.length < 3; from = steps[steps.length - 1])
            steps.push(nextRecurrenceDate(r, from));
        expect(steps).toEqual(['2028-02-29', '2028-05-30', '2028-08-30']);
    });
    it('keeps a start day every month has, whatever the cursor', () => {
        const r = monthly(1, '2026-01-15', null);
        expect(nextRecurrenceDate(r, '2026-01-15')).toBe('2026-02-15');
        expect(nextRecurrenceDate(r, '2026-12-15')).toBe('2027-01-15');
    });
    it('returns null when next occurrence is past endDate', () => {
        const r = monthly(1, '2025-01-10', '2025-01-15');
        expect(nextRecurrenceDate(r, '2025-01-15')).toBeNull();
    });
    it('advances daily by interval using local calendar days', () => {
        const r = {
            id: 'd',
            frequency: 'daily',
            interval: 3,
            startDate: '2025-06-01',
            endDate: null,
            weekdays: [],
            lastGeneratedDate: null,
        };
        expect(nextRecurrenceDate(r, '2025-06-01')).toBe('2025-06-04');
    });
    it('skips Sat/Sun for weekdays frequency', () => {
        const r = {
            id: 'w',
            frequency: 'weekdays',
            interval: 1,
            startDate: '2025-06-06',
            endDate: null,
            weekdays: [],
            lastGeneratedDate: null,
        };
        // Friday 2025-06-06 → next weekday is Mon 2025-06-09
        expect(nextRecurrenceDate(r, '2025-06-06')).toBe('2025-06-09');
    });
    it('returns null for invalid fromDate', () => {
        const r = monthly(1, '2025-01-01', null);
        expect(nextRecurrenceDate(r, 'not-a-date')).toBeNull();
    });
    it('weekly with weekdays Mon+Wed: from Monday yields Wednesday', () => {
        const r = {
            id: 'w',
            frequency: 'weekly',
            interval: 1,
            startDate: '2025-06-02',
            endDate: null,
            weekdays: [1, 3],
            lastGeneratedDate: null,
        };
        expect(nextRecurrenceDate(r, '2025-06-02')).toBe('2025-06-04');
    });
    it('weekly interval 2 from Monday yields second Monday', () => {
        const r = {
            id: 'w2',
            frequency: 'weekly',
            interval: 2,
            startDate: '2025-06-02',
            endDate: null,
            weekdays: [1],
            lastGeneratedDate: null,
        };
        expect(nextRecurrenceDate(r, '2025-06-02')).toBe('2025-06-16');
    });
});

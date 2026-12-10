import { isValidISODateKey, moodTimeOf, normalizeNote, noteTimeOf, validateEntriesRecord, MAX_NOTE_LEN, } from './entry';
const baseEntry = (over) => ({
    date: '2026-03-01',
    mood: 'B',
    note: 'ok',
    createdAt: 100,
    updatedAt: 100,
    ...over,
});
describe('isValidISODateKey', () => {
    it('accepts leap day when year is a leap year', () => {
        expect(isValidISODateKey('2024-02-29')).toBe(true);
    });
    it('rejects Feb 29 in non-leap years', () => {
        expect(isValidISODateKey('2025-02-29')).toBe(false);
    });
    it('rejects impossible month/day', () => {
        expect(isValidISODateKey('2026-02-30')).toBe(false);
        expect(isValidISODateKey('2026-13-01')).toBe(false);
    });
});
describe('normalizeNote', () => {
    it('clamps to MAX_NOTE_LEN', () => {
        const long = 'x'.repeat(MAX_NOTE_LEN + 80);
        expect(normalizeNote(long).length).toBe(MAX_NOTE_LEN);
    });
    it('collapses whitespace', () => {
        expect(normalizeNote('  a  \n b  ')).toBe('a b');
    });
});
describe('validateEntriesRecord', () => {
    it('drops entries whose value.date does not match the record key', () => {
        const raw = {
            '2026-03-01': baseEntry({ date: '2026-03-02' }),
        };
        expect(validateEntriesRecord(raw)).toEqual({});
    });
    it('drops invalid mood or bad timestamps', () => {
        const raw = {
            '2026-03-01': baseEntry({ mood: 'Z' }),
            '2026-03-02': baseEntry({ date: '2026-03-02', updatedAt: 50, createdAt: 100 }),
        };
        expect(validateEntriesRecord(raw)).toEqual({});
    });
    it('keeps well-formed rows, each with the times its note and its grade last changed', () => {
        const e = baseEntry({ date: '2026-03-01' });
        const raw = { '2026-03-01': e };
        expect(validateEntriesRecord(raw)).toEqual({ '2026-03-01': { ...e, noteAt: noteTimeOf(e), moodAt: moodTimeOf(e) } });
    });
    it('reads a stored value that is not a record of days as no entries, without failing', () => {
        for (const raw of [null, undefined, 'entries', 7, [baseEntry({ date: '2026-03-01' })]])
            expect(validateEntriesRecord(raw)).toEqual({});
    });
});

// Decision 20: a day's note keeps its own time.
describe('noteTimeOf', () => {
    const at = (fields) => noteTimeOf({ note: '', updatedAt: 500, ...fields });
    it('reads a valid note time', () => {
        expect(at({ note: 'x', noteAt: 300 })).toBe(300);
        expect(at({ noteAt: 0 })).toBe(0);
    });
    it('reads an entry from before note times as its note written at its own time, and no note as never written', () => {
        expect(at({ note: 'x' })).toBe(500);
        expect(at({})).toBe(0);
    });
    it('does not trust a note time after the entry itself, or a negative one', () => {
        expect(at({ note: 'x', noteAt: 900 })).toBe(500);
        expect(at({ note: 'x', noteAt: -1 })).toBe(500);
    });
    // The database orders notes the same way (migration 20261207070000): 0 is a note never written,
    // and a note cleared when the day was saved keeps that time, so an older note can't come back.
    it('reads a note time of 0 as 0 even with text, and a note cleared at the entry\'s own time as that time', () => {
        expect(at({ note: 'x', noteAt: 0 })).toBe(0);
        expect(at({ note: '', noteAt: 500 })).toBe(500);
    });
});

// Row 71: a day's grade keeps its own time too.
describe('moodTimeOf', () => {
    const at = (fields) => moodTimeOf({ updatedAt: 500, ...fields });
    it('reads a valid grade time', () => {
        expect(at({ moodAt: 300 })).toBe(300);
        expect(at({ moodAt: 500 })).toBe(500);
    });
    it('reads an entry from before grade times, or a time of 0, as its grade written at its own time', () => {
        expect(at({})).toBe(500);
        expect(at({ moodAt: 0 })).toBe(500);
        expect(at({ moodAt: null })).toBe(500);
    });
    it('does not trust a grade time after the entry itself, or a negative one', () => {
        expect(at({ moodAt: 900 })).toBe(500);
        expect(at({ moodAt: -1 })).toBe(500);
    });
});

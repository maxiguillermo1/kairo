/**
 * @fileoverview The Journal edit save carries the text its editor opened with (audit row 54).
 */
import { journalEditSave } from './journalEditSave';
describe('journalEditSave', () => {
    it('saves the edited day with the note the sheet opened with as its base', () => {
        const opened = { date: '2026-06-01', mood: 'A', note: 'first', createdAt: 1, updatedAt: 2, noteAt: 2 };
        expect(journalEditSave(opened, 'C', ' first ')).toMatchObject({ date: '2026-06-01', mood: 'C', note: 'first', baseNote: 'first' });
        expect(journalEditSave(opened, 'C', 'changed')).toMatchObject({ note: 'changed', baseNote: 'first' });
    });
});

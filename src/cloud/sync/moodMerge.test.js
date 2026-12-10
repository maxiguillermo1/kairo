/**
 * @fileoverview Mood merge unit tests: a day's grade and note each keep their newer value
 * (docs/DECISIONS.md § 20), and a queued op is decided against the cloud's parts.
 */
import { mergeMoodEntries, notesNewerThanCloud, supersededPendingDates } from './moodMerge';
function entry(date, mood, updatedAt, note = '', noteAt = 0, moodAt = updatedAt) {
    return { date, mood, note, createdAt: 1, updatedAt, noteAt, moodAt };
}
// Ties and part times. Each rule below is in mergeDay's comment, and a mutation scan on 2026-12-10
// flipped it with every test still passing.
describe('mergeMoodEntries at ties and with only a time changed', () => {
    const d = '2026-05-20';
    it('a cloud delete at the same time as the day here loses the tie', () => {
        const local = { [d]: entry(d, 'A', 500, 'mine', 100) };
        expect(mergeMoodEntries(local, {}, { cloudDeletes: { [d]: 500 } })[d]).toMatchObject({ mood: 'A' });
    });
    it('a delete queued here wins a tie against a live cloud row', () => {
        expect(mergeMoodEntries({}, { [d]: entry(d, 'B', 500) }, { pending: { [d]: 500 } })[d]).toBeUndefined();
    });
    it("takes the cloud's note at a tie of the note's time, and the creation time of a grade it takes at a tie", () => {
        const local = { [d]: entry(d, 'A', 50, 'mine', 40) };
        expect(mergeMoodEntries(local, { [d]: entry(d, 'A', 50, 'theirs', 40) })[d]).toMatchObject({ note: 'theirs' });
        expect(mergeMoodEntries({ [d]: entry(d, 'A', 50) }, { [d]: { ...entry(d, 'A', 50), createdAt: 7 } })[d]).toMatchObject({ createdAt: 7 });
    });
    it("takes a newer time of a part even when the part's value is the same", () => {
        const grade = mergeMoodEntries({ [d]: entry(d, 'A', 50, 'n', 50, 10) }, { [d]: entry(d, 'A', 40, 'n', 40, 30) })[d];
        expect(grade).toMatchObject({ mood: 'A', moodAt: 30, updatedAt: 50 });
        const note = mergeMoodEntries({ [d]: entry(d, 'A', 50, 'n', 10, 50) }, { [d]: entry(d, 'A', 40, 'n', 30, 20) })[d];
        expect(note).toMatchObject({ note: 'n', noteAt: 30, moodAt: 50 });
        const day = mergeMoodEntries({ [d]: entry(d, 'A', 10, 'n', 5, 5) }, { [d]: entry(d, 'A', 30, 'n', 5, 5) })[d];
        expect(day).toMatchObject({ updatedAt: 30, noteAt: 5, moodAt: 5 });
    });
    it("supersedes a queued op when the cloud's day is newer and its grade and note are as new, at equal times too", () => {
        const cloud = { [d]: entry(d, 'B', 200, 'x', 40, 30) };
        expect(supersededPendingDates({ [d]: 100 }, { [d]: 40 }, cloud, {}, { pendingGrades: { [d]: { mood: 'A', createdAt: 1, at: 30 } } })).toEqual([d]);
    });
});
describe('mergeMoodEntries', () => {
    it('keeps local-only dates for outbox push', () => {
        const local = { '2026-05-01': entry('2026-05-01', 'A', 100) };
        const merged = mergeMoodEntries(local, {});
        expect(merged['2026-05-01']?.mood).toBe('A');
    });
    it('applies cloud entry when local is missing', () => {
        const cloud = { '2026-05-02': entry('2026-05-02', 'B', 200) };
        const merged = mergeMoodEntries({}, cloud);
        expect(merged['2026-05-02']?.mood).toBe('B');
    });
    it('prefers newer updatedAt on conflict', () => {
        const local = { '2026-05-03': entry('2026-05-03', 'A', 100) };
        const cloud = { '2026-05-03': entry('2026-05-03', 'B', 200) };
        expect(mergeMoodEntries(local, cloud)['2026-05-03']?.mood).toBe('B');
    });
    it('keeps local when local is newer than cloud', () => {
        const local = { '2026-05-04': entry('2026-05-04', 'A', 300) };
        const cloud = { '2026-05-04': entry('2026-05-04', 'B', 200) };
        expect(mergeMoodEntries(local, cloud)['2026-05-04']?.mood).toBe('A');
    });
    it('cloud wins when updatedAt ties', () => {
        const local = { '2026-05-05': entry('2026-05-05', 'A', 150) };
        const cloud = { '2026-05-05': entry('2026-05-05', 'B', 150) };
        expect(mergeMoodEntries(local, cloud)['2026-05-05']?.mood).toBe('B');
    });
    // Row 35: a delete queued on this device is a tombstone until the cloud confirms it.
    it('does not bring back an entry this device deleted, while the delete is queued', () => {
        const cloud = { '2026-05-04': entry('2026-05-04', 'B', 100) };
        const merged = mergeMoodEntries({}, cloud, { pending: { '2026-05-04': 500 } });
        expect(merged['2026-05-04']).toBeUndefined();
    });
    it('takes a cloud edit made after the local delete', () => {
        const cloud = { '2026-05-05': entry('2026-05-05', 'B', 900, 'later', 900) };
        const merged = mergeMoodEntries({}, cloud, { pending: { '2026-05-05': 500 } });
        expect(merged['2026-05-05']).toMatchObject({ mood: 'B', note: 'later' });
    });
    it('applies a delete from another device that is newer than the local entry', () => {
        const local = { '2026-05-06': entry('2026-05-06', 'A', 100) };
        const merged = mergeMoodEntries(local, {}, { cloudDeletes: { '2026-05-06': 500 } });
        expect(merged['2026-05-06']).toBeUndefined();
    });
    it('keeps a local edit made after another device deleted the entry', () => {
        const local = { '2026-05-07': entry('2026-05-07', 'A', 900, 'mine', 900) };
        const merged = mergeMoodEntries(local, {}, { cloudDeletes: { '2026-05-07': 500 } });
        expect(merged['2026-05-07']).toMatchObject({ mood: 'A', note: 'mine' });
    });
    it('keeps a queued local edit over an older or equal cloud row', () => {
        const local = { '2026-05-08': entry('2026-05-08', 'A', 500, 'mine', 500) };
        const cloud = { '2026-05-08': entry('2026-05-08', 'C', 500, 'theirs', 500) };
        expect(mergeMoodEntries(local, cloud, { pending: { '2026-05-08': 500 } })['2026-05-08']).toMatchObject({ mood: 'A', note: 'mine' });
        expect(supersededPendingDates({ '2026-05-08': 500 }, { '2026-05-08': 500 }, cloud, {})).toEqual([]);
    });
    it('a newer cloud edit beats a queued local edit, and marks the op superseded', () => {
        const local = { '2026-05-09': entry('2026-05-09', 'A', 500, 'mine', 500) };
        const cloud = { '2026-05-09': entry('2026-05-09', 'C', 900, 'theirs', 900) };
        expect(mergeMoodEntries(local, cloud, { pending: { '2026-05-09': 500 } })['2026-05-09']).toMatchObject({ mood: 'C', note: 'theirs' });
        expect(supersededPendingDates({ '2026-05-09': 500 }, { '2026-05-09': 500 }, cloud, {})).toEqual(['2026-05-09']);
    });
    it('a newer cloud delete beats a queued local edit', () => {
        const local = { '2026-05-10': entry('2026-05-10', 'A', 500, 'mine', 500) };
        expect(mergeMoodEntries(local, {}, { pending: { '2026-05-10': 500 }, cloudDeletes: { '2026-05-10': 900 } })['2026-05-10']).toBeUndefined();
        expect(supersededPendingDates({ '2026-05-10': 500 }, { '2026-05-10': 500 }, {}, { '2026-05-10': 900 })).toEqual(['2026-05-10']);
    });
});

// Decision 20 (rows 51, 52, 53): the grade and the note each keep their newer value.
describe('mergeMoodEntries, each part on its own time', () => {
    const day = '2026-06-01';
    it("takes a newer grade and keeps the phone's newer note under it", () => {
        const local = { [day]: entry(day, 'A', 500, 'mine', 500) };
        const cloud = { [day]: entry(day, 'C', 900, 'older', 300) };
        expect(mergeMoodEntries(local, cloud)[day]).toEqual({ ...entry(day, 'C', 900, 'mine', 500) });
    });
    it("takes a newer note and keeps the phone's newer grade", () => {
        const local = { [day]: entry(day, 'A', 900) };
        const cloud = { [day]: entry(day, 'C', 500, 'from A', 500) };
        expect(mergeMoodEntries(local, cloud)[day]).toEqual(entry(day, 'A', 900, 'from A', 500));
    });
    it('a note the cloud never had, or had removed, never replaces the phone\'s', () => {
        const local = { [day]: entry(day, 'A', 500, 'mine', 500) };
        const cloud = { [day]: entry(day, 'A', 500, '', 0) };
        expect(mergeMoodEntries(local, cloud)[day]).toMatchObject({ note: 'mine', noteAt: 500 });
    });
    it('reads an entry without a note time as written at its own time', () => {
        const local = { [day]: { date: day, mood: 'A', note: 'old note', createdAt: 1, updatedAt: 400 } };
        const cloud = { [day]: entry(day, 'C', 900, 'newer', 600) };
        expect(mergeMoodEntries(local, cloud)[day]).toMatchObject({ mood: 'C', note: 'newer', noteAt: 600 });
    });
    it('a delete clears a note older than it, and a note written after it stays', () => {
        const older = { [day]: entry(day, 'A', 900, 'mine', 300) };
        const newer = { [day]: entry(day, 'A', 900, 'mine', 700) };
        const cloudDeletes = { [day]: 600 };
        expect(mergeMoodEntries(older, {}, { cloudDeletes })[day]).toEqual(entry(day, 'A', 900, '', 600));
        expect(mergeMoodEntries(newer, {}, { cloudDeletes })[day]).toEqual(entry(day, 'A', 900, 'mine', 700));
    });
    it("a delete queued here clears the note of a later cloud grade that kept an older note, and still uploads", () => {
        const cloud = { [day]: entry(day, 'C', 900, 'older', 300) };
        const pending = { [day]: 500 };
        expect(mergeMoodEntries({}, cloud, { pending })[day]).toEqual(entry(day, 'C', 900, '', 500));
        expect(supersededPendingDates(pending, { [day]: 500 }, cloud, {})).toEqual([]);
    });
    it('a save queued after a delete keeps the cleared note against an older cloud note', () => {
        // The re-created day has no note of its own; its queued op carries the delete's clearing.
        const local = { [day]: entry(day, 'A', 900) };
        const cloud = { [day]: entry(day, 'A', 300, 'long day', 300) };
        const merged = mergeMoodEntries(local, cloud, { pending: { [day]: 900 }, pendingNotes: { [day]: 600 } });
        expect(merged[day]).toMatchObject({ mood: 'A', note: '' });
    });
    it("a queued op whose note is newer than the cloud's is not superseded by a newer grade", () => {
        const local = { [day]: entry(day, 'A', 500, 'mine', 500) };
        const cloud = { [day]: entry(day, 'C', 900, 'older', 300) };
        const pending = { [day]: 500 };
        expect(mergeMoodEntries(local, cloud, { pending })[day]).toEqual(entry(day, 'C', 900, 'mine', 500));
        expect(supersededPendingDates(pending, { [day]: 500 }, cloud, {})).toEqual([]);
    });
});

// Row 71: the grade keeps its own time too, and a tombstone keeps the grade it removed.
describe('mergeMoodEntries, the grade on its own time', () => {
    const day = '2026-06-04';
    it("takes the cloud's newer grade under the phone's newer note, queued or not", () => {
        // B changed only the note at 700, holding a grade from 300. A changed the grade at 500.
        const local = { [day]: entry(day, 'B', 700, 'from B', 700, 300) };
        const cloud = { [day]: entry(day, 'D', 500, 'first', 200, 500) };
        const latest = entry(day, 'D', 700, 'from B', 700, 500);
        expect(mergeMoodEntries(local, cloud)[day]).toEqual(latest);
        expect(mergeMoodEntries(local, cloud, { pending: { [day]: 700 }, pendingNotes: { [day]: 700 } })[day]).toEqual(latest);
    });
    it("keeps the phone's newer grade under the cloud's newer day", () => {
        const local = { [day]: entry(day, 'A', 500, '', 0, 500) };
        const cloud = { [day]: entry(day, 'C', 900, 'later', 900, 200) };
        expect(mergeMoodEntries(local, cloud)[day]).toEqual(entry(day, 'A', 900, 'later', 900, 500));
    });
    it('a note written after a delete brings the day back, with the grade the tombstone keeps when it is newer', () => {
        const local = { [day]: entry(day, 'B', 700, 'from B', 700, 100) };
        const cloudDeletes = { [day]: 600 };
        const options = { pending: { [day]: 700 }, pendingNotes: { [day]: 700 }, cloudDeletes };
        expect(mergeMoodEntries(local, {}, { ...options, cloudDeletedGrades: { [day]: { mood: 'D', createdAt: 1, at: 400 } } })[day])
            .toEqual(entry(day, 'D', 700, 'from B', 700, 400));
        expect(mergeMoodEntries(local, {}, options)[day]).toEqual(entry(day, 'B', 700, 'from B', 700, 100));
    });
    it('a delete queued here keeps the grade it removed against a later note from the cloud, and still uploads', () => {
        const cloud = { [day]: entry(day, 'B', 700, 'from B', 700, 100) };
        const pending = { [day]: 600 };
        const pendingGrades = { [day]: { mood: 'D', createdAt: 1, at: 400 } };
        expect(mergeMoodEntries({}, cloud, { pending, pendingNotes: pending, pendingGrades })[day]).toEqual(entry(day, 'D', 700, 'from B', 700, 400));
        expect(supersededPendingDates(pending, pending, cloud, {}, { pendingGrades })).toEqual([]);
    });
    it('a queued op whose grade is newer than the cloud\'s is not superseded by a newer day and note', () => {
        const pending = { [day]: 500 };
        const cloud = { [day]: entry(day, 'B', 900, 'later', 900, 300) };
        expect(supersededPendingDates(pending, { [day]: 0 }, cloud, {}, { pendingGrades: { [day]: { mood: 'A', createdAt: 1, at: 500 } } })).toEqual([]);
        expect(supersededPendingDates(pending, { [day]: 0 }, cloud, {}, { pendingGrades: { [day]: { mood: 'A', createdAt: 1, at: 300 } } })).toEqual([day]);
    });
    it('a tombstone keeps the grade it removed when nothing newer is left', () => {
        const local = { [day]: entry(day, 'A', 500, 'x', 500, 500) };
        expect(mergeMoodEntries(local, {}, { cloudDeletes: { [day]: 900 }, cloudDeletedGrades: { [day]: { mood: 'A', createdAt: 1, at: 500 } } })[day]).toBeUndefined();
    });
});

describe('notesNewerThanCloud', () => {
    const day = '2026-06-02';
    it("lists days whose note is newer than the cloud row's, unless queued", () => {
        const merged = { [day]: entry(day, 'A', 500, 'mine', 500), '2026-06-03': entry('2026-06-03', 'A', 500, 'same', 500) };
        const cloud = { [day]: entry(day, 'A', 500, '', 0), '2026-06-03': entry('2026-06-03', 'A', 500, 'same', 500) };
        expect(notesNewerThanCloud(merged, cloud, {}, {})).toEqual([day]);
        expect(notesNewerThanCloud(merged, cloud, {}, { [day]: 500 })).toEqual([]);
    });
    it('ignores days the pull did not read', () => {
        expect(notesNewerThanCloud({ [day]: entry(day, 'A', 500, 'mine', 500) }, {}, {}, {})).toEqual([]);
    });
});

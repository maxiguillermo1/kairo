/**
 * @fileoverview Mood LWW merge unit tests.
 */
import { mergeMoodEntries, supersededPendingDates } from './moodMerge';
function entry(date, mood, updatedAt) {
    return { date, mood, note: '', createdAt: 1, updatedAt };
}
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
        const cloud = { '2026-05-05': entry('2026-05-05', 'B', 900) };
        const merged = mergeMoodEntries({}, cloud, { pending: { '2026-05-05': 500 } });
        expect(merged['2026-05-05']?.mood).toBe('B');
    });
    it('applies a delete from another device that is newer than the local entry', () => {
        const local = { '2026-05-06': entry('2026-05-06', 'A', 100) };
        const merged = mergeMoodEntries(local, {}, { cloudDeletes: { '2026-05-06': 500 } });
        expect(merged['2026-05-06']).toBeUndefined();
    });
    it('keeps a local edit made after another device deleted the entry', () => {
        const local = { '2026-05-07': entry('2026-05-07', 'A', 900) };
        const merged = mergeMoodEntries(local, {}, { cloudDeletes: { '2026-05-07': 500 } });
        expect(merged['2026-05-07']?.mood).toBe('A');
    });
    it('keeps a queued local edit over an older or equal cloud row', () => {
        const local = { '2026-05-08': entry('2026-05-08', 'A', 500) };
        const cloud = { '2026-05-08': entry('2026-05-08', 'C', 500) };
        expect(mergeMoodEntries(local, cloud, { pending: { '2026-05-08': 500 } })['2026-05-08']?.mood).toBe('A');
        expect(supersededPendingDates({ '2026-05-08': 500 }, cloud, {})).toEqual([]);
    });
    it('a newer cloud edit beats a queued local edit, and marks the op superseded', () => {
        const local = { '2026-05-09': entry('2026-05-09', 'A', 500) };
        const cloud = { '2026-05-09': entry('2026-05-09', 'C', 900) };
        expect(mergeMoodEntries(local, cloud, { pending: { '2026-05-09': 500 } })['2026-05-09']?.mood).toBe('C');
        expect(supersededPendingDates({ '2026-05-09': 500 }, cloud, {})).toEqual(['2026-05-09']);
    });
    it('a newer cloud delete beats a queued local edit', () => {
        const local = { '2026-05-10': entry('2026-05-10', 'A', 500) };
        expect(mergeMoodEntries(local, {}, { pending: { '2026-05-10': 500 }, cloudDeletes: { '2026-05-10': 900 } })['2026-05-10']).toBeUndefined();
        expect(supersededPendingDates({ '2026-05-10': 500 }, {}, { '2026-05-10': 900 })).toEqual(['2026-05-10']);
    });
});

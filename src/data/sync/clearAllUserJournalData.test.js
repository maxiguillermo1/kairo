import { clearAllUserJournalData } from './clearAllUserJournalData';
import * as dayPhotos from '../storage/dayPhotosStorage';
import * as mood from '../storage/moodStorage';

jest.mock('../storage/dayPhotosStorage', () => ({ clearAllDayPhotos: jest.fn(async () => undefined) }));

// Decision 24: Clear All Data promises everything on this device, and day photos live nowhere else.
it('Clear All Data removes the day photos along with the journal', async () => {
    await mood.upsertEntry({ date: '2026-11-28', mood: 'B', note: 'gone' });
    await clearAllUserJournalData({ cloudUser: null });
    expect(await mood.getEntry('2026-11-28')).toBeFalsy();
    expect(dayPhotos.clearAllDayPhotos).toHaveBeenCalledTimes(1);
});

/**
 * Decision 24: a day's photo stays on the phone. This holds the line in code: only the files below
 * may reach the day-photo store or its folder, so sync, export, import and the outbox cannot read or
 * remove a photo without this list changing in the same review.
 */
import fs from 'node:fs';
import path from 'node:path';

const SRC = path.resolve(__dirname, '../..');
const MAY_IMPORT = [
    'components/mood/DayPhoto.jsx', // through the hook
    'data/repositories/dayPhotosRepository.js', // what screens get, through `src/storage`
    'data/repositories/index.js',
    'data/storage/dayPhotosStorage.js',
    'data/sync/clearAllUserJournalData.js', // Clear All Data removes them
    'data/sync/cloudLogout.js', // account deletion removes them; sign-out does not
];

function sourceFiles(dir) {
    return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory())
            return sourceFiles(full);
        return /\.(js|jsx)$/.test(entry.name) && !/\.test\.(js|jsx)$/.test(entry.name) ? [full] : [];
    });
}

it('only the day-photo files, Clear All Data and account deletion reach the day-photo store', () => {
    const files = sourceFiles(SRC);
    expect(files.length).toBeGreaterThan(200);
    const importers = files
        .filter((file) => /from\s+['"][^'"]*(dayPhotosStorage|dayPhotoFiles|dayPhotosRepository|useDayPhoto)['"]/.test(fs.readFileSync(file, 'utf8')))
        .map((file) => path.relative(SRC, file).split(path.sep).join('/'))
        .sort();
    expect(importers).toEqual(MAY_IMPORT);
});

it('nothing in sync, the outbox, export or import names a day-photo function', () => {
    const names = /\b(getDayPhoto|getDaysWithPhotos|setDayPhotoFromFile|removeDayPhoto|clearAllDayPhotos|day-photos)\b/;
    const guarded = sourceFiles(SRC).filter((file) => {
        const rel = path.relative(SRC, file).split(path.sep).join('/');
        return (rel.startsWith('cloud/') || rel.startsWith('data/sync/') || rel.startsWith('data/persistence/') || rel === 'storage/userDataTransfer.js')
            && !['data/sync/clearAllUserJournalData.js', 'data/sync/cloudLogout.js'].includes(rel);
    });
    expect(guarded.length).toBeGreaterThan(40);
    expect(guarded.filter((file) => names.test(fs.readFileSync(file, 'utf8'))).map((file) => path.relative(SRC, file))).toEqual([]);
});

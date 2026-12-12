/**
 * The real folder adapter, with expo-file-system backed by a scratch folder on disk. It checks the
 * adapter's paths and its "never made" and "already gone" cases; the phone's own file system is
 * checked on a device.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const mockRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'kairo-day-photos-'));
jest.mock('expo-file-system/legacy', () => {
    const nodeFs = require('node:fs');
    const { fileURLToPath: toPath, pathToFileURL: toUrl } = require('node:url');
    return {
        documentDirectory: `${toUrl(mockRoot).href}/`,
        getInfoAsync: async (uri) => {
            const p = toPath(uri);
            return nodeFs.existsSync(p) ? { exists: true, size: nodeFs.statSync(p).size } : { exists: false };
        },
        makeDirectoryAsync: async (uri, { intermediates }) => void nodeFs.mkdirSync(toPath(uri), { recursive: intermediates }),
        readDirectoryAsync: async (uri) => nodeFs.readdirSync(toPath(uri)),
        copyAsync: async ({ from, to }) => nodeFs.copyFileSync(toPath(from), toPath(to)),
        moveAsync: async ({ from, to }) => nodeFs.renameSync(toPath(from), toPath(to)),
        deleteAsync: async (uri, { idempotent }) => nodeFs.rmSync(toPath(uri), { force: idempotent }),
    };
});

const { dayPhotoFiles, DAY_PHOTOS_FOLDER } = require('./dayPhotoFiles');
const { createDayPhotosStore } = require('./dayPhotosStorage');

afterAll(() => fs.rmSync(mockRoot, { recursive: true, force: true }));

it('keeps a day\'s photo as a file under Documents/day-photos, through replace, reopen and remove', async () => {
    const picked = path.join(mockRoot, 'picked.jpg');
    fs.writeFileSync(picked, 'first');
    let now = 1000;
    const open = () => createDayPhotosStore({ files: dayPhotoFiles, now: () => now });

    // A phone that never had a photo has no folder yet.
    expect(await open().getDaysWithPhotos()).toEqual([]);

    const store = open();
    const saved = await store.setDayPhotoFromFile('2026-03-01', pathToFileURL(picked).href);
    const folder = path.join(mockRoot, DAY_PHOTOS_FOLDER);
    expect(fileURLToPath(saved.uri)).toBe(path.join(folder, '2026-03-01.1000.jpg'));
    expect(fs.readFileSync(fileURLToPath(saved.uri), 'utf8')).toBe('first');

    fs.writeFileSync(picked, 'second');
    now = 2000;
    const replaced = await store.setDayPhotoFromFile('2026-03-01', pathToFileURL(picked).href);
    expect(fs.readdirSync(folder)).toEqual(['2026-03-01.2000.jpg']);
    expect(await open().getDayPhoto('2026-03-01')).toEqual(replaced);

    await store.removeDayPhoto('2026-03-01');
    await store.removeDayPhoto('2026-03-01');
    expect(fs.readdirSync(folder)).toEqual([]);
});

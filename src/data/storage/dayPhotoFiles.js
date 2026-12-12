/**
 * @fileoverview The folder day photos live in, `Documents/day-photos/`, through expo-file-system.
 * The app's Documents folder is in iPhone backups and is removed with the app. Nothing here reaches
 * the network. `createMemoryDayPhotoFiles` in `dayPhotosStorage.js` is the same contract in memory.
 * @module data/storage/dayPhotoFiles
 */
import * as FileSystem from 'expo-file-system/legacy';

export const DAY_PHOTOS_FOLDER = 'day-photos';

const folder = () => {
    if (!FileSystem.documentDirectory)
        throw new Error('This device gives the app no Documents folder.');
    return `${FileSystem.documentDirectory}${DAY_PHOTOS_FOLDER}/`;
};

export const dayPhotoFiles = {
    uriFor: (name) => `${folder()}${name}`,
    ensureDir: () => FileSystem.makeDirectoryAsync(folder(), { intermediates: true }),
    /** The folder's file names, or none when it was never made. */
    async list() {
        const info = await FileSystem.getInfoAsync(folder());
        return info.exists ? FileSystem.readDirectoryAsync(folder()) : [];
    },
    copyIn: (sourceUri, name) => FileSystem.copyAsync({ from: sourceUri, to: `${folder()}${name}` }),
    async size(name) {
        const info = await FileSystem.getInfoAsync(`${folder()}${name}`);
        return info.exists ? (info.size ?? 0) : 0;
    },
    move: (from, to) => FileSystem.moveAsync({ from: `${folder()}${from}`, to: `${folder()}${to}` }),
    remove: (name) => FileSystem.deleteAsync(`${folder()}${name}`, { idempotent: true }),
};

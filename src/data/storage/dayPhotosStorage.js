/**
 * @fileoverview One photo per calendar day, kept on this phone only (`docs/DECISIONS.md` § 24).
 *
 * The files are the store: `Documents/day-photos/<YYYY-MM-DD>.<stamp>.jpg`. A day's photo is its file
 * with the highest stamp. Nothing here is queued for sync, exported, or sent anywhere, and no sync
 * merge reads it, so a pull or a sign-out cannot remove a photo.
 *
 * A new photo is copied to a `.part` name, checked, renamed, and only then is the day's older file
 * removed. A kill at any point leaves either the old photo or the new one, and the next load sweeps
 * what was left over.
 * @module data/storage/dayPhotosStorage
 */
import { isValidLocalCalendarDayKey } from '../../lib/utils/date';
import { createSerialEnqueue } from '../../lib/utils/serialAsyncQueue';
import { wallClockMs } from '../../lib/utils/wallClock';
import { logger } from '../../security';
import { dayPhotoFiles } from './dayPhotoFiles';

const PHOTO_NAME = /^(\d{4}-\d{2}-\d{2})\.(\d{1,15})\.jpg$/;
const PART_NAME = /^\d{4}-\d{2}-\d{2}\.\d{1,15}\.jpg\.part$/;

/** `{ date, stamp }` for a day photo's file name, or null for any other file. */
export function parseDayPhotoName(name) {
    const match = PHOTO_NAME.exec(name);
    if (!match || !isValidLocalCalendarDayKey(match[1]))
        return null;
    return { date: match[1], stamp: Number(match[2]) };
}

/**
 * @param {{ files: object, now: () => number }} deps `files` is the folder (see `dayPhotoFiles.js`);
 * `now` names new files and orders nothing a sync merges.
 */
export function createDayPhotosStore({ files, now }) {
    /** date → the stamp of the file shown for it. Loaded once from the folder. */
    let index = null;
    let loading = null;
    const serial = createSerialEnqueue();
    const nameOf = (date, stamp) => `${date}.${stamp}.jpg`;
    const photoOf = (date, stamp) => ({ date, uri: files.uriFor(nameOf(date, stamp)) });

    async function removeQuietly(name) {
        try {
            await files.remove(name);
        }
        catch (error) {
            // The next load sweeps it: an older stamp for the day, or a `.part`.
            logger.warn('dayPhotos.leftover', { errorName: error?.name ?? 'Error' });
        }
    }

    async function load() {
        const next = new Map();
        const leftovers = [];
        for (const name of await files.list()) {
            if (PART_NAME.test(name)) {
                leftovers.push(name);
                continue;
            }
            const parsed = parseDayPhotoName(name);
            if (!parsed)
                continue;
            const held = next.get(parsed.date);
            if (held === undefined || parsed.stamp > held) {
                if (held !== undefined)
                    leftovers.push(nameOf(parsed.date, held));
                next.set(parsed.date, parsed.stamp);
            }
            else {
                leftovers.push(name);
            }
        }
        for (const name of leftovers)
            await removeQuietly(name);
        return next;
    }

    function ready() {
        if (index)
            return Promise.resolve(index);
        loading ??= load().then((loaded) => {
            index = loaded;
            return loaded;
        }).finally(() => {
            loading = null;
        });
        return loading;
    }

    return {
        /** The day's photo as `{ date, uri }`, or null. */
        async getDayPhoto(date) {
            if (!isValidLocalCalendarDayKey(date))
                return null;
            const stamp = (await ready()).get(date);
            return stamp === undefined ? null : photoOf(date, stamp);
        },
        /** Every day that has a photo, oldest first. */
        async getDaysWithPhotos() {
            return [...(await ready()).keys()].sort();
        },
        /** Copies the file at `sourceUri` in as the day's photo, replacing the one it had. */
        setDayPhotoFromFile(date, sourceUri) {
            if (!isValidLocalCalendarDayKey(date))
                return Promise.reject(new Error('A photo needs a local calendar day (YYYY-MM-DD).'));
            if (typeof sourceUri !== 'string' || sourceUri.length === 0)
                return Promise.reject(new Error('A photo needs the picked file.'));
            return serial(async () => {
                const held = await ready();
                const before = held.get(date);
                // Later than the file it replaces even when the clock went back, so the newest file is the day's.
                const stamp = Math.max(Math.floor(now()), (before ?? -1) + 1);
                const name = nameOf(date, stamp);
                const part = `${name}.part`;
                await files.ensureDir();
                try {
                    await files.copyIn(sourceUri, part);
                    if (!((await files.size(part)) > 0))
                        throw new Error('The picked photo is empty.');
                    await files.move(part, name);
                }
                catch (error) {
                    await removeQuietly(part);
                    throw error;
                }
                held.set(date, stamp);
                if (before !== undefined)
                    await removeQuietly(nameOf(date, before));
                return photoOf(date, stamp);
            });
        },
        /** Removes the day's photo. A day without one is left as it is. */
        removeDayPhoto(date) {
            if (!isValidLocalCalendarDayKey(date))
                return Promise.resolve();
            return serial(async () => {
                const held = await ready();
                const stamp = held.get(date);
                if (stamp === undefined)
                    return;
                await files.remove(nameOf(date, stamp));
                held.delete(date);
            });
        },
        /** Removes every day's photo, for Clear All Data. Other files in the folder stay. */
        clearAllDayPhotos() {
            return serial(async () => {
                index = null;
                for (const name of await files.list()) {
                    if (PART_NAME.test(name) || parseDayPhotoName(name))
                        await files.remove(name);
                }
                index = new Map();
            });
        },
    };
}

/** The folder in memory, for tests: the same contract as `dayPhotoFiles`, with failures to order. */
export function createMemoryDayPhotoFiles() {
    const held = new Map();
    const sources = new Map();
    const failing = new Map();
    const step = (op) => {
        if (failing.get(op) > 0) {
            failing.set(op, failing.get(op) - 1);
            throw new Error(`${op} failed`);
        }
    };
    return {
        sources,
        names: () => [...held.keys()].sort(),
        read: (name) => held.get(name),
        write: (name, bytes) => held.set(name, bytes),
        failNext: (op) => failing.set(op, (failing.get(op) ?? 0) + 1),
        uriFor: (name) => `memory://day-photos/${name}`,
        ensureDir: async () => step('ensureDir'),
        list: async () => {
            step('list');
            return [...held.keys()];
        },
        copyIn: async (sourceUri, name) => {
            step('copyIn');
            if (!sources.has(sourceUri))
                throw new Error('no file at the picked address');
            held.set(name, sources.get(sourceUri));
        },
        size: async (name) => (held.get(name) ?? '').length,
        move: async (from, to) => {
            step('move');
            held.set(to, held.get(from));
            held.delete(from);
        },
        remove: async (name) => {
            step('remove');
            held.delete(name);
        },
    };
}

const store = createDayPhotosStore({ files: dayPhotoFiles, now: wallClockMs });
export const { getDayPhoto, getDaysWithPhotos, setDayPhotoFromFile, removeDayPhoto, clearAllDayPhotos } = store;

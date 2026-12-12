import { createDayPhotosStore, createMemoryDayPhotoFiles } from './dayPhotosStorage';

const DAY = '2026-03-01';
const OTHER = '2026-03-02';

function setup({ files = createMemoryDayPhotoFiles(), start = 1000 } = {}) {
    let now = start;
    files.sources.set('file:///picked/a.jpg', 'AAAA');
    files.sources.set('file:///picked/b.jpg', 'BBBBBB');
    files.sources.set('file:///picked/empty.jpg', '');
    const store = createDayPhotosStore({ files, now: () => now });
    return {
        files,
        store,
        setNow: (value) => {
            now = value;
        },
        /** A phone opened again: the same files, nothing in memory. */
        relaunch: () => createDayPhotosStore({ files, now: () => now }),
    };
}

describe('a day\'s photo', () => {
    it('is the copy the phone keeps, not the picked file', async () => {
        const { store, files } = setup();
        expect(await store.getDayPhoto(DAY)).toBeNull();
        const saved = await store.setDayPhotoFromFile(DAY, 'file:///picked/a.jpg');
        expect(saved).toEqual({ date: DAY, uri: `memory://day-photos/${DAY}.1000.jpg` });
        expect(await store.getDayPhoto(DAY)).toEqual(saved);
        expect(files.read(`${DAY}.1000.jpg`)).toBe('AAAA');
        files.sources.delete('file:///picked/a.jpg');
        expect(files.read(`${DAY}.1000.jpg`)).toBe('AAAA');
    });

    it('is still there after the app is opened again', async () => {
        const { store, relaunch } = setup();
        const saved = await store.setDayPhotoFromFile(DAY, 'file:///picked/a.jpg');
        const reopened = relaunch();
        expect(await reopened.getDayPhoto(DAY)).toEqual(saved);
        expect(await reopened.getDaysWithPhotos()).toEqual([DAY]);
    });

    it('is replaced by a new one, at a new address, and the old file goes', async () => {
        const { store, files, setNow } = setup();
        const first = await store.setDayPhotoFromFile(DAY, 'file:///picked/a.jpg');
        setNow(2000);
        const second = await store.setDayPhotoFromFile(DAY, 'file:///picked/b.jpg');
        expect(second.uri).not.toBe(first.uri);
        expect(await store.getDayPhoto(DAY)).toEqual(second);
        expect(files.names()).toEqual([`${DAY}.2000.jpg`]);
        expect(files.read(`${DAY}.2000.jpg`)).toBe('BBBBBB');
    });

    it('gets a later name even when the phone\'s clock went back', async () => {
        const { store, files, setNow } = setup({ start: 5000 });
        await store.setDayPhotoFromFile(DAY, 'file:///picked/a.jpg');
        setNow(10);
        const second = await store.setDayPhotoFromFile(DAY, 'file:///picked/b.jpg');
        expect(second.uri).toBe(`memory://day-photos/${DAY}.5001.jpg`);
        expect(files.names()).toEqual([`${DAY}.5001.jpg`]);
    });

    it('is removed without touching another day\'s', async () => {
        const { store, files } = setup();
        await store.setDayPhotoFromFile(DAY, 'file:///picked/a.jpg');
        await store.setDayPhotoFromFile(OTHER, 'file:///picked/b.jpg');
        await store.removeDayPhoto(DAY);
        expect(await store.getDayPhoto(DAY)).toBeNull();
        expect(await store.getDaysWithPhotos()).toEqual([OTHER]);
        expect(files.names()).toEqual([`${OTHER}.1000.jpg`]);
        await expect(store.removeDayPhoto(DAY)).resolves.toBeUndefined();
    });

    it('all go when everything is cleared', async () => {
        const { store, files, relaunch } = setup();
        await store.setDayPhotoFromFile(DAY, 'file:///picked/a.jpg');
        await store.setDayPhotoFromFile(OTHER, 'file:///picked/b.jpg');
        await store.clearAllDayPhotos();
        expect(files.names()).toEqual([]);
        expect(await store.getDaysWithPhotos()).toEqual([]);
        expect(await relaunch().getDayPhoto(DAY)).toBeNull();
    });

    it('clearing everything leaves files that are not day photos', async () => {
        const { store, files } = setup();
        await store.setDayPhotoFromFile(DAY, 'file:///picked/a.jpg');
        files.write('notes.txt', 'x');
        files.write(`${OTHER}.3.jpg.part`, 'x');
        await store.clearAllDayPhotos();
        expect(files.names()).toEqual(['notes.txt']);
    });
});

describe('what it refuses', () => {
    it('a day key that is not a local calendar day', async () => {
        const { store, files } = setup();
        for (const bad of ['2026-3-1', '2026-02-30', '../2026-03-01', '', null, '2026-03-01T00:00:00Z'])
            await expect(store.setDayPhotoFromFile(bad, 'file:///picked/a.jpg')).rejects.toThrow('day');
        expect(await store.getDayPhoto('../x')).toBeNull();
        expect(files.names()).toEqual([]);
    });

    it('an empty or missing picked file, keeping the photo the day had', async () => {
        const { store, files, setNow } = setup();
        const first = await store.setDayPhotoFromFile(DAY, 'file:///picked/a.jpg');
        setNow(2000);
        await expect(store.setDayPhotoFromFile(DAY, 'file:///picked/empty.jpg')).rejects.toThrow('empty');
        await expect(store.setDayPhotoFromFile(DAY, 'file:///picked/gone.jpg')).rejects.toThrow();
        expect(await store.getDayPhoto(DAY)).toEqual(first);
        expect(files.names()).toEqual([`${DAY}.1000.jpg`]);
    });
});

describe('a write that stops partway', () => {
    it('a failed copy keeps the photo the day had and leaves nothing half-written', async () => {
        const { store, files, setNow } = setup();
        const first = await store.setDayPhotoFromFile(DAY, 'file:///picked/a.jpg');
        setNow(2000);
        files.failNext('copyIn');
        await expect(store.setDayPhotoFromFile(DAY, 'file:///picked/b.jpg')).rejects.toThrow('copyIn');
        expect(await store.getDayPhoto(DAY)).toEqual(first);
        expect(files.names()).toEqual([`${DAY}.1000.jpg`]);
    });

    it('an app killed during the copy shows the old photo when opened again, and the half file is swept', async () => {
        const { store, files, relaunch } = setup();
        const first = await store.setDayPhotoFromFile(DAY, 'file:///picked/a.jpg');
        // What a kill between the copy and the rename leaves behind.
        files.write(`${DAY}.2000.jpg.part`, 'BBB');
        const reopened = relaunch();
        expect(await reopened.getDayPhoto(DAY)).toEqual(first);
        expect(files.names()).toEqual([`${DAY}.1000.jpg`]);
    });

    it('an app killed before the old photo was removed shows the new one, and the old file is swept', async () => {
        const { files, relaunch } = setup();
        files.write(`${DAY}.1000.jpg`, 'AAAA');
        files.write(`${DAY}.2000.jpg`, 'BBBBBB');
        const reopened = relaunch();
        expect(await reopened.getDayPhoto(DAY)).toEqual({ date: DAY, uri: `memory://day-photos/${DAY}.2000.jpg` });
        expect(files.names()).toEqual([`${DAY}.2000.jpg`]);
    });

    it('a failed removal of the old file still shows the new photo', async () => {
        const { store, files, setNow } = setup();
        await store.setDayPhotoFromFile(DAY, 'file:///picked/a.jpg');
        setNow(2000);
        files.failNext('remove');
        const second = await store.setDayPhotoFromFile(DAY, 'file:///picked/b.jpg');
        expect(await store.getDayPhoto(DAY)).toEqual(second);
    });

    it('files that are not day photos are left alone and never shown', async () => {
        const { files, relaunch } = setup();
        files.write('notes.txt', 'x');
        files.write('2026-02-30.1.jpg', 'x');
        files.write(`${DAY}.jpg`, 'x');
        const reopened = relaunch();
        expect(await reopened.getDaysWithPhotos()).toEqual([]);
        expect(files.names()).toEqual(['2026-02-30.1.jpg', `${DAY}.jpg`, 'notes.txt']);
    });
});

describe('changes made at once', () => {
    it('two photos picked for one day end with the later one, and one file', async () => {
        const { store, files } = setup();
        const [, second] = await Promise.all([
            store.setDayPhotoFromFile(DAY, 'file:///picked/a.jpg'),
            store.setDayPhotoFromFile(DAY, 'file:///picked/b.jpg'),
        ]);
        expect(await store.getDayPhoto(DAY)).toEqual(second);
        expect(files.names()).toHaveLength(1);
        expect(files.read(files.names()[0])).toBe('BBBBBB');
    });

    it('a read that starts while the first load runs sees the same photos', async () => {
        const { store, relaunch } = setup();
        const saved = await store.setDayPhotoFromFile(DAY, 'file:///picked/a.jpg');
        const reopened = relaunch();
        const [a, b] = await Promise.all([reopened.getDayPhoto(DAY), reopened.getDaysWithPhotos()]);
        expect(a).toEqual(saved);
        expect(b).toEqual([DAY]);
    });

    it('a failed first load is tried again', async () => {
        const { store, files, relaunch } = setup();
        const saved = await store.setDayPhotoFromFile(DAY, 'file:///picked/a.jpg');
        const reopened = relaunch();
        files.failNext('list');
        await expect(reopened.getDayPhoto(DAY)).rejects.toThrow('list');
        expect(await reopened.getDayPhoto(DAY)).toEqual(saved);
    });
});

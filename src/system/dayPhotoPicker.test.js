import { DAY_PHOTO_MAX_EDGE, createDayPhotoPicker, sizeWithin } from './dayPhotoPicker';

function harness({ result, saveFails = false } = {}) {
    const calls = [];
    const picker = {
        launchImageLibraryAsync: jest.fn(async (options) => {
            calls.push(['pick', options]);
            return result;
        }),
    };
    const released = [];
    const context = {
        release: () => released.push('context'),
        resize: (size) => {
            calls.push(['resize', size]);
            return context;
        },
        renderAsync: async () => ({
            release: () => released.push('image'),
            saveAsync: async (options) => {
                calls.push(['save', options]);
                if (saveFails)
                    throw new Error('no space');
                return { uri: 'file:///cache/out.jpg', width: 10, height: 10 };
            },
        }),
    };
    const manipulator = {
        manipulate: (uri) => {
            calls.push(['open', uri]);
            return context;
        },
    };
    return { calls, released, pick: createDayPhotoPicker({ picker, manipulator, jpeg: 'jpeg' }) };
}

const asset = (width, height) => ({ canceled: false, assets: [{ uri: 'file:///cache/picked.heic', width, height }] });

describe('sizeWithin', () => {
    it('shrinks the long edge to the limit and leaves the other to keep the shape', () => {
        expect(sizeWithin(4032, 3024, 2048)).toEqual({ width: 2048 });
        expect(sizeWithin(3024, 4032, 2048)).toEqual({ height: 2048 });
        expect(sizeWithin(5000, 5000, 2048)).toEqual({ width: 2048 });
    });

    it('never enlarges, and leaves a photo of unknown size alone', () => {
        expect(sizeWithin(2048, 1000, 2048)).toBeNull();
        expect(sizeWithin(800, 600, 2048)).toBeNull();
        expect(sizeWithin(0, 0, 2048)).toBeNull();
        expect(sizeWithin(undefined, 3000, 2048)).toBeNull();
    });
});

describe('picking a day photo', () => {
    it('asks the system picker for one image, with no editing, location data or raw bytes', async () => {
        const { calls, pick } = harness({ result: asset(4032, 3024) });
        await pick();
        expect(calls[0]).toEqual(['pick', { mediaTypes: ['images'], allowsMultipleSelection: false, allowsEditing: false, exif: false, base64: false }]);
    });

    it('returns a smaller JPEG copy of a large photo', async () => {
        const { calls, pick } = harness({ result: asset(4032, 3024) });
        expect(await pick()).toEqual({ uri: 'file:///cache/out.jpg' });
        expect(calls.slice(1)).toEqual([
            ['open', 'file:///cache/picked.heic'],
            ['resize', { width: DAY_PHOTO_MAX_EDGE }],
            ['save', { compress: 0.8, format: 'jpeg' }],
        ]);
    });

    it('still re-encodes a small photo, so the kept copy is a JPEG without the original\'s metadata', async () => {
        const { calls, pick } = harness({ result: asset(800, 600) });
        expect(await pick()).toEqual({ uri: 'file:///cache/out.jpg' });
        expect(calls.map(([step]) => step)).toEqual(['pick', 'open', 'save']);
    });

    it('is null when the person cancels or nothing comes back', async () => {
        expect(await harness({ result: { canceled: true, assets: null } }).pick()).toBeNull();
        expect(await harness({ result: { canceled: false, assets: [] } }).pick()).toBeNull();
        expect(await harness({ result: { canceled: false, assets: [{ uri: '' }] } }).pick()).toBeNull();
    });

    it('passes a failed save on, so the caller can say so, and frees the decoded photo either way', async () => {
        const failed = harness({ result: asset(800, 600), saveFails: true });
        await expect(failed.pick()).rejects.toThrow('no space');
        expect(failed.released).toEqual(['image', 'context']);
        const ok = harness({ result: asset(800, 600) });
        await ok.pick();
        expect(ok.released).toEqual(['image', 'context']);
    });
});

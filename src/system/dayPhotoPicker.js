/**
 * @fileoverview Picks one photo for a day with the system photo picker and returns a smaller JPEG copy.
 *
 * On iOS this is PHPickerViewController (expo-image-picker's library path with `allowsEditing` off;
 * `ImagePickerModule.swift`, ~58.0.10). It runs outside the app: Kairo asks for no photo permission
 * and receives only the photo the person picks. The copy is re-encoded from pixels
 * (expo-image-manipulator saves with `UIImage.jpegData`), so the original file and its metadata are
 * not what Kairo keeps. Nothing here reaches the network (decision 24).
 * @module system/dayPhotoPicker
 */
import * as ImagePicker from 'expo-image-picker';
import { ImageManipulator, SaveFormat } from 'expo-image-manipulator';

/** Long edge of the kept copy, in pixels. About 0.5 MB a photo at the quality below. */
export const DAY_PHOTO_MAX_EDGE = 2048;
const DAY_PHOTO_QUALITY = 0.8;

/** The resize that brings the long edge down to `maxEdge`, or null when none is needed or the size is unknown. */
export function sizeWithin(width, height, maxEdge) {
    if (!(width > 0) || !(height > 0) || Math.max(width, height) <= maxEdge)
        return null;
    return width >= height ? { width: maxEdge } : { height: maxEdge };
}

export function createDayPhotoPicker({ picker, manipulator, jpeg }) {
    /** @returns {Promise<{ uri: string } | null>} null when the person picked nothing. */
    return async function pickDayPhoto() {
        const result = await picker.launchImageLibraryAsync({
            mediaTypes: ['images'],
            allowsMultipleSelection: false,
            allowsEditing: false,
            exif: false,
            base64: false,
        });
        const asset = result?.canceled ? null : result?.assets?.[0];
        if (!asset?.uri)
            return null;
        // Both hold the decoded photo in native memory until released: tens of megabytes at full size.
        const context = manipulator.manipulate(asset.uri);
        let image = null;
        try {
            const resize = sizeWithin(asset.width, asset.height, DAY_PHOTO_MAX_EDGE);
            if (resize)
                context.resize(resize);
            image = await context.renderAsync();
            const saved = await image.saveAsync({ compress: DAY_PHOTO_QUALITY, format: jpeg });
            return { uri: saved.uri };
        }
        finally {
            image?.release();
            context.release();
        }
    };
}

export const pickDayPhoto = createDayPhotoPicker({ picker: ImagePicker, manipulator: ImageManipulator, jpeg: SaveFormat.JPEG });

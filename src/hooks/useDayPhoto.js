/**
 * @fileoverview A day's photo for the day editors: load it, pick one, remove it (decision 24).
 * The photo saves when it is picked, as its own change. It is not part of the mood editor's Save.
 * @module hooks/useDayPhoto
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { getDayPhoto, removeDayPhoto, setDayPhotoFromFile } from '../storage';
import { pickDayPhoto } from '../system/dayPhotoPicker';
import { logger } from '../security';

/** Every mounted editor for a day hears when its photo changes: Today stays mounted under a sheet. */
const listeners = new Set();
function tellEditors(date) {
    for (const listener of listeners)
        listener(date);
}

const LOADING = { status: 'loading', photo: null };
const shown = (photo) => (photo ? { status: 'shown', photo } : { status: 'none', photo: null });

/**
 * @returns {{ status: 'loading' | 'none' | 'shown' | 'saving', photo: { date: string, uri: string } | null,
 *   choose: () => Promise<'saved' | 'cancelled' | 'failed'>, remove: () => Promise<'removed' | 'failed'> }}
 */
export function useDayPhoto(date) {
    const [state, setState] = useState(LOADING);
    const dateRef = useRef(date);
    dateRef.current = date;
    const mountedRef = useRef(true);
    useEffect(() => {
        mountedRef.current = true;
        return () => {
            mountedRef.current = false;
        };
    }, []);
    const load = useCallback(async (day) => {
        let photo = null;
        try {
            photo = await getDayPhoto(day);
        }
        catch (error) {
            logger.warn('dayPhoto.load.failed', { errorName: error?.name ?? 'Error' });
        }
        if (mountedRef.current && dateRef.current === day)
            setState(shown(photo));
    }, []);
    useEffect(() => {
        setState(LOADING);
        void load(date);
        const listener = (changed) => {
            if (changed === date)
                void load(date);
        };
        listeners.add(listener);
        return () => {
            listeners.delete(listener);
        };
    }, [date, load]);
    const choose = useCallback(async () => {
        const day = dateRef.current;
        try {
            const picked = await pickDayPhoto();
            if (!picked)
                return 'cancelled';
            if (mountedRef.current && dateRef.current === day)
                setState((held) => ({ status: 'saving', photo: held.photo }));
            await setDayPhotoFromFile(day, picked.uri);
            tellEditors(day);
            return 'saved';
        }
        catch (error) {
            logger.warn('dayPhoto.save.failed', { errorName: error?.name ?? 'Error' });
            // Show what the phone holds: the photo the day had, if any.
            void load(day);
            return 'failed';
        }
    }, [load]);
    const remove = useCallback(async () => {
        const day = dateRef.current;
        try {
            await removeDayPhoto(day);
            tellEditors(day);
            return 'removed';
        }
        catch (error) {
            logger.warn('dayPhoto.remove.failed', { errorName: error?.name ?? 'Error' });
            void load(day);
            return 'failed';
        }
    }, [load]);
    return { status: state.status, photo: state.photo, choose, remove };
}

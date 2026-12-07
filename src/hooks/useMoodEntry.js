/**
 * @fileoverview Hook for managing a single mood entry
 * @module hooks/useMoodEntry
 */
import { useState, useCallback, useEffect, useRef } from 'react';
import { getEntry, peekEntryFromSessionCache, upsertEntry, createEntry } from '../storage/entries';
import { primeAppStorage } from '../storage/prime';
import { getToday, isLatestRequest, nextRequestId } from '../utils';
import { logger } from '../security';
import { useReloadAfterPull } from './useReloadAfterPull';
function applyEntrySnapshot(entry, setMood, setNote, setIsExisting, baseRef, touchedRef) {
    const nextMood = entry?.mood ?? null;
    const nextNote = entry?.note ?? '';
    const nextExisting = !!entry;
    baseRef.current = { mood: nextMood, note: nextNote };
    touchedRef.current = false;
    setMood((prev) => (prev === nextMood ? prev : nextMood));
    setNote((prev) => (prev === nextNote ? prev : nextNote));
    setIsExisting((prev) => (prev === nextExisting ? prev : nextExisting));
}
/**
 * Hook for managing mood entry state and persistence
 */
export function useMoodEntry(options = {}) {
    const { date = getToday(), onSaveSuccess, onSaveError } = options;
    /** Keep latest callbacks without changing `save` identity every parent render (Today tab perf). */
    const onSaveSuccessRef = useRef(onSaveSuccess);
    const onSaveErrorRef = useRef(onSaveError);
    onSaveSuccessRef.current = onSaveSuccess;
    onSaveErrorRef.current = onSaveError;
    const mountedRef = useRef(true);
    const loadReqIdRef = useRef(0);
    const saveReqIdRef = useRef(0);
    const [mood, setMood] = useState(null);
    const [note, setNote] = useState('');
    const [isExisting, setIsExisting] = useState(false);
    /** The grade and note this editor last loaded or saved: a save changes each only if it differs (rows 54, 64). */
    const baseRef = useRef({ mood: null, note: '' });
    /** The person changed the grade or note since the last load or save, so a pull leaves the editor alone (row 67). */
    const touchedRef = useRef(false);
    /** Saves not yet written. A pull's merge holds the entries lock, so a save can land after the pull does. */
    const savesWritingRef = useRef(0);
    const editMood = useCallback((next) => {
        touchedRef.current = true;
        setMood(next);
    }, []);
    const editNote = useCallback((next) => {
        touchedRef.current = true;
        setNote(next);
    }, []);
    useEffect(() => {
        mountedRef.current = true;
        return () => {
            mountedRef.current = false;
        };
    }, []);
    const load = useCallback(async () => {
        const reqId = nextRequestId(loadReqIdRef);
        try {
            let peeked = peekEntryFromSessionCache(date);
            if (peeked === undefined) {
                await primeAppStorage();
                peeked = peekEntryFromSessionCache(date);
            }
            const entry = peeked !== undefined ? peeked : await getEntry(date);
            if (!mountedRef.current || !isLatestRequest(loadReqIdRef, reqId))
                return;
            applyEntrySnapshot(entry, setMood, setNote, setIsExisting, baseRef, touchedRef);
        }
        catch {
            logger.warn('today.loadEntry.failed', { dateKey: date });
        }
    }, [date]);
    // Row 67: a pull that lands while Today is open shows the other phone's grade and note, unless the
    // person has started changing them here. Their save then applies against the grade and note they
    // opened with (rows 54, 64).
    useReloadAfterPull(useCallback(async () => {
        const editing = () => touchedRef.current || savesWritingRef.current > 0;
        if (editing())
            return;
        const reqId = nextRequestId(loadReqIdRef);
        try {
            const peeked = peekEntryFromSessionCache(date);
            const entry = peeked !== undefined ? peeked : await getEntry(date);
            if (!mountedRef.current || !isLatestRequest(loadReqIdRef, reqId) || editing())
                return;
            applyEntrySnapshot(entry, setMood, setNote, setIsExisting, baseRef, touchedRef);
        }
        catch {
            logger.warn('today.loadEntry.failed', { dateKey: date });
        }
    }, [date]));
    useEffect(() => {
        nextRequestId(loadReqIdRef);
        const peeked = peekEntryFromSessionCache(date);
        if (peeked !== undefined) {
            applyEntrySnapshot(peeked, setMood, setNote, setIsExisting, baseRef, touchedRef);
            return;
        }
        void load();
    }, [date, load]);
    const save = useCallback(async () => {
        if (!mood)
            return false;
        const reqId = nextRequestId(saveReqIdRef);
        const entry = createEntry(date, mood, note);
        const { mood: baseMood, note: baseNote } = baseRef.current;
        baseRef.current = { mood, note };
        touchedRef.current = false;
        // Optimistic UI: haptics + “Saved” immediately; disk write continues async.
        setIsExisting(true);
        onSaveSuccessRef.current?.();
        savesWritingRef.current += 1;
        void upsertEntry({ ...entry, baseMood, baseNote })
            .catch((error) => {
            if (mountedRef.current && isLatestRequest(saveReqIdRef, reqId)) {
                onSaveErrorRef.current?.(error);
            }
        })
            .finally(() => {
            savesWritingRef.current -= 1;
        });
        return true;
    }, [date, mood, note]);
    const reset = useCallback(() => {
        baseRef.current = { mood: null, note: '' };
        touchedRef.current = false;
        setMood(null);
        setNote('');
        setIsExisting(false);
    }, []);
    return {
        mood,
        note,
        isExisting,
        setMood: editMood,
        setNote: editNote,
        load,
        save,
        reset,
    };
}

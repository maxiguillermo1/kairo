/**
 * @fileoverview Hook for managing a single mood entry
 * @module hooks/useMoodEntry
 */
import { useState, useCallback, useEffect, useRef } from 'react';
import { getEntry, peekEntryFromSessionCache, upsertEntry, createEntry } from '../storage/entries';
import { primeAppStorage } from '../storage/prime';
import { getToday, isLatestRequest, nextRequestId } from '../utils';
import { logger } from '../security';
function applyEntrySnapshot(entry, setMood, setNote, setIsExisting, baseNoteRef) {
    const nextMood = entry?.mood ?? null;
    const nextNote = entry?.note ?? '';
    const nextExisting = !!entry;
    baseNoteRef.current = nextNote;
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
    /** The note text this editor last loaded or saved: a save changes the note only if it differs (row 54). */
    const baseNoteRef = useRef('');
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
            applyEntrySnapshot(entry, setMood, setNote, setIsExisting, baseNoteRef);
        }
        catch {
            logger.warn('today.loadEntry.failed', { dateKey: date });
        }
    }, [date]);
    useEffect(() => {
        nextRequestId(loadReqIdRef);
        const peeked = peekEntryFromSessionCache(date);
        if (peeked !== undefined) {
            applyEntrySnapshot(peeked, setMood, setNote, setIsExisting, baseNoteRef);
            return;
        }
        void load();
    }, [date, load]);
    const save = useCallback(async () => {
        if (!mood)
            return false;
        const reqId = nextRequestId(saveReqIdRef);
        const entry = createEntry(date, mood, note);
        const baseNote = baseNoteRef.current;
        baseNoteRef.current = note;
        // Optimistic UI: haptics + “Saved” immediately; disk write continues async.
        setIsExisting(true);
        onSaveSuccessRef.current?.();
        void upsertEntry({ ...entry, baseNote })
            .then(() => {
            if (!mountedRef.current || !isLatestRequest(saveReqIdRef, reqId))
                return;
        })
            .catch((error) => {
            if (mountedRef.current && isLatestRequest(saveReqIdRef, reqId)) {
                onSaveErrorRef.current?.(error);
            }
        });
        return true;
    }, [date, mood, note]);
    const reset = useCallback(() => {
        baseNoteRef.current = '';
        setMood(null);
        setNote('');
        setIsExisting(false);
    }, []);
    return {
        mood,
        note,
        isExisting,
        setMood,
        setNote,
        load,
        save,
        reset,
    };
}

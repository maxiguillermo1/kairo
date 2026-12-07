/**
 * @fileoverview Calendar day selection + quick-edit sheet state and save.
 * @module hooks/useCalendarEntryEdit
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { Alert, AppState } from 'react-native';
import { createEntry, upsertEntry } from '../storage/entries';
import { isValidLocalCalendarDayKey } from '../utils';
import { logger } from '../security';
import { perfProbe } from '../perf';
import { haptics } from '../system/haptics';
import { useCalendarDayPress } from './useCalendarDayPress';
export function useCalendarEntryEdit({ initialSelectedDate, mountedRef, entriesRevisionRef, setEntriesByMonthKey, reduceMotion, onEntriesMutated, }) {
    const [selectedDate, setSelectedDate] = useState(initialSelectedDate);
    const selectedDateRef = useRef(selectedDate);
    selectedDateRef.current = selectedDate;
    const [isEditOpen, setIsEditOpen] = useState(false);
    const [editMood, setEditMood] = useState(null);
    const [editNote, setEditNote] = useState('');
    const [isSaving, setIsSaving] = useState(false);
    const isSavingRef = useRef(false);
    const getEntryReqIdRef = useRef(0);
    /** The grade and note the sheet opened with: its save changes each only if it differs (rows 54, 64). */
    const editBaseRef = useRef({ mood: null, note: '' });
    const closeEdit = useCallback(() => setIsEditOpen(false), []);
    useEffect(() => {
        const sub = AppState.addEventListener('change', (next) => {
            if (next !== 'active')
                return;
            if (!mountedRef.current)
                return;
            if (isSavingRef.current)
                setIsSaving(true);
        });
        return () => sub.remove();
    }, [mountedRef]);
    const handlePressDate = useCalendarDayPress({
        getEntryReqIdRef,
        setSelectedDate,
        setEditMood,
        setEditNote,
        setIsEditOpen,
        baseRef: editBaseRef,
    });
    const handleSave = useCallback(async () => {
        const saveStartMs = perfProbe.enabled ? perfProbe.nowMs() : 0;
        if (perfProbe.enabled)
            perfProbe.setCulpritPhase('CalendarScreen.modalSave');
        if (!isValidLocalCalendarDayKey(selectedDate)) {
            Alert.alert('Error', 'This day could not be saved. Try selecting the day again.');
            return;
        }
        if (!editMood) {
            Alert.alert('Pick a mood', 'Choose a mood before saving.');
            return;
        }
        if (isSavingRef.current)
            return;
        isSavingRef.current = true;
        mountedRef.current && setIsSaving(true);
        const next = createEntry(selectedDate, editMood, editNote);
        mountedRef.current &&
            setEntriesByMonthKey((prev) => {
                const mk = selectedDate.slice(0, 7);
                const monthMap = prev[mk] ?? {};
                entriesRevisionRef.current += 1;
                onEntriesMutated?.();
                return { ...prev, [mk]: { ...monthMap, [selectedDate]: next } };
            });
        if (!reduceMotion)
            haptics.success();
        mountedRef.current && setIsEditOpen(false);
        if (perfProbe.enabled) {
            perfProbe.measureSince('calendar.modalSave.success', saveStartMs, { phase: 'warm', source: 'ui' });
            perfProbe.setCulpritPhase(null);
        }
        void upsertEntry({ ...next, baseMood: editBaseRef.current.mood, baseNote: editBaseRef.current.note })
            .catch(() => {
            if (!reduceMotion)
                haptics.error();
            logger.warn('calendar.save.failed', { dateKey: selectedDate });
            Alert.alert('Error', 'Failed to save. Please try again.');
            if (perfProbe.enabled) {
                perfProbe.measureSince('calendar.modalSave.failed', saveStartMs, { phase: 'warm', source: 'ui' });
            }
        })
            .finally(() => {
            isSavingRef.current = false;
            mountedRef.current && setIsSaving(false);
        });
    }, [editMood, editNote, entriesRevisionRef, mountedRef, onEntriesMutated, reduceMotion, selectedDate, setEntriesByMonthKey]);
    return {
        selectedDate,
        selectedDateRef,
        isEditOpen,
        editMood,
        editNote,
        isSaving,
        setEditMood,
        setEditNote,
        closeEdit,
        handlePressDate,
        handleSave,
    };
}

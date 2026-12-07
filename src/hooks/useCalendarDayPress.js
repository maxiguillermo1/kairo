/**
 * @fileoverview Day tap → async load entry + open editor (latest-tap-wins via req id).
 * @module hooks/useCalendarDayPress
 */
import { useCallback } from 'react';
import { getEntry } from '../storage/entries';
import { formatDateForDisplay, isLatestRequest, nextRequestId, isValidLocalCalendarDayKey } from '../utils';
import { logger } from '../security';
import { perfProbe } from '../perf';
import { announceForAccessibility } from '../system/accessibility';
import { haptics } from '../system/haptics';
/** `baseNoteRef`, when given, keeps the note the sheet opened with, which its save compares against (row 54). */
export function useCalendarDayPress({ getEntryReqIdRef, setSelectedDate, setEditMood, setEditNote, setIsEditOpen, baseNoteRef, }) {
    return useCallback(async (isoDate) => {
        if (!isValidLocalCalendarDayKey(isoDate)) {
            logger.warn('calendar.dayTap.invalidDateKey', { dateKey: isoDate });
            return;
        }
        haptics.select();
        if (perfProbe.enabled)
            perfProbe.breadcrumb('calendar.dayTap');
        const tapStartMs = perfProbe.enabled ? perfProbe.nowMs() : 0;
        if (perfProbe.enabled)
            perfProbe.setCulpritPhase('CalendarScreen.dayTap');
        const reqId = nextRequestId(getEntryReqIdRef);
        setSelectedDate(isoDate);
        announceForAccessibility(`Selected ${formatDateForDisplay(isoDate)}`);
        try {
            const existing = await getEntry(isoDate);
            if (!isLatestRequest(getEntryReqIdRef, reqId))
                return;
            setEditMood(existing?.mood ?? null);
            setEditNote(existing?.note ?? '');
            if (baseNoteRef)
                baseNoteRef.current = existing?.note ?? '';
        }
        catch {
            logger.warn('calendar.getEntry.failed', { dateKey: isoDate });
            if (!isLatestRequest(getEntryReqIdRef, reqId))
                return;
            setEditMood(null);
            setEditNote('');
            if (baseNoteRef)
                baseNoteRef.current = '';
        }
        if (!isLatestRequest(getEntryReqIdRef, reqId))
            return;
        setIsEditOpen(true);
        if (perfProbe.enabled) {
            perfProbe.measureSince('calendar.dayTapToModalOpen', tapStartMs, { phase: 'warm', source: 'ui' });
            perfProbe.setCulpritPhase(null);
        }
    }, [baseNoteRef, getEntryReqIdRef, setEditMood, setEditNote, setIsEditOpen, setSelectedDate]);
}

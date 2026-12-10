/**
 * @fileoverview Parse legacy AsyncStorage kairo.entries for SQLite import.
 * @module data/persistence/sqlite/importFromAsyncStorage
 */
import { validateEntriesRecord } from '../../model/entry';
import { wallClockMs } from '../../../lib/utils/wallClock';
/** Lenient parse for one-shot import — drops invalid rows, never throws. */
export function safeParseEntriesForImport(json) {
    if (!json)
        return {};
    try {
        const raw = JSON.parse(json);
        return validateEntriesRecord(raw);
    }
    catch {
        return {};
    }
}
/**
 * DATA_CONTRACT quarantine for the one-shot SQLite import: an unreadable legacy blob is copied to
 * `<key>.corrupt.<timestamp>` before the domain is imported empty, so the raw data stays recoverable.
 */
export async function quarantineUnreadableLegacyBlob(store, key, raw) {
    if (typeof raw !== 'string' || raw.length === 0)
        return;
    try {
        const parsed = JSON.parse(raw);
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed))
            return;
    }
    catch {
        /* unreadable: quarantine below */
    }
    await store.setItem(`${key}.corrupt.${wallClockMs()}`, raw);
}

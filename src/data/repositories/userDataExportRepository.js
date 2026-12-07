/**
 * @fileoverview User-facing export/import (Settings).
 * @module data/repositories/userDataExportRepository
 */
import { applyKairoLocalImportV1 } from '../persistence/localExport/applyKairoLocalImport';
import { buildKairoUserExportJson, buildKairoUserExportV1 } from '../persistence/localExport/buildUserExport';
import { parseKairoLocalExportJson } from '../persistence/localExport/kairoLocalExport';
import { clearSyncCursors } from '../../cloud/sync/syncCursors';
export async function exportUserDataJson() {
    return buildKairoUserExportJson();
}
export async function validateUserDataImportJson(json) {
    return parseKairoLocalExportJson(json);
}
export async function importUserDataFromJson(json) {
    const parsed = parseKairoLocalExportJson(json);
    if (!parsed.ok) {
        throw new Error(`Invalid Kairo export (${parsed.errors.join(', ')})`);
    }
    await applyKairoLocalImportV1(parsed.value);
    // Gate 8: an import replaces local data without telling sync, so the next pull reads everything.
    await clearSyncCursors();
}
export { buildKairoUserExportV1 };

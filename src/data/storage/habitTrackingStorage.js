/**
 * @fileoverview Which catalog habits appear as chips on Today (separate from per-day completion).
 * @module data/storage/habitTrackingStorage
 *
 * Key: `kairo.trackedHabits`
 * Value: `HabitId[]` — unique, catalog order preserved; empty means no Today chips.
 *
 * Key: `kairo.trackedHabits.syncTimes`
 * Value: `{ [HabitId]: ms }` — when each habit was last switched on or off, here or on another phone,
 * so two phones' switches to different habits both survive a sync (audit row 76). A habit never
 * switched has no time. Written with the list in one `multiSet`.
 */
import { HABIT_IDS, isHabitId } from '../../lib/constants/habitsCatalog';
import { logger } from '../../lib/security/logger';
import { assertLocalPersistenceWritable, ensureLocalPersistenceReady } from '../persistence/bootstrap';
import { notifyTrackedHabitsChanged } from '../sync/syncBridge';
import { nextChangeTime } from '../sync/changeClock';
import { storage } from './asyncStorage';
import { wallClockMs } from '../../lib/utils/wallClock';
const STORAGE_KEY = 'kairo.trackedHabits';
const TIMES_KEY = `${STORAGE_KEY}.syncTimes`;
const CORRUPT_PREFIX = `${STORAGE_KEY}.corrupt.`;
const DEFAULT_TRACKED = [...HABIT_IDS];
/** `{ ids, syncTimes }` as stored, or null before the first read. */
let cache = null;
let loadPromise = null;
let cacheGeneration = 0;
let writeTail = Promise.resolve();
async function withWriteLock(op) {
    const prev = writeTail;
    let release;
    writeTail = new Promise((r) => {
        release = r;
    });
    await prev;
    try {
        return await op();
    }
    finally {
        release();
    }
}
function normalizeTrackedIds(raw) {
    if (!Array.isArray(raw))
        return null;
    const seen = new Set();
    const out = [];
    for (const x of raw) {
        if (typeof x !== 'string' || !isHabitId(x) || seen.has(x))
            continue;
        seen.add(x);
        out.push(x);
    }
    return out;
}
/** Enforce catalog order; drop unknown ids. */
function orderLikeCatalog(ids) {
    const set = new Set(ids);
    return HABIT_IDS.filter((id) => set.has(id));
}
function safeParse(json) {
    if (!json)
        return { ids: [...DEFAULT_TRACKED], corrupt: false };
    try {
        const parsed = JSON.parse(json);
        const normalized = normalizeTrackedIds(parsed);
        if (!normalized)
            return { ids: [...DEFAULT_TRACKED], corrupt: true };
        const ordered = orderLikeCatalog(normalized);
        return { ids: ordered.length > 0 ? ordered : [], corrupt: false };
    }
    catch {
        return { ids: [...DEFAULT_TRACKED], corrupt: true };
    }
}
/** Catalog habits with a valid time, in catalog order; anything else reads as never switched. */
function orderTimes(times) {
    return Object.fromEntries(HABIT_IDS.filter((id) => Number.isFinite(times?.[id]) && times[id] > 0).map((id) => [id, times[id]]));
}
function parseSyncTimes(json) {
    if (!json)
        return {};
    try {
        const parsed = JSON.parse(json);
        return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? orderTimes(parsed) : {};
    }
    catch {
        return {};
    }
}
async function quarantineCorruptValue(rawJson) {
    const ts = wallClockMs();
    try {
        await storage.setItem(`${CORRUPT_PREFIX}${ts}`, rawJson);
    }
    catch (e) {
        logger.warn('storage.trackedHabits.corruptBackup.persistFailed', { error: e });
    }
    // The defaults carry no switch times, so the next pull restores the account's list (row 76).
    try {
        await storage.multiSet([[STORAGE_KEY, JSON.stringify(DEFAULT_TRACKED)], [TIMES_KEY, '{}']]);
    }
    catch (e) {
        logger.error('storage.trackedHabits.corruptReset.failed', { error: e });
    }
}
async function readFromDisk() {
    await ensureLocalPersistenceReady();
    const [[, json], [, timesJson]] = await storage.multiGet([STORAGE_KEY, TIMES_KEY]);
    const parsed = safeParse(json);
    if (parsed.corrupt && typeof json === 'string' && json.length > 0) {
        logger.warn('storage.trackedHabits.corrupt.detected', { action: 'quarantineAndReset' });
        await quarantineCorruptValue(json);
    }
    return { ids: parsed.ids, syncTimes: parsed.corrupt ? {} : parseSyncTimes(timesJson) };
}
const copyState = (state) => ({ ids: [...state.ids], syncTimes: { ...state.syncTimes } });
async function loadState() {
    if (cache)
        return copyState(cache);
    await ensureLocalPersistenceReady();
    if (loadPromise)
        return copyState(await loadPromise);
    const generationAtStart = cacheGeneration;
    loadPromise = readFromDisk().then((next) => {
        if (cacheGeneration === generationAtStart)
            cache = next;
        return next;
    });
    try {
        return copyState(await loadPromise);
    }
    finally {
        loadPromise = null;
    }
}
export async function getTrackedHabitIds() {
    try {
        return (await loadState()).ids;
    }
    catch (e) {
        logger.warn('storage.trackedHabits.load.failed', { error: e });
        return [...DEFAULT_TRACKED];
    }
}
/** The list and when each habit was last switched, for sync (audit row 76). */
export async function getTrackedHabitsForSync() {
    return loadState();
}
async function persistTracked(next, { notify = true } = {}) {
    await ensureLocalPersistenceReady();
    assertLocalPersistenceWritable();
    const state = { ids: orderLikeCatalog(next.ids), syncTimes: orderTimes(next.syncTimes) };
    await storage.multiSet([[STORAGE_KEY, JSON.stringify(state.ids)], [TIMES_KEY, JSON.stringify(state.syncTimes)]]);
    cacheGeneration += 1;
    loadPromise = null;
    cache = copyState(state);
    if (notify)
        notifyTrackedHabitsChanged(copyState(state));
    return state;
}
/** Each habit whose place on the list changes takes the time of this change (audit row 76). */
function switched(current, nextIds, at) {
    const syncTimes = { ...current.syncTimes };
    for (const id of HABIT_IDS) {
        if (current.ids.includes(id) !== nextIds.includes(id))
            syncTimes[id] = at;
    }
    return { ids: nextIds, syncTimes };
}
export async function setTrackedHabitIds(ids) {
    const ordered = orderLikeCatalog(Array.from(new Set(ids)));
    return withWriteLock(async () => {
        try {
            await persistTracked(switched(cache ? copyState(cache) : await readFromDisk(), ordered, nextChangeTime()));
        }
        catch (error) {
            logger.error('storage.trackedHabits.set.failed', { error });
            throw error;
        }
    });
}
/**
 * Tracks or stops tracking one habit, on the list as stored now. A screen sends this one change,
 * never the whole list it loaded, which a pull may have changed since (audit row 66). The switch is
 * the person's choice for the habit as of now, so it takes the time even when the phone already holds
 * it from a pull the screen hadn't shown: an older switch on the other phone, not uploaded yet, can't
 * win over it (row 76). A list that can't be read fails the change rather than replace it.
 * @returns {Promise<string[]>} the list after the change
 */
export async function setHabitTracked(habitId, tracked) {
    if (!isHabitId(habitId))
        throw new Error(`[habitTrackingStorage] Invalid habit id: ${String(habitId)}`);
    return withWriteLock(async () => {
        const current = cache ? copyState(cache) : await readFromDisk();
        const next = orderLikeCatalog(tracked === true ? [...new Set([...current.ids, habitId])] : current.ids.filter((id) => id !== habitId));
        try {
            return (await persistTracked({ ids: next, syncTimes: { ...current.syncTimes, [habitId]: nextChangeTime() } })).ids;
        }
        catch (error) {
            logger.error('storage.trackedHabits.set.failed', { error });
            throw error;
        }
    });
}
/**
 * Sync: `merge` gets the list and its times as stored now, under the write lock, and returns the new
 * ones. Queues nothing for upload, and writes nothing when nothing changed.
 */
export async function mergeTrackedHabitsForSync(merge) {
    return withWriteLock(async () => {
        const current = cache ? copyState(cache) : await readFromDisk();
        const next = merge(copyState(current));
        const ids = orderLikeCatalog(next.ids.filter(isHabitId));
        const syncTimes = orderTimes(next.syncTimes);
        if (JSON.stringify(ids) === JSON.stringify(current.ids) && JSON.stringify(syncTimes) === JSON.stringify(current.syncTimes))
            return current;
        try {
            return await persistTracked({ ids, syncTimes }, { notify: false });
        }
        catch (error) {
            logger.error('storage.trackedHabits.set.failed', { error });
            throw error;
        }
    });
}
/**
 * Sign-in: the account's list wins, as for a device that never switched a habit (§8), so this
 * phone's switch times go before the first pull. The list stays until that pull replaces it.
 */
export async function forgetTrackedHabitTimes() {
    return mergeTrackedHabitsForSync(({ ids }) => ({ ids, syncTimes: {} }));
}
/** Reset to defaults (e.g. after “Clear all data”): a fresh device's list, with no switch times. */
export async function resetTrackedHabitsToDefaults() {
    return withWriteLock(async () => {
        try {
            await persistTracked({ ids: [...DEFAULT_TRACKED], syncTimes: {} });
        }
        catch (error) {
            logger.error('storage.trackedHabits.reset.failed', { error });
            throw error;
        }
    });
}
/** Test helper: drop in-memory caches so AsyncStorage.clear() reflects cold reads. */
export function resetHabitTrackingStorageSessionStateForTests() {
    cache = null;
    loadPromise = null;
    cacheGeneration = 0;
    writeTail = Promise.resolve();
}
/** Sync read from warmed tracked-habits cache. */
export function peekTrackedHabitIdsFromSessionCache() {
    if (!cache)
        return undefined;
    return [...cache.ids];
}
/** Session write generation — stable across tab switches until tracked set mutates. */
export function getHabitTrackingCacheGeneration() {
    return cacheGeneration;
}

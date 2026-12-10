/**
 * @fileoverview Local goals storage.
 * @module data/storage/goalsStorage
 */
import { canonicalizeGoalModel, computeGoalProgress, goalLoggedDayCount } from '../../lib/goals/goalMath';
import { getToday } from '../../lib/utils/date';
import { logger } from '../../lib/security/logger';
import { isValidISODateKey, normalizeNote } from '../model/entry';
import { assertLocalPersistenceWritable, ensureLocalPersistenceReady } from '../persistence/bootstrap';
import { loadGoalsJsonFromDisk, persistGoalsRecordToDisk, quarantineRawGoalsJson, } from './goalsBackend';
import { notifyGoalsChanged } from '../sync/syncBridge';
import { storage } from './asyncStorage';
import { GOAL_PARTS, goalPartTime, MAX_GOAL_HISTORY, newId, normalizeGoal } from '../model/goal';
const STORAGE_KEY = 'kairo.goals';
const CORRUPT_PREFIX = `${STORAGE_KEY}.corrupt.`;
const MIGRATE_BACKUP_PREFIX = `${STORAGE_KEY}.migrate_backup.`;
/** Current persisted **goals record** revision (`GoalsRecord.version`); revision 2 derives `progress.currentValue` from history on load. Not the Kairo app semver. */
export const GOALS_RECORD_VERSION = 2;
const DEFAULT_RECORD = Object.freeze({ version: GOALS_RECORD_VERSION, goalsById: {} });
let cache = null;
let loadPromise = null;
let cacheGeneration = 0;
let writeTail = Promise.resolve();
let summaryCacheRecord = null;
let summaryCache = null;
function cloneGoal(goal) {
    return {
        ...goal,
        reminder: goal.reminder ? { ...goal.reminder, weekdays: [...goal.reminder.weekdays] } : null,
        milestones: goal.milestones.map((m) => ({ ...m })),
        history: goal.history.map((h) => ({ ...h })),
    };
}
function cloneRecord(record) {
    const goalsById = {};
    for (const [id, goal] of Object.entries(record.goalsById))
        goalsById[id] = cloneGoal(goal);
    return { version: record.version, goalsById };
}
function goalSummary(goal, today = getToday()) {
    const { percent, streak, completedToday, loggedDays } = computeGoalProgress(goal, today);
    return {
        id: goal.id,
        title: goal.title,
        type: goal.type,
        status: goal.status,
        category: goal.category,
        accentColor: goal.accentColor,
        percent,
        streak,
        completedToday,
        loggedDays,
        durationDays: goal.durationDays,
        updatedAt: goal.updatedAt,
    };
}
function statusRank(status) {
    return status === 'active' ? 0 : status === 'completed' ? 1 : 2;
}
function summariesForRecord(record) {
    if (summaryCacheRecord === record && summaryCache)
        return summaryCache;
    const summaries = Object.values(record.goalsById)
        .map((goal) => goalSummary(goal))
        .sort((a, b) => statusRank(a.status) - statusRank(b.status) || b.updatedAt - a.updatedAt || a.title.localeCompare(b.title));
    if (record === cache) {
        summaryCacheRecord = record;
        summaryCache = summaries;
    }
    return summaries;
}
function parseRecord(json) {
    if (!json)
        return { record: cloneRecord(DEFAULT_RECORD), corrupt: false, wasMigrated: false };
    try {
        const raw = JSON.parse(json);
        if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
            return { record: cloneRecord(DEFAULT_RECORD), corrupt: true, wasMigrated: false };
        }
        const rawObj = raw;
        const incomingVersion = rawObj.version === GOALS_RECORD_VERSION ? GOALS_RECORD_VERSION : 1;
        const rawGoals = rawObj.goalsById;
        const goalsById = {};
        if (rawGoals && typeof rawGoals === 'object') {
            for (const [id, goalRaw] of Object.entries(rawGoals)) {
                const goal = normalizeGoal({ ...goalRaw, id });
                if (goal)
                    goalsById[goal.id] = goal;
            }
        }
        const wasMigrated = incomingVersion < GOALS_RECORD_VERSION;
        return { record: { version: GOALS_RECORD_VERSION, goalsById }, corrupt: false, wasMigrated };
    }
    catch {
        return { record: cloneRecord(DEFAULT_RECORD), corrupt: true, wasMigrated: false };
    }
}
async function backupPreMigrationSnapshot(rawJson) {
    try {
        await storage.setItem(`${MIGRATE_BACKUP_PREFIX}${Date.now()}`, rawJson);
    }
    catch (error) {
        logger.warn('storage.goals.migrateBackup.persistFailed', { error });
    }
}
async function quarantineCorruptValue(rawJson) {
    try {
        await quarantineRawGoalsJson(rawJson, `${CORRUPT_PREFIX}${Date.now()}`, JSON.stringify(DEFAULT_RECORD));
    }
    catch (error) {
        logger.warn('storage.goals.corruptBackup.persistFailed', { error });
        logger.error('storage.goals.corruptReset.failed', { error });
    }
}
async function readFromDisk() {
    await ensureLocalPersistenceReady();
    const json = await loadGoalsJsonFromDisk();
    const parsed = parseRecord(json);
    if (parsed.corrupt && typeof json === 'string' && json.length > 0) {
        logger.warn('storage.goals.corrupt.detected', { action: 'quarantineAndReset' });
        await quarantineCorruptValue(json);
        return parsed.record;
    }
    if (!parsed.corrupt && parsed.wasMigrated && typeof json === 'string' && json.length > 0) {
        await backupPreMigrationSnapshot(json);
        try {
            await withWriteLock(async () => {
                await persistGoalsRecordCore(cloneRecord(parsed.record));
            });
        }
        catch (error) {
            logger.warn('storage.goals.migrate.persistFailed', { error });
        }
    }
    return parsed.record;
}
async function withWriteLock(op) {
    const prev = writeTail;
    let release;
    writeTail = new Promise((resolve) => {
        release = resolve;
    });
    await prev;
    try {
        return await op();
    }
    finally {
        release();
    }
}
async function getRecord() {
    try {
        if (cache)
            return cache;
        await ensureLocalPersistenceReady();
        if (loadPromise)
            return loadPromise;
        const generationAtStart = cacheGeneration;
        loadPromise = readFromDisk().then((next) => {
            if (cacheGeneration === generationAtStart)
                cache = next;
            return next;
        });
        const result = await loadPromise;
        loadPromise = null;
        return result;
    }
    catch (error) {
        loadPromise = null;
        logger.warn('storage.goals.load.failed', { error });
        return cloneRecord(DEFAULT_RECORD);
    }
}
/** When this session last changed goals itself, as opposed to a pull writing them (audit row 45). */
let lastLocalChangeAt = -Infinity;
/** `removals`: the goals and progress days this write deleted, which sync deletes from the cloud (audit row 40). */
async function persistGoalsRecordCore(record, { notify = true, removals } = {}) {
    await ensureLocalPersistenceReady();
    assertLocalPersistenceWritable();
    const safeNext = cloneRecord({ ...record, version: GOALS_RECORD_VERSION });
    await persistGoalsRecordToDisk(safeNext);
    cacheGeneration += 1;
    loadPromise = null;
    summaryCacheRecord = null;
    summaryCache = null;
    cache = safeNext;
    if (notify) {
        lastLocalChangeAt = Date.now();
        notifyGoalsChanged(safeNext, removals);
    }
}
async function persistRecord(record, removals) {
    await persistGoalsRecordCore(record, { removals });
}
export async function getGoals() {
    const record = await getRecord();
    return Object.values(record.goalsById).map(cloneGoal);
}
export async function getGoalById(goalId) {
    const goal = (await getRecord()).goalsById[goalId];
    return goal ? cloneGoal(goal) : null;
}
export async function getGoalSummaries() {
    return summariesForRecord(await getRecord()).map((summary) => ({ ...summary }));
}
export async function getTodayGoalSummaries(limit = 3) {
    const record = await getRecord();
    const today = getToday();
    const active = Object.values(record.goalsById).filter((g) => g.status === 'active');
    active.sort((a, b) => b.updatedAt - a.updatedAt || a.title.localeCompare(b.title));
    return active.slice(0, Math.max(0, limit)).map((g) => ({ ...goalSummary(g, today) }));
}
/**
 * Dev-only: replace the entire goals map (destructive). Goals are normalized like disk loads.
 */
export async function replaceAllGoalsForDev(goals) {
    return replaceAllGoals(goals, { notify: true });
}
/**
 * First sign-in: replace all goals with the merged set without queueing them for upload again.
 */
export async function replaceGoalsForSync(goals) {
    return replaceAllGoals(goals, { notify: false });
}
function replaceAllGoals(goals, options) {
    return withWriteLock(async () => {
        const goalsById = {};
        for (const raw of goals) {
            const goal = normalizeGoal(raw);
            if (goal)
                goalsById[goal.id] = goal;
        }
        await persistGoalsRecordCore({ version: GOALS_RECORD_VERSION, goalsById }, options);
        return true;
    });
}
/**
 * Cloud pull: apply the changed cloud rows to the phone's goals without queueing them for upload.
 * `apply(goalsById)` returns the patched goals. `keepLocal(lastLocalChangeAt)` runs first, under the
 * write lock, and can keep the phone's goals for this pull instead (audit row 45). Resolves whether
 * the rows were applied, so the pull knows whether it may move the goals cursors (gate 8).
 */
export async function patchGoalsForSync(apply, keepLocal) {
    return withWriteLock(async () => {
        if (keepLocal && (await keepLocal(lastLocalChangeAt)))
            return false;
        const goalsById = {};
        for (const raw of Object.values(apply(cloneRecord(await getRecord()).goalsById))) {
            const goal = normalizeGoal(raw);
            if (goal)
                goalsById[goal.id] = goal;
        }
        await persistGoalsRecordCore({ version: GOALS_RECORD_VERSION, goalsById }, { notify: false });
        return true;
    });
}
/**
 * Creates a goal, or updates one from the fields given. An existing goal keeps the days logged as
 * stored now: a copy loaded earlier, before a sync brought another phone's log, can't drop them
 * (audit row 65). Days change through `addGoalProgress` and `deleteGoal` only.
 */
export async function upsertGoal(input) {
    const now = Date.now();
    return withWriteLock(async () => {
        const record = cloneRecord(await getRecord());
        const existing = input.id ? record.goalsById[input.id] : null;
        const id = existing?.id ?? input.id ?? newId('goal');
        const fields = {
            id,
            type: input.type,
            status: input.status ?? existing?.status ?? 'active',
            title: input.title.trim(),
            category: input.category ?? existing?.category ?? 'personal',
            customCategory: input.customCategory ?? existing?.customCategory ?? null,
            accentColor: input.accentColor ?? existing?.accentColor ?? '#FF9500',
            progress: input.progress ?? existing?.progress ?? { currentValue: 0, targetValue: 1, unit: '', frequency: 'none' },
            reminder: input.reminder ?? existing?.reminder ?? null,
            milestones: input.milestones ?? existing?.milestones ?? [],
            history: existing ? existing.history : input.history ?? [],
            notes: input.notes ?? existing?.notes ?? '',
            durationDays: input.durationDays !== undefined ? input.durationDays : existing?.durationDays,
            createdAt: existing?.createdAt ?? now,
            updatedAt: now,
            fieldsAt: now,
            completedAt: input.completedAt ?? existing?.completedAt ?? null,
            archivedAt: input.archivedAt ?? existing?.archivedAt ?? null,
        };
        const goal = normalizeGoal(existing ? { ...fields, ...partTimesAfter(existing, fields, now) } : fields);
        if (!goal || !goal.title)
            throw new Error('[goalsStorage] Goal title is required');
        record.goalsById[id] = goal;
        await persistRecord(record);
        return cloneGoal(goal);
    });
}
/**
 * Creates a goal from the fields given. A screen changes an existing goal by id (`setGoalLength`,
 * `resumeGoal`, `archiveGoal`, `addGoalProgress`), never by saving a copy it loaded (audit row 65).
 */
export async function createGoal(fields) {
    if (fields.id !== undefined)
        throw new Error('[goalsStorage] createGoal makes a new goal. Change one by id.');
    return upsertGoal(fields);
}
/**
 * Changes only what `patch` returns for the goal as stored now, under the write lock, so nothing a
 * screen loaded earlier is written back (audit row 65). Writes nothing when nothing changes. A change
 * to the goal's fields moves their time (`fieldsAt`, row 72), which a log doesn't.
 */
async function patchGoal(goalId, patch, chosen = []) {
    return withWriteLock(async () => {
        const record = cloneRecord(await getRecord());
        const goal = record.goalsById[goalId];
        if (!goal)
            return null;
        const now = Date.now();
        const changes = patch(goal, now);
        if (chosen.length === 0 && Object.entries(changes).every(([key, value]) => goal[key] === value))
            return cloneGoal(goal);
        const next = { ...goal, ...changes };
        // Row 78: a part the person chose takes the time even when it already holds that value, from a
        // pull the screen hadn't shown, so the other phone's older change can't win over the choice.
        const times = partTimesAfter(goal, next, now);
        for (const at of chosen)
            times[at] = now;
        record.goalsById[goalId] = canonicalizeGoalModel({ ...next, ...times, updatedAt: now, fieldsAt: now });
        await persistRecord(record);
        return cloneGoal(record.goalsById[goalId]);
    });
}
/**
 * Row 77: a part the change touches takes its time, and the others keep theirs, so a change to a
 * goal's length on a phone that missed the other phone's pause can't carry this phone's older status.
 */
function partTimesAfter(goal, next, now) {
    return Object.fromEntries(GOAL_PARTS.map((part) => [part.at, part.keys.some((key) => JSON.stringify(partValue(goal, key)) !== JSON.stringify(partValue(next, key))) ? now : goalPartTime(goal, part)]));
}
/** A part's value as the person set it. A goal's progress count comes from its logged days, not from them. */
function partValue(goal, key) {
    return key === 'progress' && goal.progress ? { ...goal.progress, currentValue: undefined } : goal[key];
}
/** A positive number of days, or null for never ending, which reopens a completed goal. */
export async function setGoalLength(goalId, durationDays) {
    return patchGoal(goalId, (goal) => ({
        durationDays,
        status: durationDays === null && goal.status === 'completed' ? 'active' : goal.status,
        completedAt: durationDays === null ? null : goal.completedAt,
    }), ['lengthAt']);
}
/** Makes a paused or completed goal active again. */
export async function resumeGoal(goalId) {
    return patchGoal(goalId, () => ({ status: 'active', completedAt: null, archivedAt: null }), ['statusAt']);
}
export async function addGoalProgress(goalId, date, value, noteRaw = '') {
    if (!isValidISODateKey(date) || !Number.isFinite(value) || value < 0)
        return null;
    return withWriteLock(async () => {
        const record = cloneRecord(await getRecord());
        const goal = record.goalsById[goalId];
        if (!goal)
            return null;
        if (goal.status !== 'active')
            return cloneGoal(goal);
        const now = Date.now();
        const note = normalizeNote(noteRaw).slice(0, 240);
        const existingHistoryIndex = goal.history.findIndex((item) => item.date === date);
        let nextHistory;
        if (existingHistoryIndex >= 0) {
            const existing = goal.history[existingHistoryIndex];
            if (existing.note === note && existing.value === value)
                return cloneGoal(goal);
            nextHistory = goal.history.map((item, index) => index === existingHistoryIndex ? { ...item, note, value, createdAt: now } : item);
        }
        else {
            nextHistory = [
                ...goal.history,
                { id: newId('goal-history'), date, value, note, createdAt: now },
            ].slice(-MAX_GOAL_HISTORY);
        }
        // Row 72: a log changes its day and the goal's activity time, not the goal's fields, so a log on a
        // phone that missed the other phone's change to the goal can't carry this phone's older fields.
        let next = canonicalizeGoalModel({
            ...goal,
            history: nextHistory,
            updatedAt: now,
        });
        const uniqueLoggedDays = goalLoggedDayCount(next.history);
        const completionTarget = typeof next.durationDays === 'number' && next.durationDays > 0
            ? next.durationDays
            : next.durationDays === null
                ? null
                : next.progress.targetValue;
        if (completionTarget != null &&
            completionTarget > 0 &&
            uniqueLoggedDays >= completionTarget &&
            next.status === 'active') {
            // Completing the goal is a change to its fields, so its time moves (row 72).
            next = { ...next, status: 'completed', completedAt: now, fieldsAt: now, statusAt: now };
        }
        record.goalsById[goalId] = next;
        await persistRecord(record);
        return cloneGoal(next);
    });
}
export async function completeGoal(goalId) {
    return patchGoal(goalId, (goal, now) => (goal.status === 'active' ? { status: 'completed', completedAt: now } : {}));
}
/** Pauses a goal. Pausing a goal a pull already paused keeps when it paused and takes the time (row 78). */
export async function archiveGoal(goalId) {
    return patchGoal(goalId, (goal, now) => (goal.status === 'archived' ? {} : { status: 'archived', archivedAt: now }), ['statusAt']);
}
export async function deleteGoal(goalId) {
    return withWriteLock(async () => {
        const record = cloneRecord(await getRecord());
        const goal = record.goalsById[goalId];
        if (!goal)
            return;
        delete record.goalsById[goalId];
        // Row 72: the delete carries the goal's fields as it removed them, so a later change from another
        // phone that brings the goal back brings it with its newest fields.
        await persistRecord(record, { removedGoals: [{ id: goalId, at: Date.now(), goal: { ...goal, history: undefined } }] });
    });
}
export function resetGoalsStorageSessionStateForTests() {
    if (typeof process === 'undefined' || process.env.NODE_ENV !== 'test')
        return;
    invalidateGoalsSessionCache();
    lastLocalChangeAt = -Infinity;
}
export function invalidateGoalsSessionCache() {
    cache = null;
    loadPromise = null;
    cacheGeneration = 0;
    writeTail = Promise.resolve();
    summaryCacheRecord = null;
    summaryCache = null;
}
/** Sync read from warmed goals cache. */
export function peekGoalsFromSessionCache() {
    if (!cache)
        return undefined;
    return Object.values(cache.goalsById).map(cloneGoal);
}
/** Sync read from warmed goals cache (active goals for Today extension). */
export function peekTodayGoalSummariesFromSessionCache(limit = 3) {
    if (!cache)
        return undefined;
    const today = getToday();
    const active = Object.values(cache.goalsById).filter((g) => g.status === 'active');
    active.sort((a, b) => b.updatedAt - a.updatedAt || a.title.localeCompare(b.title));
    return active.slice(0, Math.max(0, limit)).map((g) => ({ ...goalSummary(g, today) }));
}
/** Session write generation — stable across tab switches until goals mutate. */
export function getGoalsCacheGeneration() {
    return cacheGeneration;
}
/** @internal Jest only — parse goals JSON without touching caches or disk. */
export function testParseGoalsDiskJson(json) {
    if (typeof process === 'undefined' || process.env.NODE_ENV !== 'test') {
        throw new Error('[goalsStorage] testParseGoalsDiskJson is test-only');
    }
    return parseRecord(json);
}

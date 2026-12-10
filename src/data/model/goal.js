/**
 * @fileoverview Pure goal normalization shared by runtime reads and the SQLite import.
 * @module data/model/goal
 *
 * No storage imports: persistence (bootstrap import) and storage (goalsStorage) both use it.
 */
import { canonicalizeGoalModel } from '../../lib/goals/goalMath';
import { isValidISODateKey, normalizeNote } from './entry';
import { wallClockMs } from '../../lib/utils/wallClock';
const GOAL_TYPES = new Set(['habit', 'target', 'average', 'project']);
const CATEGORIES = new Set([
    'health',
    'fitness',
    'learning',
    'finance',
    'school',
    'work',
    'creativity',
    'wellness',
    'mindfulness',
    'personal',
    'custom',
]);
export const MAX_GOAL_HISTORY = 5000;
const MAX_GOAL_MILESTONES = 100;
export function newId(prefix) {
    return `${prefix}-${wallClockMs().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}
function normalizeReminder(raw) {
    if (!raw || typeof raw !== 'object')
        return null;
    const o = raw;
    const frequency = o.frequency === 'weekly' || o.frequency === 'weekdays' || o.frequency === 'monthly' || o.frequency === 'custom'
        ? o.frequency
        : 'daily';
    const minutes = typeof o.minutesFromMidnight === 'number' && o.minutesFromMidnight >= 0 && o.minutesFromMidnight < 24 * 60
        ? Math.round(o.minutesFromMidnight)
        : null;
    return {
        id: typeof o.id === 'string' ? o.id : newId('goal-rem'),
        enabled: o.enabled === true,
        frequency,
        minutesFromMidnight: minutes,
        weekdays: Array.isArray(o.weekdays)
            ? o.weekdays.filter((d) => typeof d === 'number' && d >= 0 && d <= 6).map((d) => Math.floor(d))
            : [],
        interval: typeof o.interval === 'number' && o.interval > 0 ? Math.floor(o.interval) : 1,
    };
}
function finiteNumber(value, fallback) {
    return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}
function normalizeMilestone(raw, fallbackSort) {
    if (!raw || typeof raw !== 'object')
        return null;
    const o = raw;
    const id = typeof o.id === 'string' && o.id.length > 0 ? o.id : newId('goal-milestone');
    const title = typeof o.title === 'string' ? normalizeNote(o.title).slice(0, 120) : '';
    if (!title)
        return null;
    return {
        id,
        title,
        targetValue: Math.max(0, finiteNumber(o.targetValue, 0)),
        completedAt: finiteNumber(o.completedAt, NaN) || null,
        sortIndex: Number.isFinite(o.sortIndex) ? Math.floor(o.sortIndex) : fallbackSort,
    };
}
function normalizeHistory(raw) {
    if (!raw || typeof raw !== 'object')
        return null;
    const o = raw;
    const date = typeof o.date === 'string' && isValidISODateKey(o.date) ? o.date : null;
    const value = Math.max(0, finiteNumber(o.value, NaN));
    if (!date || !Number.isFinite(value))
        return null;
    return {
        id: typeof o.id === 'string' && o.id.length > 0 ? o.id : newId('goal-history'),
        date,
        value,
        note: typeof o.note === 'string' ? normalizeNote(o.note).slice(0, 240) : '',
        createdAt: finiteNumber(o.createdAt, wallClockMs()),
    };
}
function normalizeDurationDays(raw) {
    if (raw === null)
        return null;
    if (typeof raw === 'number' && Number.isFinite(raw) && raw > 0)
        return Math.floor(raw);
    return undefined;
}
/**
 * When the goal's own fields last changed (audit row 72): its name, length, status and the rest, not
 * its logged days. A log moves `updatedAt` only, unless it completes the goal. A goal without a valid
 * `fieldsAt` (written before row 72) counts its fields as changed at `updatedAt`.
 */
export function goalFieldsTimeOf(goal) {
    const at = goal.fieldsAt;
    if (Number.isFinite(at) && at > 0 && at <= goal.updatedAt)
        return at;
    return goal.updatedAt;
}
/**
 * A goal's parts, each with the time it last changed (audit row 77): its status, with when it
 * completed or paused; its length; and its details, which are set when it is made and change only
 * by a rename or an edit. Two phones that change different parts keep both, and a change to one part
 * on a phone holding an older copy of another can't carry that older copy.
 */
export const GOAL_PARTS = [
    { keys: ['status', 'completedAt', 'archivedAt'], at: 'statusAt' },
    { keys: ['durationDays'], at: 'lengthAt' },
    { keys: ['type', 'title', 'category', 'customCategory', 'accentColor', 'progress', 'reminder', 'milestones', 'notes'], at: 'detailsAt' },
];
/** When `part` last changed. A part without a valid time counts as changed with the goal's fields. */
export function goalPartTime(goal, part) {
    const fields = goalFieldsTimeOf(goal);
    const at = goal[part.at];
    return Number.isFinite(at) && at > 0 && at <= fields ? at : fields;
}
export function normalizeGoal(raw) {
    if (!raw || typeof raw !== 'object')
        return null;
    const o = raw;
    const id = typeof o.id === 'string' && o.id.length > 0 ? o.id : null;
    const title = typeof o.title === 'string' ? o.title.trim() : '';
    if (!id || !title)
        return null;
    const type = GOAL_TYPES.has(o.type) ? o.type : 'habit';
    const category = CATEGORIES.has(o.category) ? o.category : 'personal';
    const progressRaw = o.progress;
    const targetValue = finiteNumber(progressRaw?.targetValue, 1);
    const currentValue = finiteNumber(progressRaw?.currentValue, 0);
    const createdAt = typeof o.createdAt === 'number' ? o.createdAt : wallClockMs();
    const updatedAt = typeof o.updatedAt === 'number' ? o.updatedAt : createdAt;
    const fieldsAt = goalFieldsTimeOf({ fieldsAt: o.fieldsAt, updatedAt });
    // Row 77: each part's time is written out, so a later change to another part can't move it.
    const partTimes = Object.fromEntries(GOAL_PARTS.map((part) => [part.at, goalPartTime({ ...o, fieldsAt, updatedAt }, part)]));
    const draft = {
        id,
        type,
        status: o.status === 'completed' || o.status === 'archived' ? o.status : 'active',
        title: normalizeNote(title).slice(0, 160),
        category,
        customCategory: typeof o.customCategory === 'string' ? o.customCategory : null,
        accentColor: typeof o.accentColor === 'string' ? o.accentColor : '#FF9500',
        progress: {
            currentValue,
            targetValue: targetValue > 0 ? targetValue : 1,
            unit: typeof progressRaw?.unit === 'string'
                ? normalizeNote(progressRaw.unit).slice(0, 24)
                : '',
            frequency: progressRaw?.frequency === 'daily' ||
                progressRaw?.frequency === 'weekly' ||
                progressRaw?.frequency === 'monthly'
                ? progressRaw.frequency
                : 'none',
        },
        reminder: normalizeReminder(o.reminder),
        milestones: Array.isArray(o.milestones)
            ? o.milestones.map((m, i) => normalizeMilestone(m, i)).filter((m) => !!m).slice(0, MAX_GOAL_MILESTONES)
            : [],
        history: Array.isArray(o.history)
            ? o.history.map(normalizeHistory).filter((h) => !!h).slice(-MAX_GOAL_HISTORY)
            : [],
        notes: typeof o.notes === 'string' ? normalizeNote(o.notes).slice(0, 1000) : '',
        durationDays: normalizeDurationDays(o.durationDays),
        createdAt,
        updatedAt,
        fieldsAt,
        ...partTimes,
        completedAt: typeof o.completedAt === 'number' ? o.completedAt : null,
        archivedAt: typeof o.archivedAt === 'number' ? o.archivedAt : null,
    };
    return canonicalizeGoalModel(draft);
}
